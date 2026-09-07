import type {Prisma} from '@prisma/client';
import {SUB2API_IMPORT_REGISTRY_KEY,encryptSiteConfigSecret,decryptSiteConfigSecret} from '../utils/siteConfigSecret';
import {normalizeSub2ApiBaseUrl,Sub2ApiCatalogItem} from '../services/sub2apiModelSync';
import {HttpError} from '../utils/httpError';
import {importedProviderId,importProtocols} from './importIdentity';
export interface ImportedOrigin {provider:string;baseUrl:string;groupId:number;groupName:string;model:string;group:string;apiProtocol:string}
function validate(v:ImportedOrigin){
 if(!v||normalizeSub2ApiBaseUrl(v.baseUrl)!==v.baseUrl||!Number.isSafeInteger(v.groupId)||v.groupId<1||typeof v.groupName!=='string'||!v.groupName||v.groupName.length>120||typeof v.model!=='string'||!v.model||v.model.length>128||!importProtocols[v.group]?.includes(v.apiProtocol)||importedProviderId(v.baseUrl,v.groupId,v.model,v.group,v.apiProtocol)!==v.provider)throw Error();
 return v;
}
export async function readImportedOrigins(tx:Prisma.TransactionClient):Promise<ImportedOrigin[]>{
 const row=await tx.siteConfig.findUnique({where:{key:SUB2API_IMPORT_REGISTRY_KEY}});if(!row)return [];
 try{const parsed=JSON.parse(decryptSiteConfigSecret(row.value,SUB2API_IMPORT_REGISTRY_KEY));if(parsed.schemaVersion!==1||!Array.isArray(parsed.providers)||parsed.providers.length>5000)throw Error();const seen=new Set<string>();return parsed.providers.map((v:ImportedOrigin)=>{validate(v);if(seen.has(v.provider))throw Error();seen.add(v.provider);return v;});}
 catch{throw new HttpError(409,'本地 Sub2API 导入归属记录异常，请核对后再绑定，现有供应商未改动。');}
}
/** Import origin is local durable metadata, not the current discovery candidate list. */
export async function registerImportedOrigins(tx:Prisma.TransactionClient,origins:ImportedOrigin[]){
 const existing=await readImportedOrigins(tx),map=new Map(existing.map(v=>[v.provider,v]));let changed=false;
 for(const origin of origins){validate(origin);if(!map.has(origin.provider)){map.set(origin.provider,origin);changed=true;}}
 if(!changed)return;if(map.size>5000)throw new HttpError(409,'本地导入归属记录达到上限，请先人工整理配置。');
 const value=encryptSiteConfigSecret(JSON.stringify({schemaVersion:1,providers:[...map.values()].sort((a,b)=>a.provider.localeCompare(b.provider))}),SUB2API_IMPORT_REGISTRY_KEY);
 await tx.siteConfig.upsert({where:{key:SUB2API_IMPORT_REGISTRY_KEY},create:{key:SUB2API_IMPORT_REGISTRY_KEY,value},update:{value}});
}

/** Preserve legacy provenance before an administrator replaces its only discovery evidence. */
export async function preserveCatalogOrigins(tx:Prisma.TransactionClient,baseUrl:string,catalog:Sub2ApiCatalogItem[]){
 if(!baseUrl||!catalog.length)return;
 const providers=new Set((await tx.apiConfig.findMany({select:{provider:true}})).map(c=>c.provider)),origins:ImportedOrigin[]=[];
 for(const entry of catalog)for(const [group,protocols] of Object.entries(importProtocols))for(const apiProtocol of protocols){
  const provider=importedProviderId(baseUrl,entry.groupId,entry.model,group,apiProtocol);
  if(providers.has(provider))origins.push({provider,baseUrl,groupId:entry.groupId,groupName:entry.groupName,model:entry.model,group,apiProtocol});
 }
 await registerImportedOrigins(tx,origins);
}
