import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import { request } from 'node:http';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
vi.mock('fs',()=>({existsSync:()=>false}));

describe('maintenance with a real disconnected HTTP handler',()=>{
 it('waits for actual asynchronous work and then reconciles the closed response',async()=>{
  const maintenance=await import('../src/services/maintenance');
  const {asyncHandler}=await import('../src/utils/asyncHandler');
  let now=1000;const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
  let enter!:()=>void, finish!:()=>void, closed!:()=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;});
  const work=new Promise<void>(resolve=>{finish=resolve;});
  const responseClosed=new Promise<void>(resolve=>{closed=resolve;});
  const app=express();app.use(maintenance.maintenanceGate);
  app.post('/api/fixture-work',asyncHandler(async(_req,res)=>{
    res.once('close',closed);enter();await work;res.json({complete:true});
  }));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();if(!address||typeof address==='string')throw new Error('Expected local TCP fixture');
  const client=request({hostname:'127.0.0.1',port:address.port,path:'/api/fixture-work',method:'POST',agent:false});client.on('error',()=>{});
  try {
    client.end();await entered;client.destroy();await responseClosed;
    maintenance.beginMaintenance();now+=6000;
    expect(maintenance.maintenanceStatus()).toMatchObject({requests:0,jobs:1,uncertain:true,drained:false});
    finish();await setImmediate();now+=5000;
    expect(maintenance.maintenanceStatus()).toMatchObject({requests:0,jobs:0,uncertain:false,drained:true});
  } finally {
    finish();client.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));clock.mockRestore();
  }
 });
});
