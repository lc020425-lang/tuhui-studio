import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
const generate=vi.hoisted(()=>vi.fn());
vi.mock('../src/services/generation',()=>({generateImage:generate}));
import { imageChatRouter } from '../src/routes/imageChat';
const app=express();app.use('/api/image-chat',imageChatRouter);
describe('retired continuous image chat endpoints',()=>{
 it.each([
  ['get','/models'],['get','/sessions'],['post','/sessions'],['get','/sessions/old'],['patch','/sessions/old'],['delete','/sessions/old'],['post','/sessions/old/turns'],['get','/sessions/old/turns/old'],
 ] as const)('%s %s rejects before authentication or model invocation',async(method,path)=>{
  const response=await request(app)[method]('/api/image-chat'+path).send({content:'old request'});expect(response.status).toBe(404);expect(response.body.error).toContain('连续改图功能已移除');expect(generate).not.toHaveBeenCalled();
 });
});
