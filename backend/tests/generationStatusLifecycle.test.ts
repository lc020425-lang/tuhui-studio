import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const sandbox = await vi.hoisted(async () => (await import('./imageLifecycleFixture')).allocateImageFixture());
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/utils/prisma';
import { generateRouter } from '../src/routes/generate';
import { fixtureImage, initializeImageFixture, resetImageFixture } from './imageLifecycleFixture';
const app=express();app.use('/generate',generateRouter);
const errors:ErrorRequestHandler=(error,_req,res,_next)=>res.status(error.statusCode||500).json({error:error.message});app.use(errors);
let owner:string,other:string,token:string;
beforeAll(async()=>initializeImageFixture(prisma,sandbox.databaseUrl));
beforeEach(async()=>{
 await resetImageFixture(prisma);
 owner=(await prisma.user.create({data:{username:'status-owner',password:'non-login-fixture'}})).id;
 other=(await prisma.user.create({data:{username:'status-other',password:'non-login-fixture'}})).id;
 token=jwt.sign({userId:owner,tokenVersion:0,tokenType:'user'},process.env.JWT_SECRET!,{expiresIn:'5m'});
});
afterAll(async()=>prisma.$disconnect());
function get(id:string){return request(app).get('/generate/status/'+id).auth(token,{type:'bearer'});}

describe('generation status preserves execution history but denies discarded media',()=>{
 it('reports owned active completed images normally',async()=>{
  const image=await fixtureImage(prisma,sandbox.uploads,owner,{isPublic:false,accessToken:'private-fixture-token'});
  const response=await get(image.id);expect(response.status).toBe(200);expect(response.body.status).toBe('completed');expect(response.body.imageUrl).toBeTruthy();expect(response.body).not.toHaveProperty('accessToken');
 });
 it('does not emit a fresh access URL for a cleanup tombstone even while files await deletion',async()=>{
  const image=await fixtureImage(prisma,sandbox.uploads,owner,{lifecycle:'discarded',discardedAt:new Date(),isPublic:false,accessToken:'discarded-fixture-token'});
  const response=await get(image.id);expect(response.status).toBe(410);expect(response.body.code).toBe('IMAGE_DISCARDED');expect(response.body).not.toHaveProperty('imageUrl');
  expect((await prisma.generatedImage.findUniqueOrThrow({where:{id:image.id}})).status).toBe('completed');
 });
 it('keeps other owners tombstones indistinguishable from missing records',async()=>{
  const image=await fixtureImage(prisma,sandbox.uploads,other,{lifecycle:'discarded',discardedAt:new Date()});
  const response=await get(image.id);expect(response.status).toBe(404);expect(response.body).not.toHaveProperty('code');
 });
 it('reports missing completed media without inventing a model failure or resubmission',async()=>{
  const image=await fixtureImage(prisma,sandbox.uploads,owner,{imageUrl:'',thumbnailUrl:''});
  expect((await get(image.id)).status).toBe(410);expect(await prisma.generatedImage.count()).toBe(1);
 });
});


describe('generation status exposes only verified, internally consistent dimensions',()=>{
 it('distinguishes an actual file size mismatch from a failed generation',async()=>{
  const image=await fixtureImage(prisma,sandbox.uploads,owner,{width:1254,height:1254,diagnostics:JSON.stringify({image_size:{version:1,requestedWidth:1024,requestedHeight:1024,actualWidth:1254,actualHeight:1254}})});
  const res=await get(image.id);expect(res.status).toBe(200);expect(res.body.status).toBe('completed');
  expect(res.body.imageSize).toEqual({requestedWidth:1024,requestedHeight:1024,actualWidth:1254,actualHeight:1254,matchesRequest:false});
 });
 it('does not label legacy request dimensions as measured file dimensions',async()=>{
  const image=await fixtureImage(prisma,sandbox.uploads,owner,{diagnostics:'{}'});expect((await get(image.id)).body.imageSize).toBeNull();
 });
 it.each(['not-json',JSON.stringify({image_size:{version:1,requestedWidth:1024,requestedHeight:1024,actualWidth:'fixture-private-text',actualHeight:1254}}),JSON.stringify({image_size:{version:1,requestedWidth:1024,requestedHeight:1024,actualWidth:1254,actualHeight:1254}})])('does not reflect malformed or stale size metadata %s',async diagnostics=>{
  const image=await fixtureImage(prisma,sandbox.uploads,owner,{width:512,height:512,diagnostics});const res=await get(image.id);expect(res.body.imageSize).toBeNull();expect(JSON.stringify(res.body)).not.toContain('fixture-private-text');
 });
});
