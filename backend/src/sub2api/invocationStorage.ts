import type {Prisma} from '@prisma/client';
import {SUB2API_INVOCATION_KEY,encryptSiteConfigSecret,decryptSiteConfigSecret} from '../utils/siteConfigSecret';
import {normalizeSub2ApiBaseUrl} from '../services/sub2apiModelSync';
import {HttpError} from '../utils/httpError';
export interface StoredInvocationBinding {baseUrl:string;groupId:number;userId:number;keyId:number;key:string;role:string;expiresAt:string|null;boundAt:string}
export async function readInvocationBindings(tx:Prisma.TransactionClient):Promise<StoredInvocationBinding[]>{
 const row=await tx.siteConfig.findUnique({where:{key:SUB2API_INVOCATION_KEY}});if(!row)return [];
 try{const parsed=JSON.parse(decryptSiteConfigSecret(row.value,SUB2API_INVOCATION_KEY));if(parsed.schemaVersion!==1||!Array.isArray(parsed.items)||parsed.items.length>2000)throw Error();
  const seen=new Set<string>();return parsed.items.map((v:StoredInvocationBinding)=>{if(!v||normalizeSub2ApiBaseUrl(v.baseUrl)!==v.baseUrl||![v.groupId,v.userId,v.keyId].every(n=>Number.isSafeInteger(n)&&n>0)||typeof v.key!=='string'||!/^[\x21-\x7e]{8,4096}$/.test(v.key)||!Number.isFinite(Date.parse(v.boundAt))||(v.expiresAt!==null&&!Number.isFinite(Date.parse(v.expiresAt))))throw Error();const k=JSON.stringify([v.baseUrl,v.groupId]);if(seen.has(k))throw Error();seen.add(k);return v;});
 }catch{throw new HttpError(409,'本地调用凭据绑定无法读取，请核对加密配置；现有供应商未改动。');}
}
export function writeInvocationBindings(tx:Prisma.TransactionClient,items:StoredInvocationBinding[]){const value=encryptSiteConfigSecret(JSON.stringify({schemaVersion:1,items}),SUB2API_INVOCATION_KEY);return tx.siteConfig.upsert({where:{key:SUB2API_INVOCATION_KEY},create:{key:SUB2API_INVOCATION_KEY,value},update:{value}});}
export async function reusableInvocationBinding(tx:Prisma.TransactionClient,baseUrl:string,groupId:number){const found=(await readInvocationBindings(tx)).find(v=>v.baseUrl===baseUrl&&v.groupId===groupId);return found&&(!found.expiresAt||Date.parse(found.expiresAt)>Date.now())?found:null;}
export const invocationLabels=(key:{role:string;userId:number;keyId:number})=>({accountLabel:(key.role==='admin'?'管理员账号 #':'账号 #')+key.userId,keyLabel:'调用 Key #'+key.keyId});
