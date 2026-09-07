import {createHmac} from 'node:crypto';
import type {Prisma} from '@prisma/client';
import {getApiConfigEncryptionSecret} from '../config/environment';
import {SUB2API_CATALOG_KEYS as K,SUB2API_MODEL_SYNC_KEYS as OLD,decryptSiteConfigSecret} from '../utils/siteConfigSecret';
import {normalizeSub2ApiBaseUrl,Sub2ApiCatalogItem} from '../services/sub2apiModelSync';
import {HttpError} from '../utils/httpError';
const keys=[...Object.values(K),OLD.baseUrl,OLD.adminKey].sort();
export async function readCatalogState(tx:Prisma.TransactionClient){
 const rows=await tx.siteConfig.findMany({where:{key:{in:keys}},select:{key:true,value:true},orderBy:{key:'asc'}});
 const values=Object.fromEntries(rows.map(row=>[row.key,row.value]));
 const revision=createHmac('sha256',getApiConfigEncryptionSecret()).update(JSON.stringify(rows)).digest('hex');
 const modern=Object.prototype.hasOwnProperty.call(values,K.baseUrl);
 let baseUrl='';try{const raw=values[modern?K.baseUrl:OLD.baseUrl];if(raw){const canonical=normalizeSub2ApiBaseUrl(raw);baseUrl=modern&&canonical!==raw?'':canonical;}}catch{/* Preserve old settings without reflecting an unsafe historical URL. */}
 let adminKey='';try{if(baseUrl){const field=modern?K.adminKey:OLD.adminKey;adminKey=decryptSiteConfigSecret(values[field]||'',field);}}catch{throw new HttpError(409,'已保存的 Sub2API 管理凭据无法读取，请核对本机加密配置。');}
 let catalog:Sub2ApiCatalogItem[]=[],lastSyncedAt:string|null=null,warnings:string[]=[],catalogCurrent=false;
 if(modern&&values[K.catalog]){
  try{
   const parsed:unknown=JSON.parse(decryptSiteConfigSecret(values[K.catalog],K.catalog)),meta=JSON.parse(values[K.metadata]||'{}');
   if(!Array.isArray(parsed)||parsed.length>2000)throw Error();
   catalog=parsed.map(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item))throw Error();const row=item as Record<string,unknown>;
    if(typeof row.id!=='string'||!/^[a-f0-9]{24}$/.test(row.id)||typeof row.groupId!=='number'||!Number.isSafeInteger(row.groupId)||row.groupId<1||typeof row.groupName!=='string'||row.groupName.length>120||typeof row.model!=='string'||row.model.length>128||typeof row.suggestedGroup!=='string'||!['language','text','multimodal','image','video'].includes(row.suggestedGroup)||row.source!=='admin-group-candidates'||row.availability!=='unverified')throw Error();
    return {id:row.id,groupId:row.groupId,groupName:row.groupName,model:row.model,suggestedGroup:row.suggestedGroup as Sub2ApiCatalogItem['suggestedGroup'],source:'admin-group-candidates',availability:'unverified'};
   });
   lastSyncedAt=typeof meta.syncedAt==='string'&&Number.isFinite(Date.parse(meta.syncedAt))?meta.syncedAt:null;
   warnings=Array.isArray(meta.warnings)?meta.warnings.filter((v:unknown):v is string=>typeof v==='string'&&v.length<=300):[];
   catalogCurrent=Boolean(baseUrl&&lastSyncedAt&&meta.baseUrl===baseUrl&&meta.source==='admin-group-candidates');
  }catch{throw new HttpError(409,'本地 Sub2API 目录格式异常，请重新读取目录；旧供应商配置未改动。');}
 }
 if(!modern&&values[OLD.baseUrl])warnings=['旧模型绑定继续保留；请重新读取只读管理员目录。'];
 const publicConfig={baseUrl,adminKey:'',adminKeyConfigured:Boolean(adminKey),revision,models:[...new Set(catalog.map(row=>row.model))].sort(),catalog,lastSyncedAt,warnings,catalogCurrent};
 return {adminKey,publicConfig,revision};
}
export function expectRevision(value:unknown,current:string){if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw new HttpError(400,'缺少有效的配置修订，请重新加载本地配置。');if(value!==current)throw new HttpError(409,'Sub2API 配置或目录已改变，请重新加载后操作。');}
