import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {constants,copyFileSync,mkdirSync} from 'node:fs';
import {PrismaClient} from '@prisma/client';
import sharp from 'sharp';
import {createAssetService} from '../src/assets/service';
import {createCreationService} from '../src/creation/service';
import {encryptApiKey} from '../src/utils/apiKeyCrypto';
import type {DatabaseFixture} from './databaseFixture';
export async function sampleFixture(fixture:DatabaseFixture){
 const id=randomUUID(),file=path.join(fixture.fixture,id+'.db'),uploads=path.join(fixture.fixture,id+'-uploads');copyFileSync(path.join(fixture.fixture,'fixture.db'),file,constants.COPYFILE_EXCL);mkdirSync(uploads);
 const db=new PrismaClient({datasources:{db:{url:'file:'+file.replace(/\\/g,'/')}}});
 const u=await db.user.create({data:{username:'fixture-operator',password:'not-a-login'}}),a=await db.user.create({data:{username:'fixture-admin',password:'not-a-login',roles:{create:{role:'admin'}}}});
 const actor={userId:u.id,tokenVersion:0},admin={userId:a.id,tokenVersion:0};
 const platform=await db.commercePlatform.create({data:{name:'Fixture platform',rules:JSON.stringify({mandatory:['KEEP_PRODUCT'],defaults:['Quiet background']})}});
 const project=await db.productProject.create({data:{sku:'FIXTURE-SKU',name:'Synthetic product',ownerId:u.id,createdById:u.id,visibility:'private',productRules:'{"fixtureFact":"Preserve original pattern"}'}});
 const scheme=await db.creationScheme.create({data:{name:'Synthetic sample scheme',projectId:project.id,platformId:platform.id,ownerId:u.id,createdById:u.id,visibility:'private'}});
 const bytes=await sharp({create:{width:64,height:64,channels:3,background:'#aadcee'}}).png().toBuffer();
 const assets=createAssetService(db,{uploadDir:uploads});const asset=await assets.create(actor,{name:'SYNTHETIC INPUT (not AI)',projectId:project.id,schemeId:scheme.id,visibility:'private'},{bytes,mime:'image/png'});
 const planning=createCreationService(db,{catalog:async()=>[{selection:'fixture::vision',provider:'fixture',model:'vision',label:'Synthetic planner'}],prepare:async()=>({selection:'fixture::vision',provider:'fixture',model:'vision',execute:async(_s,_b,before)=>{await before?.();return {summary:'Fixture only',directions:[{title:'Quiet',palette:'White',background:'Quiet table',lighting:'Soft',composition:'Centered',purpose:'Sample',prompt:'Keep product. Change only background.',risks:[]}],warnings:[],conflicts:[]};}})});
 const saved=await planning.save(actor,scheme.id,{revision:0,name:scheme.name,visibility:'private',platformId:platform.id,inputs:{requirements:'Fixture product scene',productFacts:'Keep the label and exact blue color.',modelSelection:'fixture::vision',references:[{assetVersionId:asset.versions[0].id,role:'product-subject',description:'Authoritative synthetic product'}],skill:null}});
 const run=await planning.plan(actor,scheme.id,{revision:saved.revision,requestKey:randomUUID()});const latest=await planning.get(actor,scheme.id);const workspace=await planning.select(actor,scheme.id,{revision:latest.revision,runId:run.id,directionId:run.output!.directions[0].id});
 const provider='custom-'+randomUUID(),model='fixture-image';await db.apiConfig.create({data:{provider,displayName:'Fixture images',apiKey:encryptApiKey('fixture-call-key-no-real-access',provider),isActive:true,baseUrl:'http://127.0.0.1:19876/v1',apiProtocol:'openai-images',models:JSON.stringify([model]),capabilities:JSON.stringify({[model]:{textToImage:true,imageToImage:true,strength:false}})}});
 return {db,databaseUrl:'file:'+file.replace(/\\/g,'/'),uploads,actor,admin,project,scheme,platform,asset,assets,planning,workspace,provider,model,selection:provider+'::'+model,bytes};
}
