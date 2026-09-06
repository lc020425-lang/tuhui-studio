import {randomUUID} from 'node:crypto';
import {HttpError} from '../utils/httpError';
import {objectFields} from '../identity/types';
import type {CreationInputs,DirectionContent,PlanningOutput,ReferenceRole} from './types';
export const uuid=(value:unknown):string=>{if(typeof value!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))throw new HttpError(400,'A valid stable ID is required');return value;};
export function text(value:unknown,label:string,max:number,required=false):string {if(typeof value!=='string'||value.trim().length>max||(required&&!value.trim()))throw new HttpError(400,'Invalid '+label);return value.trim();}
export function revision(value:unknown):number {if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>=2147483647)throw new HttpError(400,'A valid revision is required');return value;}
export function parseInputs(value:unknown):CreationInputs {
 const input=objectFields(value,['requirements','productFacts','modelSelection','references','skill']);
 if(!Array.isArray(input.references)||input.references.length>8)throw new HttpError(400,'Choose up to 8 material versions');
 const references=input.references.map(raw=>{const r=objectFields(raw,['assetVersionId','role','description']);if(!['product-subject','product-detail','scene-reference'].includes(String(r.role)))throw new HttpError(400,'Invalid material purpose');return {assetVersionId:uuid(r.assetVersionId),role:r.role as ReferenceRole,description:text(r.description,'material description',1000)};});
 if(new Set(references.map(r=>r.assetVersionId)).size!==references.length)throw new HttpError(400,'Do not repeat the same material version');
 let skill:CreationInputs['skill']=null;
 if(input.skill!==null&&input.skill!==undefined){const s=objectFields(input.skill,['skillId','versionId']);skill={skillId:uuid(s.skillId),versionId:uuid(s.versionId)};}
 return {requirements:text(input.requirements,'requirements',10000),productFacts:text(input.productFacts,'product facts',5000),modelSelection:text(input.modelSelection,'planning model',250),references,skill};
}
export function parseSave(value:unknown) {
 const body=objectFields(value,['revision','name','visibility','platformId','inputs','adoptLegacy']);
 if(!['inherit','private','internal'].includes(String(body.visibility)))throw new HttpError(400,'Invalid scheme visibility');
 if(body.adoptLegacy!==undefined&&typeof body.adoptLegacy!=='boolean')throw new HttpError(400,'Explicit legacy adoption must be boolean');
 return {revision:revision(body.revision),name:text(body.name,'scheme name',200,true),visibility:body.visibility as 'inherit'|'private'|'internal',platformId:uuid(body.platformId),inputs:parseInputs(body.inputs),adoptLegacy:body.adoptLegacy===true};
}
function strings(value:unknown,label:string,maxItems:number,maxText:number):string[]{if(!Array.isArray(value)||value.length>maxItems)throw new HttpError(400,'Invalid '+label);return value.map(v=>text(v,label,maxText,true));}
export function parseDirection(value:unknown):DirectionContent {
 const d=objectFields(value,['title','palette','background','lighting','composition','purpose','prompt','risks']);
 return {title:text(d.title,'direction title',120,true),palette:text(d.palette,'palette',600,true),background:text(d.background,'background',1000,true),lighting:text(d.lighting,'lighting',600,true),composition:text(d.composition,'composition',1000,true),purpose:text(d.purpose,'purpose',600,true),prompt:text(d.prompt,'direction prompt',4000,true),risks:strings(d.risks,'risks',8,500)};
}
export function parseOutput(value:unknown):PlanningOutput {
 if(Buffer.byteLength(JSON.stringify(value)||'','utf8')>48*1024)throw new HttpError(502,'Planning output exceeds the supported limit');
 const output=objectFields(value,['summary','directions','warnings','conflicts']);
 if(!Array.isArray(output.directions)||output.directions.length<1||output.directions.length>4||!Array.isArray(output.conflicts)||output.conflicts.length>8)throw new HttpError(502,'Planning output is invalid');
 return {summary:text(output.summary,'summary',2000,true),directions:output.directions.map(d=>({...parseDirection(d),id:randomUUID()})),warnings:strings(output.warnings,'warnings',12,500),conflicts:output.conflicts.map(raw=>{const c=objectFields(raw,['message','sources']);if(!Array.isArray(c.sources)||c.sources.length<2||c.sources.length>4||c.sources.some(source=>!['platform','product-facts','requirements','skill'].includes(String(source))))throw new HttpError(502,'Invalid planning conflict');return {message:text(c.message,'conflict',1000,true),sources:c.sources as Array<'platform'|'product-facts'|'requirements'|'skill'>};})};
}
export function jsonObject(value:string):Record<string,unknown>{const parsed:unknown=JSON.parse(value);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new HttpError(409,'Stored rules are invalid');return parsed as Record<string,unknown>;}
