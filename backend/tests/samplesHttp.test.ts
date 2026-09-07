import {beforeEach,afterEach,describe,it,expect,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture());
const holder=vi.hoisted(()=>({db:null as unknown as import('@prisma/client').PrismaClient}));vi.mock('../src/utils/prisma',()=>({get prisma(){return holder.db;}}));
import express from 'express';import request from 'supertest';import jwt from 'jsonwebtoken';import {randomUUID} from 'node:crypto';
import {sampleFixture} from './samplesFixture';import {getJwtSecret} from '../src/config/environment';import {createCreationRouter} from '../src/routes/creation';import {configRouter} from '../src/routes/config';import {errorHandler} from '../src/middleware/errorHandler';
let c:Awaited<ReturnType<typeof sampleFixture>>;const token=(a:{userId:string;tokenVersion:number})=>'Bearer '+jwt.sign({...a,tokenType:'user'},getJwtSecret(),{algorithm:'HS256',expiresIn:'1h'});
beforeEach(async()=>{c=await sampleFixture(fixture);holder.db=c.db;});afterEach(()=>c.db.$disconnect());
function app(){const a=express();a.use(express.json());a.use('/api/creation',createCreationRouter());a.use('/api/config',configRouter);a.use(errorHandler);return a;}
describe('sample flow real HTTP routes, no model network',()=>{
 it('mounts admin-only contract editing and authenticated sample polling/submission',async()=>{
  const a=app();await request(a).get('/api/config/admin/image-tasks').expect(401);await request(a).get('/api/config/admin/image-tasks').set('Authorization',token(c.actor)).expect(403);
  const current=await request(a).get('/api/config/admin/image-tasks').set('Authorization',token(c.admin)).expect(200);
  await request(a).put('/api/config/admin/image-tasks').set('Authorization',token(c.admin)).send({revision:current.body.revision,provider:c.provider,model:c.model,contract:{sizes:['1024x1024'],qualities:['medium'],maxReferences:1}}).expect(200);
  const prefix='/api/creation/schemes/'+c.scheme.id;await request(a).get(prefix+'/samples').expect(401);
  const view=await request(a).get(prefix+'/samples?page=1').set('Authorization',token(c.actor)).expect(200);expect(view.body.models[0].selection).toBe(c.selection);expect(view.headers['cache-control']).toContain('no-store');
  const body={revision:view.body.revision,inputRevision:view.body.inputRevision,requestKey:randomUUID(),modelSelection:c.selection,size:'1024x1024',quality:'medium',count:2};
  const first=await request(a).post(prefix+'/samples').set('Authorization',token(c.actor)).send(body).expect(202);expect(first.body.view.batches[0].jobs).toHaveLength(2);
  const lookup=await request(a).get(prefix+'/samples/by-request/'+body.requestKey).set('Authorization',token(c.actor)).expect(200);expect(lookup.body.batchId).toBe(first.body.batchId);
  await request(a).post(prefix+'/sample-selection').set('Authorization',token(c.actor)).send({revision:body.revision,jobId:first.body.view.batches[0].jobs[0].id}).expect(409);
  await request(a).get(prefix+'/samples?page=-1').set('Authorization',token(c.actor)).expect(400);
 });
});
