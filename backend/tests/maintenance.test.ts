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
});
