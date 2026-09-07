import type {PrismaClient} from '@prisma/client';
import {IdentityActor,objectFields} from '../identity/types';
import {identityWrite,requireCurrentAccount} from '../identity/transaction';
import {HttpError} from '../utils/httpError';
import {SUB2API_CATALOG_KEYS as K,encryptSiteConfigSecret} from '../utils/siteConfigSecret';
import {isCustomLanguageApiProtocol} from '../services/aiProviders';
import {normalizeSub2ApiBaseUrl,syncSub2ApiModels} from '../services/sub2apiModelSync';
import {readCatalogState,expectRevision} from './state';
import {importedProviderId} from './importIdentity';
import {registerImportedOrigins,preserveCatalogOrigins} from './importRegistry';
import {reusableInvocationBinding} from './invocationStorage';
import {encryptApiKey} from '../utils/apiKeyCrypto';
// Model names or catalog categories are never evidence of vision support.
const languageCapabilities={textToImage:false,imageToImage:false,strength:false,text:true,multimodal:false};
const flags=['textToImage','imageToImage','strength','textToVideo','imageToVideo','keyframes'] as const;
function parseSync(value:unknown){
 const v=objectFields(value,['baseUrl','apiKey','revision']),baseUrl=normalizeSub2ApiBaseUrl(v.baseUrl);
 if(v.apiKey!==undefined&&(typeof v.apiKey!=='string'||v.apiKey.length>4096||/[\r\n\u0000-\u001f\u007f]/.test(v.apiKey)))throw new HttpError(400,'管理员 Key 格式无效，请重新私下填写。');
 const apiKey=typeof v.apiKey==='string'?v.apiKey.trim():'';if(apiKey&&apiKey.length<8)throw new HttpError(400,'管理员 Key 格式无效。');return {baseUrl,apiKey,revision:v.revision};
}
export function createSub2ApiCatalogService(db:PrismaClient,discover:typeof syncSub2ApiModels=syncSub2ApiModels){
 async function get(actor:IdentityActor){return db.$transaction(async tx=>{await requireCurrentAccount(tx,actor,true);return (await readCatalogState(tx)).publicConfig;});}
 async function sync(actor:IdentityActor,value:unknown){
  const input=parseSync(value);
  const captured=await db.$transaction(async tx=>{await requireCurrentAccount(tx,actor,true);const current=await readCatalogState(tx);expectRevision(input.revision,current.revision);
   if(!input.apiKey&&input.baseUrl!==current.publicConfig.baseUrl)throw new HttpError(400,'更改 Sub2API 地址或安装路径时，必须重新填写管理员 Key。');
   const key=input.apiKey||current.adminKey;if(!key)throw new HttpError(400,'请私下填写 Sub2API 管理员 Key。');return {revision:current.revision,key};
  });
  const beforeRequest=async()=>{await db.$transaction(async tx=>{await requireCurrentAccount(tx,actor,true);expectRevision(captured.revision,(await readCatalogState(tx)).revision);});};
  let found:Awaited<ReturnType<typeof discover>>;
  try{found=await discover(input.baseUrl,captured.key,{beforeRequest});}
  catch(error){if(error instanceof HttpError)throw error;throw new HttpError(502,'Sub2API 目录同步未完成，原配置和模型目录保持不变。');}
  return identityWrite(db,async tx=>{
   await requireCurrentAccount(tx,actor,true);const previous=await readCatalogState(tx);expectRevision(captured.revision,previous.revision);
   if(previous.publicConfig.catalogCurrent)await preserveCatalogOrigins(tx,previous.publicConfig.baseUrl,previous.publicConfig.catalog);
   const metadata={source:'admin-group-candidates',baseUrl:input.baseUrl,syncedAt:new Date().toISOString(),warnings:found.warnings};
   const entries=[{key:K.baseUrl,value:input.baseUrl},{key:K.adminKey,value:encryptSiteConfigSecret(captured.key,K.adminKey)},{key:K.catalog,value:encryptSiteConfigSecret(JSON.stringify(found.catalog),K.catalog)},{key:K.metadata,value:JSON.stringify(metadata)}];
   for(const row of entries)await tx.siteConfig.upsert({where:{key:row.key},create:row,update:{value:row.value}});
   await tx.identityEvent.create({data:{type:'sub2api-catalog-synced',actorId:actor.userId,detail:JSON.stringify({groups:found.activeGroupCount,entries:found.catalog.length})}});
   return {...(await readCatalogState(tx)).publicConfig,success:true as const,activeGroupCount:found.activeGroupCount,failedGroupCount:found.failedGroupCount};
  });
 }
 async function importModel(actor:IdentityActor,value:unknown){
  const v=objectFields(value,['bindingId','revision','group','apiProtocol',...flags]);
  if(typeof v.bindingId!=='string'||!/^[a-f0-9]{24}$/.test(v.bindingId)||typeof v.group!=='string'||!['language','text','multimodal','image','video'].includes(v.group)||typeof v.apiProtocol!=='string')throw new HttpError(400,'请选择当前目录中的模型、分类与接口协议。');
  for(const key of flags)if(v[key]!==undefined&&typeof v[key]!=='boolean')throw new HttpError(400,'模型能力必须是明确的布尔值。');
  const group=['text','multimodal'].includes(v.group)?'language':v.group,protocol=v.apiProtocol;
  if((group==='language'&&!isCustomLanguageApiProtocol(protocol))||(group==='image'&&!['openai-images','openai-chat'].includes(protocol))||(group==='video'&&!['agnes-video','grok-video'].includes(protocol)))throw new HttpError(400,'接口协议与模型分类不匹配。');
  return identityWrite(db,async tx=>{
   await requireCurrentAccount(tx,actor,true);const state=await readCatalogState(tx);expectRevision(v.revision,state.revision);
   if(!state.publicConfig.catalogCurrent)throw new HttpError(409,'请先读取当前 Sub2API 管理目录。');
   const binding=state.publicConfig.catalog.find(row=>row.id===v.bindingId);if(!binding)throw new HttpError(404,'该目录项已不存在，请重新读取目录。');
   const provider=importedProviderId(state.publicConfig.baseUrl,binding.groupId,binding.model,group,protocol);
   await registerImportedOrigins(tx,[{provider,baseUrl:state.publicConfig.baseUrl,groupId:binding.groupId,groupName:binding.groupName,model:binding.model,group,apiProtocol:protocol}]);
   const existing=await tx.apiConfig.findUnique({where:{provider}});
   if(existing)return {success:true as const,group,model:binding.model,provider,alreadyImported:true,isActive:existing.isActive,requiresApiKey:!existing.apiKey};
   const capabilities=group==='language'?languageCapabilities:group==='image'?{textToImage:v.textToImage===true,imageToImage:v.imageToImage===true,strength:v.strength===true&&v.imageToImage===true}:{textToImage:false,imageToImage:false,strength:false,textToVideo:v.textToVideo===true,imageToVideo:v.imageToVideo===true,keyframes:v.keyframes===true&&v.imageToVideo===true};
   const shared=await reusableInvocationBinding(tx,state.publicConfig.baseUrl,binding.groupId);
   await tx.apiConfig.create({data:{provider,displayName:`Sub2API · ${binding.groupName} · ${group==='language'?'语言':group==='image'?'绘图':'视频'}`.slice(0,80),apiKey:shared?encryptApiKey(shared.key,provider):'',isActive:Boolean(shared),models:JSON.stringify([binding.model]),capabilities:JSON.stringify({[binding.model]:capabilities}),baseUrl:state.publicConfig.baseUrl+'/v1',apiProtocol:protocol}});
   await tx.identityEvent.create({data:{type:'sub2api-model-draft-imported',actorId:actor.userId,detail:JSON.stringify({provider,bindingId:binding.id})}});
   return {success:true as const,group,model:binding.model,provider,alreadyImported:false,isActive:Boolean(shared),requiresApiKey:!shared};
  });
 }
 return {get,sync,importModel};
}
export type Sub2ApiCatalogService=ReturnType<typeof createSub2ApiCatalogService>;
