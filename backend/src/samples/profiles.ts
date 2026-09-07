import {createHmac} from 'node:crypto';
import type {ApiConfig,Prisma,PrismaClient} from '@prisma/client';
import {HttpError} from '../utils/httpError';
import {IdentityActor,objectFields} from '../identity/types';
import {identityWrite,requireCurrentAccount} from '../identity/transaction';
import {getApiConfigEncryptionSecret} from '../config/environment';
import {decryptApiKey} from '../utils/apiKeyCrypto';
import {parseCustomModelCapabilities,isCustomProviderName} from '../services/aiProviders/customOpenAICompatible';
export const IMAGE_TASK_PROFILE_KEY='image_task_contracts_v1';
export type Quality='low'|'medium'|'high';
export interface ImageTaskContract {sizes:string[];qualities:Quality[];maxReferences:number}
export interface PreparedImageModel {selection:string;provider:string;model:string;size:string;width:number;height:number;quality:Quality;maxReferences:number;fingerprint:string}
export interface SampleModel {selection:string;label:string;sizes:{value:string;width:number;height:number;label:string}[];qualities:Quality[];maxReferences:number}
const hash=(value:unknown)=>createHmac('sha256',getApiConfigEncryptionSecret()).update(JSON.stringify(value)).digest('hex');
const fail=()=>new HttpError(400,'请明确配置模型支持的实际尺寸、质量及参考图数量。');
function number(value:unknown,min:number,max:number){if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)throw fail();return value;}
export function dimensions(size:unknown){if(typeof size!=='string'||!/^\d{2,4}x\d{2,4}$/.test(size))throw fail();const [w,h]=size.split('x').map(Number);number(w,64,4096);number(h,64,4096);if(w%16||h%16||w*h>20000000||`${w}x${h}`!==size)throw fail();return {width:w,height:h};}
export function parseImageTaskContract(value:unknown):ImageTaskContract{
 const v=objectFields(value,['sizes','qualities','maxReferences']);if(!Array.isArray(v.sizes)||!v.sizes.length||v.sizes.length>12||new Set(v.sizes).size!==v.sizes.length)throw fail();
 const sizes=v.sizes.map(size=>{dimensions(size);return size as string;});
 if(!Array.isArray(v.qualities)||!v.qualities.length||v.qualities.length>3||new Set(v.qualities).size!==v.qualities.length||v.qualities.some(q=>typeof q!=='string'||!['low','medium','high'].includes(q)))throw fail();
 return {sizes,qualities:v.qualities as Quality[],maxReferences:number(v.maxReferences,1,8)};
}
function names(row:ApiConfig):string[]{try{const v:unknown=JSON.parse(row.models);return Array.isArray(v)?v.filter((m):m is string=>typeof m==='string'&&m.length>0&&m.length<=128&&!/[\u0000-\u001f]/.test(m)):[];}catch{return [];}}
function loadMap(raw:string|undefined):Record<string,ImageTaskContract>{if(!raw)return {};try{const value=JSON.parse(raw);if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>1000)throw fail();return Object.fromEntries(Object.entries(value).map(([key,v])=>[key,parseImageTaskContract(v)]));}catch{throw new HttpError(409,'图片任务契约损坏，请管理员检查配置。');}}
export function imageTaskBaseUrl(value:unknown):string{
 if(typeof value!=='string'||value.length>2048||/[\\\s%]/.test(value.trim())||/\/\.{1,2}(?:\/|$)/.test(value))throw new HttpError(400,'图片接口地址无效。');
 let u:URL;try{u=new URL(value.trim());}catch{throw new HttpError(400,'图片接口必须配置完整地址。');}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.pathname.includes('//')||(u.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(u.hostname)))throw new HttpError(400,'图片接口只接受HTTPS或回环HTTP，且不能包含凭据、跳转或查询参数。');
 return u.origin+u.pathname.replace(/\/+$/,''); // Preserve the declared API prefix exactly; never peel /v1.
}
const selection=(provider:string,model:string)=>provider+'::'+model;
function stamp(row:ApiConfig,model:string,contract:ImageTaskContract){return hash({provider:row.provider,model,apiKey:row.apiKey,baseUrl:row.baseUrl,protocol:row.apiProtocol,active:row.isActive,models:row.models,capabilities:row.capabilities,contract});}
async function state(tx:Prisma.TransactionClient){const rows=await tx.apiConfig.findMany({where:{provider:{startsWith:'custom-'}},orderBy:{provider:'asc'}}),saved=await tx.siteConfig.findUnique({where:{key:IMAGE_TASK_PROFILE_KEY}});return {rows,map:loadMap(saved?.value),revision:hash({rows,saved:saved?.value||''})};}
function gcd(a:number,b:number):number{return b?gcd(b,a%b):a;}
export function createImageTaskProfiles(db:PrismaClient){
 async function adminView(tx:Prisma.TransactionClient,actor:IdentityActor){await requireCurrentAccount(tx,actor,true);const s=await state(tx);return {revision:s.revision,providers:s.rows.map(row=>({provider:row.provider,label:row.displayName||row.provider,active:row.isActive,apiKeyConfigured:Boolean(row.apiKey),apiProtocol:row.apiProtocol,models:names(row).map(model=>({model,hasImageInput:parseCustomModelCapabilities(row.capabilities)[model]?.imageToImage===true,contract:s.map[selection(row.provider,model)]||null}))}))};}
 async function get(actor:IdentityActor){return db.$transaction(tx=>adminView(tx,actor));}
 async function put(actor:IdentityActor,value:unknown){const v=objectFields(value,['revision','provider','model','contract']);if(typeof v.provider!=='string'||typeof v.model!=='string')throw fail();const contract=parseImageTaskContract(v.contract);return identityWrite(db,async tx=>{
  await requireCurrentAccount(tx,actor,true);const s=await state(tx);if(v.revision!==s.revision)throw new HttpError(409,'图片模型配置已更新，请重新读取。');const row=s.rows.find(r=>r.provider===v.provider);
  if(!row||!isCustomProviderName(row.provider)||row.apiProtocol!=='openai-images'||!names(row).includes(v.model as string)||parseCustomModelCapabilities(row.capabilities)[v.model as string]?.imageToImage!==true)throw new HttpError(400,'仅支持明确具备参考图能力的OpenAI Images edits模型。');
  const key=selection(row.provider,v.model as string);const data=JSON.stringify({...s.map,[key]:contract});await tx.siteConfig.upsert({where:{key:IMAGE_TASK_PROFILE_KEY},create:{key:IMAGE_TASK_PROFILE_KEY,value:data},update:{value:data}});
  await tx.identityEvent.create({data:{type:'image-task-contract-updated',actorId:actor.userId,detail:JSON.stringify({provider:row.provider,model:v.model})}});return adminView(tx,actor);
 });}
 async function catalog():Promise<SampleModel[]>{return db.$transaction(async tx=>{const s=await state(tx);return s.rows.flatMap(row=>{
  if(!row.isActive||!row.apiKey||row.apiProtocol!=='openai-images')return [];try{imageTaskBaseUrl(row.baseUrl);}catch{return [];}
  const caps=parseCustomModelCapabilities(row.capabilities);return names(row).flatMap(model=>{const contract=s.map[selection(row.provider,model)];if(!contract||caps[model]?.imageToImage!==true)return [];
   return [{selection:selection(row.provider,model),label:(row.displayName||row.provider)+' · '+model,sizes:contract.sizes.map(value=>{const {width,height}=dimensions(value),d=gcd(width,height);return {value,width,height,label:`${width}×${height}（${width/d}:${height/d}）`};}),qualities:contract.qualities,maxReferences:contract.maxReferences}];});
 });});}
 async function prepare(id:string,size:string,quality:string,count:number):Promise<PreparedImageModel>{return db.$transaction(async tx=>{
  const s=await state(tx);const row=s.rows.find(r=>names(r).some(m=>selection(r.provider,m)===id));const model=row&&names(row).find(m=>selection(row.provider,m)===id),contract=s.map[id];
  if(!row||!model||!contract||!row.isActive||!row.apiKey||row.apiProtocol!=='openai-images'||parseCustomModelCapabilities(row.capabilities)[model]?.imageToImage!==true)throw new HttpError(400,'请选择已启用、已配置调用Key和参考图任务契约的模型。');
  imageTaskBaseUrl(row.baseUrl);if(!contract.sizes.includes(size)||!contract.qualities.includes(quality as Quality)||!Number.isInteger(count)||count<1||count>contract.maxReferences)throw fail();
  return {selection:id,provider:row.provider,model,size,...dimensions(size),quality:quality as Quality,maxReferences:contract.maxReferences,fingerprint:stamp(row,model,contract)};
 });}
 async function verifyIn(tx:Prisma.TransactionClient,prepared:PreparedImageModel){
  const s=await state(tx),row=s.rows.find(r=>r.provider===prepared.provider),contract=s.map[prepared.selection];
  if(!row||!contract||stamp(row,prepared.model,contract)!==prepared.fingerprint)throw new HttpError(409,'图片模型凭据或契约已变化，本轮不会继续请求。');
  const apiKey=decryptApiKey(row.apiKey,row.provider);if(!apiKey||/[\r\n\u0000]/.test(apiKey))throw new HttpError(409,'图片调用Key无效。');return {baseUrl:imageTaskBaseUrl(row.baseUrl),apiKey};
 }
 async function verify(prepared:PreparedImageModel){return db.$transaction(tx=>verifyIn(tx,prepared));}
 return {get,put,catalog,prepare,verify,verifyIn};
}
