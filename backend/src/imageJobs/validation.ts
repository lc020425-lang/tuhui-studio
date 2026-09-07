import {createHash} from 'node:crypto';
import {objectFields} from '../identity/types';
import {assetId} from '../assets/validation';
import {HttpError} from '../utils/httpError';
import type {ImageDescriptor,ImageSubmission,QueueLimits,StagingReceipt} from './types';
const invalid=()=>new HttpError(400,'Invalid image task parameters');
export function integer(value:unknown,min:number,max:number):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)throw invalid();return value;}
function text(value:unknown,max:number):string {if(typeof value!=='string'||!value.trim()||value.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))throw invalid();return value.trim();}
export function descriptor(value:unknown):ImageDescriptor {
 const v=objectFields(value,['provider','model','prompt','width','height','quality','contractFingerprint']);
 const provider=text(v.provider,120),model=text(v.model,200);
 if(v.contractFingerprint!==undefined&&(typeof v.contractFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(v.contractFingerprint)))throw invalid();
 if(!/^[a-zA-Z0-9:_-]+$/.test(provider)||typeof v.quality!=='string'||!['low','medium','high'].includes(v.quality))throw invalid();
 return {provider,model,prompt:text(v.prompt,6000),width:integer(v.width,64,8192),height:integer(v.height,64,8192),quality:v.quality as ImageDescriptor['quality'],...(v.contractFingerprint?{contractFingerprint:v.contractFingerprint as string}:{})};
}
export function submission(value:unknown):ImageSubmission {
 const v=objectFields(value,['schemeId','inputRevision','requestKey','jobs']);
 // This initial boundary only supports controlled samples. Suite submissions need
 // a verified successful sample and a separate, typed source-selection contract.
 if(!Array.isArray(v.jobs)||v.jobs.length<1||v.jobs.length>4)throw invalid();
 return {schemeId:assetId(v.schemeId),inputRevision:integer(v.inputRevision,1,Number.MAX_SAFE_INTEGER),requestKey:assetId(v.requestKey),jobs:v.jobs.map(descriptor)};
}
export function queueLimits(value:unknown):QueueLimits {
 const v=objectFields(value,['global','provider','user','storage','leaseMs','maxStorageAttempts']);
 return {global:integer(v.global,1,30),provider:integer(v.provider,1,30),user:integer(v.user,1,10),storage:integer(v.storage,1,10),leaseMs:integer(v.leaseMs,1000,300000),maxStorageAttempts:integer(v.maxStorageAttempts,1,5)};
}
export function stagingReceipt(value:unknown):StagingReceipt {
 const v=objectFields(value,['key','checksum','mime','bytes']);
 if(typeof v.checksum!=='string'||!/^[a-f0-9]{64}$/.test(v.checksum)||typeof v.mime!=='string'||!['image/png','image/jpeg','image/webp'].includes(v.mime))throw invalid();
 return {key:assetId(v.key),checksum:v.checksum,mime:v.mime as StagingReceipt['mime'],bytes:integer(v.bytes,1,64*1024*1024)};
}
export const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
