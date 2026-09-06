import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('fs', () => ({ existsSync: () => false }));

async function fresh() {
  vi.resetModules();
  return import('../src/services/maintenance');
}
function response() {
  const res: any = new EventEmitter();
  res.setHeader = vi.fn();
  res.status = vi.fn(() => res);
  res.json = vi.fn();
  return res;
}
describe('maintenance admission and conservative drain', () => {
  beforeEach(() => { vi.useRealTimers(); });
  it('blocks submissions and side-effecting video reads, keeps pure status queries', async () => {
    const m = await fresh();
    m.beginMaintenance();
    for (const [method, path] of [['POST', '/api/generate'], ['GET', '/api/videos'], ['POST', '/api/agent/ecommerce']]) {
      const res = response(); const next = vi.fn();
      m.maintenanceGate({ method, path } as any, res, next);
      expect(res.status).toHaveBeenCalledWith(503);
      expect(next).not.toHaveBeenCalled();
    }
    expect(m.isMaintenanceRead('GET', '/api/generate/status/abc-123')).toBe(true);
    expect(m.isMaintenanceRead('GET', '/api/maintenance-status')).toBe(true);
  });
  it('waits for both request completion and detached work plus quiet period', async () => {
    vi.useFakeTimers();
    const m = await fresh();
    const res = response();
    m.maintenanceGate({ method: 'POST', path: '/api/generate' } as any, res, vi.fn());
    let finish!: () => void;
    const job = m.trackMaintenanceWork(() => new Promise<void>(resolve => { finish = resolve; }));
    m.beginMaintenance();
    res.emit('finish');
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.maintenanceStatus().drained).toBe(false);
    finish(); await job;
    await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus().drained).toBe(true);
  });
  it('never reports drain after an unconfirmed disconnected handler', async () => {
    vi.useFakeTimers();
    const m = await fresh(); const res = response();
    m.maintenanceGate({ method: 'POST', path: '/api/prompt/generate' } as any, res, vi.fn());
    res.emit('close'); m.beginMaintenance();
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.maintenanceStatus().uncertain).toBe(true);
    expect(m.maintenanceStatus().drained).toBe(false);
  });
  it('releases tracked work on rejection', async () => {
    const m = await fresh();
    await expect(m.trackMaintenanceWork(async () => { throw new Error('test'); })).rejects.toThrow('test');
    expect(m.maintenanceStatus().jobs).toBe(0);
  });

  it('reconciles a disconnected handler only after its tracked promise settles', async () => {
    vi.useFakeTimers(); const m=await fresh(); const res=response();
    m.maintenanceGate({method:'POST',path:'/api/work'} as any,res,vi.fn());
    let finish!:()=>void;
    const work=m.trackMaintenanceHandler(res,()=>new Promise<void>(resolve=>{finish=resolve;}));
    res.emit('close'); m.beginMaintenance();
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.maintenanceStatus()).toMatchObject({uncertain:true,drained:false,jobs:1});
    finish(); await work; await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus()).toMatchObject({uncertain:false,drained:true,jobs:0});
  });
  it('does not let one finished handler clear another disconnected request', async () => {
    vi.useFakeTimers(); const m=await fresh(); const one=response(),two=response();
    for(const res of [one,two])m.maintenanceGate({method:'POST',path:'/api/work'} as any,res,vi.fn());
    let finish!:()=>void; const work=m.trackMaintenanceHandler(one,()=>new Promise<void>(resolve=>{finish=resolve;}));
    one.emit('close');two.emit('close');m.beginMaintenance();finish();await work;await vi.advanceTimersByTimeAsync(6000);
    expect(m.maintenanceStatus()).toMatchObject({uncertain:true,drained:false});
  });
  it('keeps an auxiliary authentication completion uncertain until final request work is known', async () => {
    vi.useFakeTimers();const m=await fresh();const res=response();
    m.maintenanceGate({method:'POST',path:'/api/work'} as any,res,vi.fn());
    await m.trackMaintenanceHandler(res,async()=>undefined,false);res.emit('close');m.beginMaintenance();
    await vi.advanceTimersByTimeAsync(6000);expect(m.maintenanceStatus().uncertain).toBe(true);
    m.confirmMaintenanceResponseComplete(res);await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus()).toMatchObject({uncertain:false,drained:true});
  });
  it('does not count allowed status polling as new work during drain', async () => {
    vi.useFakeTimers();const m=await fresh();const res=response();m.beginMaintenance();
    for(let n=0;n<6;n++){
      m.maintenanceGate({method:'GET',path:'/api/runtime-status'} as any,res,vi.fn());
      await m.trackMaintenanceHandler(res,async()=>undefined);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(m.maintenanceStatus()).toMatchObject({drained:true,jobs:0});
  });
});
