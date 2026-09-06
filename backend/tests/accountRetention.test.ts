import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const sandbox=await vi.hoisted(async()=> (await import('./imageLifecycleFixture')).allocateImageFixture());
import express,{type ErrorRequestHandler} from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/utils/prisma';
import { adminRouter } from '../src/routes/admin';
import { initializeImageFixture } from './imageLifecycleFixture';
const app=express();app.use(express.json());app.use('/admin',adminRouter);
const errors:ErrorRequestHandler=(error,_req,res,_next)=>res.status(error.statusCode||500).json({error:error.message});app.use(errors);
let memberId:string,token:string,videoFile:string;
beforeAll(async()=>{
 await initializeImageFixture(prisma,sandbox.databaseUrl);
 await prisma.$executeRawUnsafe('CREATE TABLE "Admin" (id TEXT PRIMARY KEY, username TEXT UNIQUE, password TEXT, tokenVersion INTEGER DEFAULT 0, isBootstrap BOOLEAN DEFAULT false, createdAt DATETIME DEFAULT CURRENT_TIMESTAMP, updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP)');
 await prisma.$executeRawUnsafe('CREATE TABLE "GeneratedVideo" (id TEXT PRIMARY KEY, userId TEXT REFERENCES "User"(id) ON DELETE CASCADE, videoUrl TEXT, storageDir TEXT)');
 const adminId=(await prisma.user.create({data:{username:'retention-admin',password:'not-a-login-password',roles:{create:{role:'admin'}}}})).id;
 token=jwt.sign({userId:adminId,tokenType:'user',tokenVersion:0},process.env.JWT_SECRET!,{expiresIn:'5m'});
 memberId=(await prisma.user.create({data:{username:'retained-member',password:'not-a-login-password'}})).id;
 const videos=path.join(sandbox.root,'videos');mkdirSync(videos);videoFile=path.join(videos,'retained.mp4');writeFileSync(videoFile,'owned test bytes');
 await prisma.$executeRawUnsafe('INSERT INTO "GeneratedVideo" (id,userId,videoUrl,storageDir) VALUES (?,?,?,?)',randomUUID(),memberId,'/videos/retained.mp4',videos);
});
afterAll(async()=>prisma.$disconnect());

describe('legacy hard-delete endpoint is contained before asset ownership is introduced',()=>{
 it('rejects authenticated hard deletion without changing the account or files',async()=>{
  const response=await request(app).delete('/admin/users/'+memberId).auth(token,{type:'bearer'});
  expect(response.status).toBe(405);
  expect(response.body.code).toBe('ACCOUNT_HARD_DELETE_DISABLED');
  expect((await prisma.user.findUniqueOrThrow({where:{id:memberId}})).isActive).toBe(true);
  expect(existsSync(videoFile)).toBe(true);
 });
});
