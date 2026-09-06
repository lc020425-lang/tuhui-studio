'use strict';
// Usage: node identity-boundary-recheck.cjs <repository-root> [--include-child-scope]
// Writes ONLY its own result artifact and fresh OS-temp fixtures. No application
// database, environment/profile file, model endpoint, or repository source is used/changed.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const root = fs.realpathSync(process.argv[2] || process.cwd());
const backend = path.join(root, 'backend');
const watched = ['backend/src/assets/service.ts','backend/src/assets/access.ts','backend/src/assets/types.ts','backend/src/routes/assets.ts','backend/src/middleware/auth.ts','backend/src/identity/service.ts','backend/src/identity/transaction.ts'];
const fingerprints = () => Object.fromEntries(watched.map(file => [file,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex')]));
const before = fingerprints();
const context = require(path.join(root,'scripts/testing/process-environment.cjs')).createTestContext(root);
context.env.IDENTITY_REVIEW_INCLUDE_CHILD_SCOPE = process.argv.includes('--include-child-scope') ? '1' : '0';
fs.copyFileSync(path.join(backend,'prisma/schema.prisma'),path.join(context.fixture,'schema.prisma'));
fs.cpSync(path.join(backend,'prisma/migrations'),path.join(context.fixture,'migrations'),{recursive:true,errorOnExist:true,force:false});
const migration = spawnSync(process.execPath,[path.join(backend,'node_modules/prisma/build/index.js'),'migrate','deploy','--schema',path.join(context.fixture,'schema.prisma')],{cwd:context.fixture,env:context.env,encoding:'utf8',timeout:60000});
if(migration.status !== 0 || migration.error) throw new Error('Disposable migration failed; application database was not used');
const run = spawnSync(process.execPath,['-r','ts-node/register/transpile-only','-e','('+runProbes.toString()+')()'],{cwd:backend,env:context.env,encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
const rows = (run.stdout || '').split(/\r?\n/).filter(line=>line.startsWith('REVIEW_RESULT ')).map(line=>JSON.parse(line.slice(14)));
const after = fingerprints();
const report = {createdAt:new Date().toISOString(),repository:root,fixture:context.fixture,exitCode:run.status,sourceChanged:JSON.stringify(before)!==JSON.stringify(after),sourceFingerprints:after,results:rows};
const reportPath = path.join(context.fixture,'boundary-result.json');
fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
for(const row of rows) console.log(JSON.stringify(row));
console.log('Report: '+reportPath);
console.log('Source changed during run: '+report.sourceChanged);
if(run.status !== 0 || run.error || !rows.length || report.sourceChanged) process.exitCode=1;

async function runProbes() {
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const path = require('node:path');
  const http = require('node:http');
  const express = require('express');
  const request = require('supertest');
  const sharp = require('sharp');
  const {prisma:db} = require('./src/utils/prisma');
  const {createIdentityService} = require('./src/identity/service');
  const {accountSession} = require('./src/identity/session');
  const multipartModule = require('./src/assets/multipart');
  const storageModule = require('./src/assets/storage');
  const originalReadMultipart = multipartModule.readAssetMultipart;
  const originalCreateStorage = storageModule.createAssetStorage;
  let multipartObserved, afterStore;
  // Observe the REAL parser after the route's REAL authentication. Unlike the
  // original diagnostic observer, this does not add or duplicate authentication.
  multipartModule.readAssetMultipart = function(req) {
    const reading=originalReadMultipart(req);
    if(multipartObserved){const notify=multipartObserved;multipartObserved=undefined;notify();}
    return reading;
  };
  // Gate only after REAL storage returns a REAL lease, to test the final
  // transaction and real file compensation. No auth, DB result, or error is mocked.
  storageModule.createAssetStorage = function(...args) {
    const storage=originalCreateStorage(...args);
    return {...storage,async store(...storeArgs){
      const lease=await storage.store(...storeArgs);
      if(afterStore){const hook=afterStore;afterStore=undefined;await hook();}
      return lease;
    }};
  };
  const {createAssetService} = require('./src/assets/service');
  const {createAssetsRouter} = require('./src/routes/assets');
  const {createIdentityRouter} = require('./src/routes/identity');
  const {errorHandler} = require('./src/middleware/errorHandler');
  const identity=createIdentityService(db), assets=createAssetService(db);
  const app=express();app.use(express.json());app.use('/api/identity',createIdentityRouter());app.use('/api/assets',createAssetsRouter(assets));app.use(errorHandler);
  const results=[];let serial=0, root, owner, recipient, png;
  const emit=row=>{results.push(row);console.log('REVIEW_RESULT '+JSON.stringify(row));};
  const check=async(name,group,work)=>{try{const evidence=await work();emit({name,group,passed:true,...evidence});}catch(error){emit({name,group,passed:false,error:error.code||error.name,status:error.statusCode,actual:error.actual,expected:error.expected});}};
  const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
  const deadline=async(promise)=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Probe deadline')),10000);})]);}finally{clearTimeout(timer);}};
  const createUser=(role='operator')=>db.user.create({data:{username:'review-user-'+(++serial),password:'synthetic-not-a-login',roles:{create:{role}}},include:{roles:true}});
  const actor=user=>({userId:user.id,tokenVersion:user.tokenVersion});
  const token=user=>accountSession(user).token;
  const createProject=()=>db.productProject.create({data:{sku:'REVIEW-'+(++serial),name:'Synthetic private project',visibility:'private',ownerId:owner.id,createdById:owner.id}});
  const createAsset=(fields={},user=owner)=>assets.create(actor(user),{name:'Synthetic private asset',description:'',visibility:'private',...fields},{bytes:png,mime:'image/png'});
  const getAsset=(user,id)=>request(app).get('/api/assets/'+id).auth(token(user),{type:'bearer'});
  const transfer=items=>request(app).post('/api/identity/handoffs').auth(token(root),{type:'bearer'}).send({fromUserId:owner.id,toUserId:recipient.id,items});
  const transferEvents=()=>db.identityEvent.count({where:{type:'ownership.transferred'}});
  const files=()=>{const directory=path.join(process.env.UPLOAD_DIR,'assets');return fs.existsSync(directory)?fs.readdirSync(directory,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile()).map(entry=>path.join(entry.parentPath,entry.name)).sort():[];};
  const observeWork=promise=>promise.then(value=>({status:200,value}),error=>({status:error.statusCode||500,error:error.code||error.name}));
  try {
    root=await createUser('admin');owner=await createUser();recipient=await createUser();
    png=await sharp({create:{width:2,height:2,channels:4,background:'#553399'}}).png().toBuffer();
    await check('active administrator can append to another owner private asset','finding-1',async()=>{
      const asset=await createAsset();
      const response=await request(app).post('/api/assets/'+asset.id+'/versions').auth(token(root),{type:'bearer'}).attach('file',png,{filename:'fixture.png',contentType:'image/png'});
      assert.equal(response.status,201);assert.equal(await db.assetVersion.count({where:{assetId:asset.id}}),2);
      return {status:response.status,versions:2};
    });
    for(const mode of ['deactivate','demote']) await check('partial multipart append after '+mode,'finding-1',async()=>{
      const pending=await createUser('admin'), asset=await createAsset(), beforeFiles=files();
      const reached=deferred();multipartObserved=reached.resolve;
      const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
      let client;
      try {
        const response=new Promise((resolve,reject)=>{
          client=http.request({host:'127.0.0.1',port:server.address().port,path:'/api/assets/'+asset.id+'/versions',method:'POST',headers:{Authorization:'Bearer '+token(pending),'Content-Type':'multipart/form-data; boundary=review-boundary'}},res=>{res.resume();res.once('end',()=>resolve(res.statusCode));});
          client.on('error',reject);client.flushHeaders();
        });
        response.catch(()=>{});
        await deadline(reached.promise);
        await identity.updateMember(actor(root),pending.id,{revision:1,...(mode==='deactivate'?{isActive:false}:{roles:['operator']})});
        const fresh=await getAsset(pending,asset.id);assert.equal(fresh.status,401);
        client.end(Buffer.concat([Buffer.from('--review-boundary\r\nContent-Disposition: form-data; name="file"; filename="fixture.png"\r\nContent-Type: image/png\r\n\r\n'),png,Buffer.from('\r\n--review-boundary--\r\n')]));
        const delayed=await deadline(response);
        assert.equal(delayed,401);assert.equal(await db.assetVersion.count({where:{assetId:asset.id}}),1);assert.deepEqual(files(),beforeFiles);
        return {freshStatus:fresh.status,delayedStatus:delayed,versions:1,filesUnchanged:true};
      }finally{multipartObserved=undefined;if(client)client.destroy();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
    });
    for(const operation of ['create','append']) await check('final '+operation+' transaction rejects revoked then restored session and compensates files','finding-1',async()=>{
      const pending=await createUser('admin'), asset=await createAsset(), beforeFiles=files(), assetCount=await db.asset.count();
      const reached=deferred(),release=deferred();afterStore=async()=>{reached.resolve();await release.promise;};
      const work=observeWork(operation==='create'?createAsset({},pending):assets.appendVersion(actor(pending),asset.id,{bytes:png,mime:'image/png'}));
      try {
        await deadline(reached.promise);assert.equal(files().length,beforeFiles.length+2);
        const disabled=await identity.updateMember(actor(root),pending.id,{revision:1,isActive:false});
        await identity.updateMember(actor(root),pending.id,{revision:disabled.revision,isActive:true});
        release.resolve();const outcome=await deadline(work);
        assert.equal(outcome.status,401);assert.equal(await db.asset.count(),assetCount);assert.equal(await db.assetVersion.count({where:{assetId:asset.id}}),1);assert.deepEqual(files(),beforeFiles);
        return {status:outcome.status,restoredAccountOldSessionRejected:true,filesCompensated:true};
      }finally{afterStore=undefined;release.resolve();await work;}
    });
    await check('asset-only handoff rejects inaccessible private parent with rollback','finding-2',async()=>{
      const project=await createProject(),asset=await createAsset({projectId:project.id}),before=await transferEvents();
      const response=await transfer([{type:'asset',id:asset.id}]);assert.equal(response.status,409);
      const kept=await db.asset.findUniqueOrThrow({where:{id:asset.id}});assert.equal(kept.ownerId,owner.id);assert.equal(kept.createdById,owner.id);assert.equal(kept.visibility,'private');assert.equal(await transferEvents(),before);
      assert.equal((await getAsset(owner,asset.id)).status,200);assert.equal((await getAsset(recipient,asset.id)).status,404);
      return {status:response.status,ownershipAndOriginUnchanged:true,noAuditEvent:true};
    });
    await check('failed second handoff item rolls back earlier ownership updates','finding-2',async()=>{
      const standalone=await createAsset(),project=await createProject(),nested=await createAsset({projectId:project.id}),before=await transferEvents();
      const response=await transfer([{type:'asset',id:standalone.id},{type:'asset',id:nested.id}]);assert.equal(response.status,409);
      for(const id of [standalone.id,nested.id]) assert.equal((await db.asset.findUniqueOrThrow({where:{id}})).ownerId,owner.id);
      assert.equal(await transferEvents(),before);return {status:409,bothOwnersRolledBack:true,noAuditEvent:true};
    });
    for(const assetFirst of [true,false]) await check('explicit project+asset transfer order '+(assetFirst?'asset-first':'project-first'),'finding-2',async()=>{
      const project=await createProject(),asset=await createAsset({projectId:project.id}),before=await transferEvents();
      const items=[{type:'asset',id:asset.id},{type:'project',id:project.id}];if(!assetFirst)items.reverse();
      const response=await transfer(items);assert.equal(response.status,200);assert.equal((await getAsset(recipient,asset.id)).status,200);
      const kept=await db.asset.findUniqueOrThrow({where:{id:asset.id}});assert.equal(kept.ownerId,recipient.id);assert.equal(kept.createdById,owner.id);assert.equal(kept.visibility,'private');assert.equal(await transferEvents(),before+1);
      return {status:200,recipientRead:200,originAndPrivacyPreserved:true};
    });
    await check('private scheme requires complete explicit parent scope in any order','finding-2',async()=>{
      const project=await createProject(),platform=await db.commercePlatform.create({data:{name:'Review platform '+(++serial)}});
      const scheme=await db.creationScheme.create({data:{name:'Private scheme',projectId:project.id,platformId:platform.id,ownerId:owner.id,createdById:owner.id,visibility:'private'}});
      const asset=await createAsset({schemeId:scheme.id});
      const invalid=await transfer([{type:'scheme',id:scheme.id}]);assert.equal(invalid.status,409);
      const response=await transfer([{type:'asset',id:asset.id},{type:'scheme',id:scheme.id},{type:'project',id:project.id}]);assert.equal(response.status,200);assert.equal((await getAsset(recipient,asset.id)).status,200);
      return {schemeOnly:409,explicitAssetSchemeProject:200,recipientRead:200};
    });
    if(process.env.IDENTITY_REVIEW_INCLUDE_CHILD_SCOPE==='1') await check('project-only handoff must not strand an unselected private child asset','known-child-scope-extension',async()=>{
      const project=await createProject(),asset=await createAsset({projectId:project.id}),before=await transferEvents();
      const response=await transfer([{type:'project',id:project.id}]);
      const sourceGet=await getAsset(owner,asset.id),recipientGet=await getAsset(recipient,asset.id);
      if(response.status!==409){emit({name:'project-only child scope diagnostic',group:'known-child-scope-extension',passed:false,handoffStatus:response.status,sourceGet:sourceGet.status,recipientGet:recipientGet.status,assetOwnerUnchanged:(await db.asset.findUniqueOrThrow({where:{id:asset.id}})).ownerId===owner.id});}
      assert.equal(response.status,409);assert.equal(sourceGet.status,200);assert.equal((await db.productProject.findUniqueOrThrow({where:{id:project.id}})).ownerId,owner.id);assert.equal(await transferEvents(),before);
      return {status:409,unselectedChildOwnerStillReads:true,ownershipAndAuditRolledBack:true};
    });
  }catch(error){emit({name:'fixture or probe setup',group:'setup',passed:false,error:error.code||error.name,status:error.statusCode});}
  finally{multipartModule.readAssetMultipart=originalReadMultipart;storageModule.createAssetStorage=originalCreateStorage;await db.$disconnect();}
  if(results.some(row=>!row.passed))process.exitCode=1;
}
