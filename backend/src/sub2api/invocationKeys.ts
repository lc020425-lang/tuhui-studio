import {createHash} from 'node:crypto';
import {outboundFetch} from '../services/aiProviders/proxyFetch';
import {normalizeSub2ApiBaseUrl} from '../services/sub2apiModelSync';
import {HttpError} from '../utils/httpError';
export interface InvocationKey {keyId:number;userId:number;groupId:number;key:string;role:string;status:string;available:boolean;reason:string|null;expiresAt:string|null;restrictedIps:boolean;policyFingerprint:string;updatedAt:string|null;quota:number;quotaUsed:number;userStatus:string}
const protocolError=()=>new HttpError(502,'Sub2API 调用凭据响应格式不兼容，未绑定或修改任何凭据。');
const record=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=='object'||Array.isArray(v))throw protocolError();return v as Record<string,unknown>;};
const id=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1)throw protocolError();return v;};
function parseKey(value:unknown,groupId:number,adminKey:string):InvocationKey{
 const row=record(value),user=record(row.user),keyId=id(row.id),userId=id(row.user_id);
 if(id(row.group_id)!==groupId||id(user.id)!==userId||typeof row.status!=='string'||typeof user.status!=='string')throw protocolError();
 if(!['active','inactive','disabled','expired','quota_exhausted','revoked'].includes(row.status))throw protocolError();
 const key=typeof row.key==='string'?row.key:'';if(key===adminKey)throw protocolError();
 const usableKey=/^[\x21-\x7e]{8,4096}$/.test(key)&&!/[\*…]/.test(key);
 const rawExpiry=row.expires_at;
 if(rawExpiry!=null&&(typeof rawExpiry!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(rawExpiry)||!Number.isFinite(Date.parse(rawExpiry))))throw protocolError();
 const expiresAt=rawExpiry==null?null:new Date(rawExpiry as string).toISOString();
 const policies=[row.ip_whitelist,row.ip_blacklist].map(value=>{if(value==null)return [];if(!Array.isArray(value)||value.length>256||value.some(v=>typeof v!=='string'||v.length>128))throw protocolError();return [...value].sort();});
 const policyFingerprint=createHash('sha256').update(JSON.stringify(policies)).digest('hex');
 const quota=typeof row.quota==='number'&&Number.isFinite(row.quota)&&row.quota>=0?row.quota:0;
 const quotaUsed=typeof row.quota_used==='number'&&Number.isFinite(row.quota_used)&&row.quota_used>=0?row.quota_used:0;
 const reason=!usableKey?'该接口未提供可绑定的完整调用凭据。':row.status!=='active'?'调用 Key 未启用。':user.status!=='active'?'所属账号未启用。':expiresAt&&Date.parse(expiresAt)<=Date.now()?'调用 Key 已过期。':quota>0&&quotaUsed>=quota?'调用 Key 额度已用尽。':null;
 return {keyId,userId,groupId,key,role:user.role==='admin'?'admin':'user',status:row.status,available:reason===null,reason,expiresAt,restrictedIps:policies.some(v=>v.length>0),policyFingerprint,updatedAt:typeof row.updated_at==='string'?row.updated_at:null,quota,quotaUsed,userStatus:user.status};
}
/** Explicitly authorized selected-group GETs only. Raw keys never leave the backend. */
export async function readInvocationKeys(baseUrl:string,adminKey:string,groupId:number,options:{beforeRequest?:()=>Promise<void>;signal?:AbortSignal}={}):Promise<InvocationKey[]>{
 const base=normalizeSub2ApiBaseUrl(baseUrl);id(groupId);
 if(typeof adminKey!=='string'||!adminKey||/[\r\n\x00-\x1f\x7f]/.test(adminKey))throw new HttpError(400,'请先保存有效的 Sub2API 管理连接。');
 const timeout=AbortSignal.timeout(60000),signal=options.signal?AbortSignal.any([timeout,options.signal]):timeout;
 const keys:InvocationKey[]=[],seen=new Set<number>();let bytesTotal=0;
 for(let page=1;page<=40;page++){
  await options.beforeRequest?.();if(signal.aborted)throw new HttpError(504,'调用凭据读取超时，未保存绑定。');
  let response:Response;
  try{response=await outboundFetch(new URL(base+'/api/v1/admin/groups/'+groupId+'/api-keys?page='+page+'&page_size=50'),{method:'GET',headers:{Accept:'application/json','x-api-key':adminKey},redirect:'error',signal});}
  catch{throw new HttpError(signal.aborted?504:502,'无法读取所选分组调用凭据；未修改上游或保存绑定。');}
  if(response.redirected||!response.ok){await response.body?.cancel().catch(()=>{});throw new HttpError(502,response.status===404||response.status===405?'当前 Sub2API 版本未提供分组调用凭据读取接口；不会扫描其他用户或创建 Key。':'Sub2API 拒绝调用凭据读取，请核对管理员授权。');}
  let payload:unknown;
  try{if(!response.body)throw protocolError();const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;bytesTotal+=part.value.byteLength;if(size>2*1024*1024||bytesTotal>8*1024*1024){await reader.cancel();throw protocolError();}parts.push(part.value);}}finally{reader.releaseLock();}
   const text=Buffer.concat(parts).toString('utf8');if(text.includes(adminKey))throw protocolError();payload=JSON.parse(text);
  }catch{throw protocolError();}
  const envelope=record(payload);if(envelope.code!==0)throw protocolError();const data=record(envelope.data);
  if(data.page!==page||data.page_size!==50||typeof data.total!=='number'||!Number.isSafeInteger(data.total)||data.total<0||data.total>2000||!Array.isArray(data.items)||data.items.length>50)throw protocolError();
  for(const raw of data.items){const key=parseKey(raw,groupId,adminKey);if(seen.has(key.keyId))throw protocolError();seen.add(key.keyId);keys.push(key);}
  if(page*50>=data.total)return keys;
  if(data.items.length!==50)throw protocolError();
 }
 throw protocolError();
}
