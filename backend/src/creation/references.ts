import {Prisma} from '@prisma/client';
import {HttpError} from '../utils/httpError';
import {executableAssetFilter} from '../assets/access';
import {parseContent} from '../skills/validation';
import type {CreationInputs,MaterialSnapshot,StoredInputs,SkillSnapshot} from './types';
export interface CreationPrincipal {id:string;isAdmin:boolean}
export async function readSkill(tx:Prisma.TransactionClient,actor:CreationPrincipal,skill:CreationInputs['skill']):Promise<SkillSnapshot|null> {
 if(!skill)return null;
 const version=await tx.skillVersion.findFirst({where:{id:skill.versionId,skillId:skill.skillId,skill:{is:{archivedAt:null,...(actor.isAdmin?{}:{ownerId:actor.id})}}}});
 if(!version)throw new HttpError(409,'The selected personal Skill is no longer available');
 const content=parseContent({name:version.name,description:version.description,document:JSON.parse(version.document)});
 return {skillId:version.skillId,versionId:version.id,name:version.name,number:version.number,document:content.document};
}
export async function availableMaterial(tx:Prisma.TransactionClient,actor:CreationPrincipal,versionId:string){return tx.assetVersion.findFirst({where:{id:versionId,asset:{is:executableAssetFilter({userId:actor.id,isAdmin:actor.isAdmin})}},include:{asset:true}});}
export async function captureInputs(tx:Prisma.TransactionClient,actor:CreationPrincipal,schemeId:string,values:CreationInputs):Promise<StoredInputs>{
 const materials:MaterialSnapshot[]=[];
 for(const input of values.references){
  const version=await availableMaterial(tx,actor,input.assetVersionId);if(!version)throw new HttpError(409,'A selected material is no longer available');
  const asset=version.asset;
  const reference=await tx.assetReference.create({data:{assetVersionId:version.id,role:input.role,description:input.description,schemeId,createdById:actor.id,assetName:asset.name,assetDescription:asset.description,assetOwnerId:asset.ownerId,assetProjectId:asset.projectId,assetSchemeId:asset.schemeId}});
  const prefix='/api/assets/'+asset.id+'/versions/'+version.id;
  materials.push({...input,referenceId:reference.id,assetId:asset.id,name:asset.name,mime:version.mime,width:version.width,height:version.height,bytes:version.bytes,checksum:version.checksum,projectId:asset.projectId,contentPath:prefix+'/content',previewPath:prefix+'/preview'});
 }
 return {values,materials,skill:await readSkill(tx,actor,values.skill)};
}
export async function inspectInputs(tx:Prisma.TransactionClient,actor:CreationPrincipal,stored:StoredInputs){
 const warnings:string[]=[];const materials=[];
 for(const saved of stored.materials){const current=await availableMaterial(tx,actor,saved.assetVersionId);if(current){materials.push({...saved,available:true});}else{warnings.push('A selected material is unavailable or its scope changed');materials.push({...saved,name:'不可用素材',mime:'',width:0,height:0,bytes:0,checksum:'',projectId:null,contentPath:'',previewPath:'',available:false});}}
 let skill:(SkillSnapshot&{available:true})|{skillId:string;versionId:string;available:false}|null=null;
 if(stored.values.skill){try{const current=await readSkill(tx,actor,stored.values.skill);if(current)skill={...current,available:true};}catch(error){if(!(error instanceof HttpError))throw error;warnings.push('The personal Skill is unavailable or was archived');skill={...stored.values.skill,available:false};}}
 return {warnings,materials,skill};
}
