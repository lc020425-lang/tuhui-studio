import {createHmac} from 'node:crypto';
import type {ApiConfig,Prisma,PrismaClient} from '@prisma/client';
import {getApiConfigEncryptionSecret} from '../config/environment';
import {IdentityActor,objectFields} from '../identity/types';
import {identityWrite,requireCurrentAccount} from '../identity/transaction';
import {encryptApiKey,decryptApiKey} from '../utils/apiKeyCrypto';
import {SUB2API_INVOCATION_KEY} from '../utils/siteConfigSecret';
import {HttpError} from '../utils/httpError';
import {readCatalogState,expectRevision} from './state';
import {importProtocols,importedProviderId} from './importIdentity';
import {ImportedOrigin,readImportedOrigins,registerImportedOrigins} from './importRegistry';
import {readInvocationKeys,InvocationKey} from './invocationKeys';
import {readInvocationBindings,writeInvocationBindings,invocationLabels,StoredInvocationBinding} from './invocationStorage';
const hmac=(purpose:string,value:unknown)=>createHmac('sha256',getApiConfigEncryptionSecret()).update(purpose+'\n'+JSON.stringify(value)).digest('hex');
const positive=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1)throw new HttpError(400,'请选择有效分组、账号与调用 Key。');return v;};
function candidateRevision(baseUrl:string,key:InvocationKey){const {updatedAt:_,quotaUsed:__,...security}=key;return hmac('sub2api-invocation-candidate-v1',{baseUrl,key:security});}
interface ProviderAssociation {config:ApiConfig;origin:ImportedOrigin;groupId:number;groupName:string;compatible:boolean}
function configuredModels(config:ApiConfig):string[]{try{const value:unknown=JSON.parse(config.models||'[]');return Array.isArray(value)?value.filter((m):m is string=>typeof m==='string'):[];}catch{return [];}}
export function createSub2ApiInvocationService(db:PrismaClient,readKeys:typeof readInvocationKeys=readInvocationKeys){
 async function snapshot(tx:Prisma.TransactionClient,actor:IdentityActor){
  await requireCurrentAccount(tx,actor,true);const catalog=await readCatalogState(tx);
  const configs=await tx.apiConfig.findMany({orderBy:{provider:'asc'}}),stored=await readInvocationBindings(tx);
  const storedRow=await tx.siteConfig.findUnique({where:{key:SUB2API_INVOCATION_KEY}});
  const origins=await readImportedOrigins(tx);
  const revision=hmac('sub2api-invocation-config-v1',{catalog:catalog.revision,configs,binding:storedRow,origins});
  const associations:ProviderAssociation[]=[];
  const add=(config:ApiConfig,origin:ImportedOrigin)=>associations.push({config,origin,groupId:origin.groupId,groupName:catalog.publicConfig.catalog.find(e=>e.groupId===origin.groupId)?.groupName||origin.groupName,compatible:config.baseUrl===origin.baseUrl+'/v1'&&config.apiProtocol===origin.apiProtocol&&configuredModels(config).includes(origin.model)});
  if(catalog.publicConfig.catalogCurrent)for(const config of configs){
   const savedOrigin=origins.find(o=>o.provider===config.provider);
   if(savedOrigin){if(savedOrigin.baseUrl===catalog.publicConfig.baseUrl)add(config,savedOrigin);continue;}
   // Backfill legacy imported providers when they are explicitly bound; GET stays read-only.
   let found=false;
   for(const entry of catalog.publicConfig.catalog){if(found)break;
    for(const [category,protocols] of Object.entries(importProtocols)){if(found)break;
     for(const protocol of protocols)if(importedProviderId(catalog.publicConfig.baseUrl,entry.groupId,entry.model,category,protocol)===config.provider){
      add(config,{provider:config.provider,baseUrl:catalog.publicConfig.baseUrl,groupId:entry.groupId,groupName:entry.groupName,model:entry.model,group:category,apiProtocol:protocol});found=true;break;
     }
    }
   }
  }
  const ids=[...new Set(associations.map(a=>a.groupId))].sort((a,b)=>a-b);
  const groups=ids.map(groupId=>{const matching=associations.filter(a=>a.groupId===groupId),binding=stored.find(b=>b.baseUrl===catalog.publicConfig.baseUrl&&b.groupId===groupId);
   return {groupId,groupName:matching[0].groupName,providers:matching.map(({config,compatible})=>({provider:config.provider,label:config.displayName||config.provider,models:configuredModels(config),apiProtocol:config.apiProtocol||'',active:config.isActive,apiKeyConfigured:Boolean(config.apiKey),compatible})),binding:binding?{keyId:binding.keyId,userId:binding.userId,...invocationLabels(binding),boundAt:binding.boundAt}:null};});
  return {catalog,stored,associations,revision,view:{revision,groups}};
 }
 const current=(actor:IdentityActor)=>db.$transaction(tx=>snapshot(tx,actor));
 function groupExists(state:Awaited<ReturnType<typeof current>>,groupId:number){if(!state.catalog.publicConfig.catalogCurrent||!state.catalog.adminKey)throw new HttpError(409,'请先同步当前 Sub2API 目录。');if(!state.view.groups.some(g=>g.groupId===groupId))throw new HttpError(404,'请先从目录导入所选分组的模型，再绑定调用账号。');}
 function beforeRequest(actor:IdentityActor,revision:string){return async()=>{expectRevision(revision,(await current(actor)).revision);};}
 async function get(actor:IdentityActor){return (await current(actor)).view;}
 async function candidates(actor:IdentityActor,value:unknown){
  const v=objectFields(value,['revision','groupId']),groupId=positive(v.groupId),state=await current(actor);expectRevision(v.revision,state.revision);groupExists(state,groupId);
  const keys=await readKeys(state.catalog.publicConfig.baseUrl,state.catalog.adminKey,groupId,{beforeRequest:beforeRequest(actor,state.revision)});
  expectRevision(state.revision,(await current(actor)).revision);
  return {revision:state.revision,groupId,candidates:keys.map(key=>({keyId:key.keyId,userId:key.userId,...invocationLabels(key),role:key.role,status:key.status,available:key.available,reason:key.reason,expiresAt:key.expiresAt,restrictedIps:key.restrictedIps,candidateRevision:candidateRevision(state.catalog.publicConfig.baseUrl,key)}))};
 }
 async function bind(actor:IdentityActor,value:unknown){
  const v=objectFields(value,['revision','groupId','keyId','userId','candidateRevision','confirmed','replaceExisting']);
  if(v.confirmed!==true||typeof v.replaceExisting!=='boolean')throw new HttpError(400,'请明确确认本地绑定并启用本组模型；不会修改上游。');
  const groupId=positive(v.groupId),keyId=positive(v.keyId),userId=positive(v.userId);
  const state=await current(actor);expectRevision(v.revision,state.revision);groupExists(state,groupId);
  if(state.associations.some(a=>a.groupId===groupId&&!a.compatible))throw new HttpError(409,'本组有供应商的地址、协议或模型被单独改动。请先核对配置，不会把调用 Key 复制到更改后的目标。');
  const keys=await readKeys(state.catalog.publicConfig.baseUrl,state.catalog.adminKey,groupId,{beforeRequest:beforeRequest(actor,state.revision)});
  const selected=keys.find(k=>k.keyId===keyId&&k.userId===userId);
  if(!selected||!selected.available)throw new HttpError(409,'所选调用 Key 已不可用，请重新读取并选择；没有保存绑定。');
  expectRevision(v.candidateRevision,candidateRevision(state.catalog.publicConfig.baseUrl,selected));
  return identityWrite(db,async tx=>{
   const latest=await snapshot(tx,actor);expectRevision(state.revision,latest.revision);
   if(selected.expiresAt&&Date.parse(selected.expiresAt)<=Date.now())throw new HttpError(409,'所选调用 Key 已过期，请重新选择。');
   const baseUrl=latest.catalog.publicConfig.baseUrl,previous=latest.stored.find(b=>b.baseUrl===baseUrl&&b.groupId===groupId);
   const targets=latest.associations.filter(a=>a.groupId===groupId);
   for(const {config} of targets)if(config.apiKey&&!v.replaceExisting){let existing:string;try{existing=decryptApiKey(config.apiKey,config.provider);}catch{throw new HttpError(409,'已有供应商调用凭据无法读取，请先核对；不会覆盖。');}
    if(existing!==selected.key&&existing!==previous?.key)throw new HttpError(409,'本组存在独立填写的调用 Key；只有明确允许替换后才会更新。');
   }
   const binding:StoredInvocationBinding={baseUrl,groupId,keyId,userId,key:selected.key,role:selected.role,expiresAt:selected.expiresAt,boundAt:new Date().toISOString()};
   await registerImportedOrigins(tx,latest.associations.map(a=>a.origin));
   await writeInvocationBindings(tx,[...latest.stored.filter(b=>b.baseUrl!==baseUrl||b.groupId!==groupId),binding]);
   for(const {config} of targets)await tx.apiConfig.update({where:{provider:config.provider},data:{apiKey:encryptApiKey(selected.key,config.provider),isActive:true}});
   await tx.identityEvent.create({data:{type:'sub2api-invocation-bound',actorId:actor.userId,detail:JSON.stringify({groupId,userId,keyId,providers:targets.map(t=>t.config.provider),upstreamModified:false})}});
   return {success:true as const,updatedProviders:targets.map(t=>t.config.provider),view:(await snapshot(tx,actor)).view};
  });
 }
 return {get,candidates,bind};
}
