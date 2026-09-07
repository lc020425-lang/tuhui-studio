import {createHash} from 'node:crypto';
import {HttpError} from '../utils/httpError';
import {outboundFetch} from './aiProviders/proxyFetch';
export type Sub2ApiSuggestedGroup='language'|'text'|'multimodal'|'image'|'video';
export interface Sub2ApiCatalogItem {
 id:string;groupId:number;groupName:string;model:string;suggestedGroup:Sub2ApiSuggestedGroup;
 source:'admin-group-candidates';availability:'unverified';
}
export interface Sub2ApiModelSyncResult {models:string[];catalog:Sub2ApiCatalogItem[];activeGroupCount:number;failedGroupCount:number;warnings:string[]}
const LIMITS={bytes:2*1024*1024,groups:64,entries:2000,timeoutMs:45000};
const protocolError=()=>new HttpError(502,'Sub2API 管理目录响应格式不兼容；原目录保持不变。');
export function normalizeSub2ApiBaseUrl(value:unknown):string {
 if(typeof value!=='string'||!value.trim()||value.length>2048||value.includes('%')||/[\\\s]/.test(value.trim())||/(?:\/|%2f)\.{1,2}(?:\/|$)/i.test(value))throw new HttpError(400,'请填写不含凭据、查询参数或跳转路径的 Sub2API Base URL。');
 let url:URL;try{url=new URL(value.trim());}catch{throw new HttpError(400,'Sub2API Base URL 必须是完整的 HTTP(S) 地址。');}
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash||url.pathname.includes('%'))throw new HttpError(400,'Sub2API Base URL 不允许内嵌凭据、查询参数或片段。');
 if(url.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw new HttpError(400,'管理员 Key 只能通过 HTTPS 或本机回环 HTTP 发送。');
 if(url.pathname.includes('//'))throw new HttpError(400,'Sub2API 地址包含歧义的重复路径分隔符，请使用明确的安装根路径。');
 const prefix=url.pathname.replace(/\/+$/,'').replace(/(?:\/api)?\/v1$/,'').replace(/\/+$/,'');
 // A canonical result must survive every later validation unchanged. Do not
 // repeatedly peel API suffixes and move an already-bound credential upstream.
 if(/(?:\/api)?\/v1$/.test(prefix))throw new HttpError(400,'Sub2API 地址包含重复 API 版本后缀，请填写明确的站点或安装根路径。');
 if(prefix&&!/^\/(?:[A-Za-z0-9_.-]+\/?)*$/.test(prefix))throw new HttpError(400,'Sub2API 安装路径格式不受支持。');
 return url.origin+prefix;
}
export function suggestSub2ApiModelGroup(model:string):Sub2ApiSuggestedGroup {
 const value=model.toLowerCase();
 if(/(video|veo|sora|kling|runway|hailuo|wan2|vidu|luma)/.test(value))return 'video';
 if(/(image|img|dall|imagen|banana|seedream|flux|sdxl|recraft|ideogram)/.test(value))return 'image';
 return 'language'; // Classification is only a suggestion, never a capability grant.
}
function record(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw protocolError();return value as Record<string,unknown>;}
function safeText(value:unknown,max:number,key:string):string {
 if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u001f\u007f]/.test(value)||value.includes(key))throw protocolError();return value.trim();
}
async function boundedJson(response:Response,key:string):Promise<unknown>{
 const length=response.headers.get('content-length');if(length&&Number(length)>LIMITS.bytes){await response.body?.cancel().catch(()=>{});throw protocolError();}
 if(!response.body)throw protocolError();const reader=response.body.getReader();let bytes=0;const chunks:Uint8Array[]=[];
 try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>LIMITS.bytes){await reader.cancel().catch(()=>{});throw protocolError();}chunks.push(part.value);}}
 finally{reader.releaseLock();}
 const text=Buffer.concat(chunks).toString('utf8');if(text.includes(key))throw protocolError();try{return JSON.parse(text);}catch{throw protocolError();}
}
export async function syncSub2ApiModels(baseUrl:string,adminKey:string,options:{beforeRequest?:()=>Promise<void>;signal?:AbortSignal}={}):Promise<Sub2ApiModelSyncResult>{
 const base=normalizeSub2ApiBaseUrl(baseUrl);
 if(typeof adminKey!=='string'||adminKey.length<8||adminKey.length>4096||/[\r\n\u0000]/.test(adminKey))throw new HttpError(400,'请填写有效的 Sub2API 管理员 Key。');
 const timeout=AbortSignal.timeout(LIMITS.timeoutMs),signal=options.signal?AbortSignal.any([timeout,options.signal]):timeout;
 async function get(route:string):Promise<unknown>{
  await options.beforeRequest?.();if(signal.aborted)throw new HttpError(504,'Sub2API 目录读取超时，原目录保持不变。');
  let response:Response;
  try{response=await outboundFetch(new URL(base+route),{method:'GET',headers:{Accept:'application/json','x-api-key':adminKey},redirect:'error',signal});}
  catch{throw new HttpError(signal.aborted?504:502,'Sub2API 目录连接失败或超时；未修改远端，原目录保持不变。');}
  if(response.redirected||!response.ok){await response.body?.cancel().catch(()=>{});
   if(response.status===401||response.status===403)throw new HttpError(502,'Sub2API 拒绝管理员凭据或目录读取权限，请私下核对配置。');
   if(response.status===404||response.status===405)throw new HttpError(502,'该 Sub2API 版本未提供所需管理目录接口；不会回退读取用户密钥，请核对版本/API 文档。');
   throw new HttpError(502,'Sub2API 目录读取失败，原目录保持不变。');
  }
  let payload:unknown;try{payload=await boundedJson(response,adminKey);}catch(error){if(error instanceof HttpError)throw error;throw new HttpError(502,'Sub2API 目录响应中断或格式异常，原目录保持不变。');}
  const envelope=record(payload);if(envelope.code!==0)throw protocolError();return envelope.data;
 }
 const groupData=await get('/api/v1/admin/groups/all');if(!Array.isArray(groupData)||groupData.length>LIMITS.groups)throw protocolError();
 const groups:Array<{id:number;name:string}>=[],seenGroups=new Set<number>();
 for(const raw of groupData){const group=record(raw);if(typeof group.id!=='number'||!Number.isSafeInteger(group.id)||group.id<1||seenGroups.has(group.id))throw protocolError();seenGroups.add(group.id);
  if(group.status!==undefined&&typeof group.status!=='string')throw protocolError();if(group.status!==undefined&&group.status!=='active')continue;
  groups.push({id:group.id,name:safeText(group.name,120,adminKey)});
 }
 const catalog:Sub2ApiCatalogItem[]=[];
 for(const group of groups){
  const data=record(await get(`/api/v1/admin/groups/${group.id}/models-list-candidates`));if(!Array.isArray(data.models)||data.models.length>LIMITS.entries)throw protocolError();
  const models=new Set(data.models.map(value=>safeText(value,128,adminKey)));
  for(const model of models){if(catalog.length>=LIMITS.entries)throw new HttpError(502,'Sub2API 目录超过本地安全上限，未替换原目录。');catalog.push({id:createHash('sha256').update(JSON.stringify([base,group.id,model])).digest('hex').slice(0,24),groupId:group.id,groupName:group.name,model,suggestedGroup:suggestSub2ApiModelGroup(model),source:'admin-group-candidates',availability:'unverified'});}
 }
 return {models:[...new Set(catalog.map(item=>item.model))].sort(),catalog,activeGroupCount:groups.length,failedGroupCount:0,warnings:[groups.length?'目录包含平台默认候选和分组映射；调用权限、看图和生成能力尚未验证。':'Sub2API 当前没有启用的分组；这不是模型调用成功证明。']};
}
