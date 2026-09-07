import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const outgoing=vi.hoisted(()=>vi.fn());
vi.mock('../src/services/aiProviders/proxyFetch',async importOriginal=>({...await importOriginal<object>(),outboundFetch:outgoing}));
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture());
import {PrismaClient} from '@prisma/client';
import {copyFileSync,constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
let db:PrismaClient;vi.mock('../src/utils/prisma',()=>({get prisma(){return db;}}));
import {createSub2ApiCatalogService} from '../src/sub2api/service';
import {createSub2ApiCatalogRouter} from '../src/routes/sub2api';
import {SUB2API_CATALOG_KEYS as K,SUB2API_MODEL_SYNC_KEYS as OLD,encryptSiteConfigSecret,decryptSiteConfigSecret} from '../src/utils/siteConfigSecret';
import {getJwtSecret} from '../src/config/environment';
import {errorHandler} from '../src/middleware/errorHandler';
import type {Sub2ApiModelSyncResult} from '../src/services/sub2apiModelSync';
let admin:{userId:string;tokenVersion:number},member:typeof admin;
const base='http://127.0.0.1:19876/service',key='fixture-admin-secret-not-real';
const entry={id:'a'.repeat(24),groupId:7,groupName:'Fixture group',model:'fixture-image',suggestedGroup:'image' as const,source:'admin-group-candidates' as const,availability:'unverified' as const};
function result():Sub2ApiModelSyncResult{return {models:[entry.model],catalog:[entry],activeGroupCount:1,failedGroupCount:0,warnings:['Fixture candidates only']};}
const discover=vi.fn(async(_base:string,_key:string,options?:{beforeRequest?:()=>Promise<void>})=>{await options?.beforeRequest?.();return result();});
let service:ReturnType<typeof createSub2ApiCatalogService>;
function deferred(){let resolve!:(r:Sub2ApiModelSyncResult)=>void;const promise=new Promise<Sub2ApiModelSyncResult>(yes=>{resolve=yes});return {promise,resolve};}
beforeEach(async()=>{
 const file=path.join(fixture.fixture,'catalog-'+randomUUID()+'.db');copyFileSync(path.join(fixture.fixture,'fixture.db'),file,constants.COPYFILE_EXCL);db=new PrismaClient({datasources:{db:{url:'file:'+file.replace(/\\/g,'/')}}});
 const a=await db.user.create({data:{username:'fixture-admin',password:'not-a-login',roles:{create:{role:'admin'}}}}),b=await db.user.create({data:{username:'fixture-member',password:'not-a-login'}});admin={userId:a.id,tokenVersion:0};member={userId:b.id,tokenVersion:0};discover.mockReset();discover.mockImplementation(async(_b,_k,o)=>{await o?.beforeRequest?.();return result();});service=createSub2ApiCatalogService(db,discover);
});
afterEach(()=>db.$disconnect());
async function sync(){const cfg=await service.get(admin);return service.sync(admin,{baseUrl:base,apiKey:key,revision:cfg.revision});}
const token=(actor:typeof admin)=>jwt.sign({userId:actor.userId,tokenVersion:actor.tokenVersion,tokenType:'user'},getJwtSecret(),{algorithm:'HS256',expiresIn:'1h'});
function app(){const a=express();a.use(express.json());a.use('/config/admin/sub2api',createSub2ApiCatalogRouter(service));a.use(errorHandler);return a;}
describe('administrator-only, credential-bound Sub2API catalog configuration',()=>{
 it('has a secret-free empty configuration and accepts only two visible values plus a revision',async()=>{
  const initial=await service.get(admin);expect(initial).toMatchObject({baseUrl:'',adminKey:'',adminKeyConfigured:false,models:[],catalog:[],catalogCurrent:false});expect(initial.revision).toMatch(/^[a-f0-9]{64}$/);
  const saved=await sync();expect(saved.success).toBe(true);expect(saved.adminKey).toBe('');expect(saved.adminKeyConfigured).toBe(true);expect(saved.catalogCurrent).toBe(true);expect(saved.revision).not.toBe(initial.revision);expect(JSON.stringify(saved)).not.toContain(key);
  const row=await db.siteConfig.findUniqueOrThrow({where:{key:K.adminKey}});expect(row.value).not.toContain(key);expect(decryptSiteConfigSecret(row.value,K.adminKey)).toBe(key);
 });
 it('never exposes or enumerates invocation keys and preserves all legacy settings exactly',async()=>{
  const before=[{key:OLD.baseUrl,value:'https://legacy.invalid'},{key:OLD.bindings,value:encryptSiteConfigSecret(JSON.stringify({'legacy-model':'fixture-legacy-invocation-key'}),OLD.bindings)},{key:OLD.catalog,value:encryptSiteConfigSecret(JSON.stringify([{apiKey:'fixture-legacy-invocation-key'}]),OLD.catalog)}];
  for(const row of before)await db.siteConfig.create({data:row});await sync();
  const after=await db.siteConfig.findMany({where:{key:{in:before.map(r=>r.key)}},select:{key:true,value:true},orderBy:{key:'asc'}});expect(after).toEqual([...before].sort((a,b)=>a.key.localeCompare(b.key)));
  expect(JSON.stringify(await service.get(admin))).not.toContain('fixture-legacy-invocation-key');expect(await db.apiConfig.count({where:{provider:{startsWith:'custom-'}}})).toBe(0);
 });
 it('does not reuse a stored management key after changing its target or installation prefix',async()=>{
  const saved=await sync();discover.mockClear();await expect(service.sync(admin,{baseUrl:'http://127.0.0.1:19876/other',apiKey:'',revision:saved.revision})).rejects.toMatchObject({statusCode:400});expect(discover).not.toHaveBeenCalled();
  const refreshed=await service.sync(admin,{baseUrl:base+'/v1',apiKey:'',revision:saved.revision});expect(refreshed.adminKeyConfigured).toBe(true);expect(discover).toHaveBeenCalledTimes(1);
 });
 it('retains saved configuration and old catalog on upstream errors without reflecting upstream secrets',async()=>{
  const saved=await sync(),before=await db.siteConfig.findMany({orderBy:{key:'asc'}});discover.mockRejectedValueOnce(Error('reflected '+key));
  await expect(service.sync(admin,{baseUrl:base,apiKey:key,revision:saved.revision})).rejects.not.toThrow(key);expect(await db.siteConfig.findMany({orderBy:{key:'asc'}})).toEqual(before);
 });
 it('rejects ordinary members, role spoofing and invalid sessions before sending a key',async()=>{
  const cfg=await service.get(admin);await expect(service.get(member)).rejects.toMatchObject({statusCode:403});
  await expect(service.sync(member,{baseUrl:base,apiKey:key,revision:cfg.revision})).rejects.toMatchObject({statusCode:403});
  await expect(service.sync(admin,{baseUrl:base,apiKey:key,revision:cfg.revision,userId:1})).rejects.toMatchObject({statusCode:400});expect(discover).not.toHaveBeenCalled();
 });
 it('refuses stale revisions before outbound work or local import',async()=>{
  const cfg=await service.get(admin);await sync();discover.mockClear();await expect(service.sync(admin,{baseUrl:base,apiKey:key,revision:cfg.revision})).rejects.toMatchObject({statusCode:409});expect(discover).not.toHaveBeenCalled();
  await expect(service.importModel(admin,{bindingId:entry.id,revision:cfg.revision,group:'image',apiProtocol:'openai-images'})).rejects.toMatchObject({statusCode:409});
 });
 it('does not let a late remote response overwrite a newer configuration',async()=>{
  const original=await service.get(admin),slow=deferred(),entered=deferred();
  discover.mockImplementationOnce(async(_b,_k,o)=>{await o?.beforeRequest?.();entered.resolve(result());return slow.promise;});
  const pending=service.sync(admin,{baseUrl:base,apiKey:key,revision:original.revision});const observed=pending.catch(()=>undefined);await entered.promise;
  const latest=await service.sync(admin,{baseUrl:'http://127.0.0.1:19877',apiKey:'fixture-other-admin-key',revision:original.revision});slow.resolve(result());await expect(pending).rejects.toMatchObject({statusCode:409});await observed;expect((await service.get(admin)).baseUrl).toBe(latest.baseUrl);
 });
 it('rechecks administrator authority before storing a delayed response',async()=>{
  const cfg=await service.get(admin),slow=deferred(),entered=deferred();discover.mockImplementationOnce(async()=>{entered.resolve(result());return slow.promise;});
  const pending=service.sync(admin,{baseUrl:base,apiKey:key,revision:cfg.revision}),observed=pending.catch(()=>undefined);await entered.promise;
  await db.user.create({data:{username:'fixture-second-admin',password:'not-a-login',roles:{create:{role:'admin'}}}});
  await db.user.update({where:{id:admin.userId},data:{isActive:false,tokenVersion:{increment:1}}});slow.resolve(result());await expect(pending).rejects.toMatchObject({statusCode:401});await observed;expect(await db.siteConfig.count({where:{key:K.adminKey}})).toBe(0);
 });
 it('imports a disabled provider draft with no invocation key and no inferred vision capability',async()=>{
  const cfg=await sync();const imported=await service.importModel(admin,{bindingId:entry.id,revision:cfg.revision,group:'language',apiProtocol:'openai-messages'});
  expect(imported).toMatchObject({success:true,isActive:false,requiresApiKey:true,alreadyImported:false});const stored=await db.apiConfig.findUniqueOrThrow({where:{provider:imported.provider}});
  expect(stored.apiKey).toBe('');expect(stored.isActive).toBe(false);expect(stored.baseUrl).toBe(base+'/v1');expect(JSON.parse(stored.capabilities ?? '{}')[entry.model]).toMatchObject({text:true,multimodal:false});expect(JSON.stringify(stored)).not.toContain(key);
 });
 it('keeps explicit manual provider changes and keys on repeated import',async()=>{
  const cfg=await sync(),payload={bindingId:entry.id,revision:cfg.revision,group:'image',apiProtocol:'openai-images'};const first=await service.importModel(admin,payload);
  await db.apiConfig.update({where:{provider:first.provider},data:{displayName:'Human edited',isActive:true,apiKey:'fixture-own-invocation-key',capabilities:'{}'}});const before=await db.apiConfig.findUniqueOrThrow({where:{provider:first.provider}});
  const next=await service.importModel(admin,payload);expect(next.alreadyImported).toBe(true);expect(await db.apiConfig.findUniqueOrThrow({where:{provider:first.provider}})).toEqual(before);
 });
 it('rejects unlisted models, protocol mismatches, arrays as booleans and forbidden secret fields',async()=>{
  const cfg=await sync(),payload={bindingId:entry.id,revision:cfg.revision,group:'image',apiProtocol:'openai-images'};
  await expect(service.importModel(admin,{...payload,bindingId:'b'.repeat(24)})).rejects.toMatchObject({statusCode:404});
  await expect(service.importModel(admin,{...payload,apiProtocol:'openai-messages'})).rejects.toMatchObject({statusCode:400});
  await expect(service.importModel(admin,{...payload,imageToImage:['true']})).rejects.toMatchObject({statusCode:400});
  await expect(service.importModel(admin,{...payload,apiKey:key})).rejects.toMatchObject({statusCode:400});expect(await db.apiConfig.count({where:{provider:{startsWith:'custom-'}}})).toBe(0);
 });
 it('serves the actual authenticated two-field HTTP contract without echoing validation inputs',async()=>{
  const server=app();await request(server).get('/config/admin/sub2api').expect(401);await request(server).get('/config/admin/sub2api').set('Authorization','Bearer '+token(member)).expect(403);
  const initial=await request(server).get('/config/admin/sub2api').set('Authorization','Bearer '+token(admin)).expect(200);expect(initial.headers['cache-control']).toContain('no-store');
  const syncResponse=await request(server).post('/config/admin/sub2api/sync').set('Authorization','Bearer '+token(admin)).send({baseUrl:base,apiKey:key,revision:initial.body.revision}).expect(200);expect(syncResponse.text).not.toContain(key);
  const bad=await request(server).post('/config/admin/sub2api/sync').set('Authorization','Bearer '+token(admin)).send({baseUrl:base,apiKey:key+'\n',revision:syncResponse.body.revision}).expect(400);expect(bad.text).not.toContain(key);
  const imported=await request(server).post('/config/admin/sub2api/import').set('Authorization','Bearer '+token(admin)).send({bindingId:entry.id,revision:syncResponse.body.revision,group:'image',apiProtocol:'openai-images'}).expect(200);expect(imported.body.isActive).toBe(false);
 });
 it('rejects corrupted saved enum types rather than coercing them into frontend catalog entries',async()=>{
  await sync();await db.siteConfig.update({where:{key:K.catalog},data:{value:encryptSiteConfigSecret(JSON.stringify([{...entry,suggestedGroup:['image']}]),K.catalog)}});
  await expect(service.get(admin)).rejects.toMatchObject({statusCode:409});
 });

 it('uses the same installation prefix through the real service, adapter, storage and empty-Key retry',async()=>{
  const real=createSub2ApiCatalogService(db);outgoing.mockReset();outgoing.mockImplementation(()=>Promise.resolve(new Response(JSON.stringify({code:0,data:[]}))));
  const cfg=await real.get(admin);const saved=await real.sync(admin,{baseUrl:base+'/v1',apiKey:key,revision:cfg.revision});expect(saved.baseUrl).toBe(base);expect(saved.catalogCurrent).toBe(true);
  await real.sync(admin,{baseUrl:saved.baseUrl,apiKey:'',revision:saved.revision});
  expect(outgoing.mock.calls.map(call=>String(call[0]))).toEqual([base+'/api/v1/admin/groups/all',base+'/api/v1/admin/groups/all']);
 });
 it.each(['/p/v1/v1/v1','/p/v1/api/v1','/p//v1'])('rejects ambiguous repeated API suffix %s before the real adapter can send a Key',async suffix=>{
  const real=createSub2ApiCatalogService(db);outgoing.mockReset();outgoing.mockImplementation(()=>Promise.resolve(new Response(JSON.stringify({code:0,data:[]}))));
  const cfg=await real.get(admin);await expect(real.sync(admin,{baseUrl:'http://127.0.0.1:19876'+suffix,apiKey:key,revision:cfg.revision})).rejects.toMatchObject({statusCode:400});
  expect(outgoing).not.toHaveBeenCalled();expect(await db.siteConfig.count({where:{key:K.adminKey}})).toBe(0);
 });

 it('will not silently rebind a previously stored non-canonical modern address',async()=>{
  await sync();const encrypted=(await db.siteConfig.findUniqueOrThrow({where:{key:K.adminKey}})).value;
  await db.siteConfig.update({where:{key:K.baseUrl},data:{value:base+'/v1'}});const cfg=await service.get(admin);expect(cfg.catalogCurrent).toBe(false);expect(cfg.adminKeyConfigured).toBe(false);
  discover.mockClear();await expect(service.sync(admin,{baseUrl:base,apiKey:'',revision:cfg.revision})).rejects.toMatchObject({statusCode:400});expect(discover).not.toHaveBeenCalled();
  expect((await db.siteConfig.findUniqueOrThrow({where:{key:K.adminKey}})).value).toBe(encrypted);
 });

});
