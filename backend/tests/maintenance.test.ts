import type { Request, Response } from 'express';
import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const fsMock = vi.hoisted(() => ({ exists: false }));
vi.mock('fs', () => ({ default: { mkdirSync: vi.fn() }, existsSync: () => fsMock.exists }));

async function fresh() {
  vi.resetModules();
  return import('../src/services/maintenance');
}
type MockResponse = EventEmitter & Response & {
  setHeader: ReturnType<typeof vi.fn>;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
  flushHeaders: ReturnType<typeof vi.fn>;
  write: ReturnType<typeof vi.fn>;
  destroyed: boolean;
  headersSent: boolean;
};
function response(): MockResponse {
  const res = new EventEmitter() as MockResponse;
  res.setHeader = vi.fn();
  res.status = vi.fn(() => res);
  res.json = vi.fn();
  res.end = vi.fn(() => res);
  return res;
}
function reqOf(method: string, path: string): Request {
  return { method, path } as Request;
}
describe('maintenance admission and conservative drain', () => {
  it('drains a disconnected session subscription only after its in-flight work finishes', async () => {
    vi.useFakeTimers(); const m = await fresh(); const res = response();
    const { createAgentSse } = await import('../src/services/agent/sse');
    res.flushHeaders = vi.fn(); res.write = vi.fn();
    m.maintenanceGate(reqOf('GET', '/api/agent/sessions/00000000-0000-4000-8000-000000000001/events'), res, () => createAgentSse(res));
    let finish!: () => void;
    const work = m.trackMaintenanceWork(() => new Promise<void>(resolve => { finish = resolve; }));
    res.destroyed = true; res.emit('close'); m.beginMaintenance();
    await vi.advanceTimersByTimeAsync(6000);
    expect(m.maintenanceStatus()).toMatchObject({ uncertain: false, drained: false, jobs: 1 });
    finish(); await work; await vi.advanceTimersByTimeAsync(6000);
    expect(m.maintenanceStatus().drained).toBe(true);
  });
  beforeEach(() => { fsMock.exists = false; vi.useRealTimers(); });
  it('blocks submissions and side-effecting video reads, keeps pure status queries', async () => {
    const m = await fresh();
    m.beginMaintenance();
    for (const [method, path] of [['POST', '/api/generate'], ['GET', '/api/videos'], ['POST', '/api/open-webui/tools/generate']]) {
      const res = response(); const next = vi.fn();
      m.maintenanceGate(reqOf(method, path), res, next);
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
    m.maintenanceGate(reqOf('POST', '/api/generate'), res, vi.fn());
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
  it('allows existing video completion but counts its authenticated handler until work ends', async () => {
    vi.useFakeTimers(); const m = await fresh(); m.beginMaintenance();
    const res = response(); const next = vi.fn();
    m.maintenanceGate(reqOf('GET', '/api/videos/11111111-2222-4333-8444-555555555555'), res, next);
    expect(next).toHaveBeenCalled(); expect(m.maintenanceStatus().requests).toBe(1);
    await vi.advanceTimersByTimeAsync(6000); expect(m.maintenanceStatus().drained).toBe(false);
    res.end(); await vi.advanceTimersByTimeAsync(5000); expect(m.maintenanceStatus().drained).toBe(true);
    const blocked = response(); m.maintenanceGate(reqOf('POST', '/api/videos'), blocked, vi.fn());
    expect(blocked.status).toHaveBeenCalledWith(503);
  });
  it('never reports drain after an unconfirmed disconnected handler', async () => {
    vi.useFakeTimers();
    const m = await fresh(); const res = response();
    m.maintenanceGate(reqOf('POST', '/api/prompt/generate'), res, vi.fn());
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
  it('recovers uncertainty when the disconnected handler later ends its response', async () => {
    vi.useFakeTimers();
    const m = await fresh(); const res = response();
    m.maintenanceGate(reqOf('POST', '/api/prompt/generate'), res, vi.fn());
    res.emit('close'); m.beginMaintenance();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(m.maintenanceStatus().drained).toBe(false);
    res.end();
    await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus()).toMatchObject({ uncertain: false, drained: true });
  });
  it('does not clear other disconnected handlers when just one has completed', async () => {
    vi.useFakeTimers();
    const m = await fresh(); const a = response(); const b = response();
    for (const res of [a, b]) {
      m.maintenanceGate(reqOf('POST', '/api/prompt/generate'), res, vi.fn());
      res.emit('close');
    }
    m.beginMaintenance(); a.end();
    await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus()).toMatchObject({ uncertain: true, drained: false });
    b.end();
    await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus().drained).toBe(true);
  });
  it('enforces the full quiet period when an external maintenance lock file first appears', async () => {
    vi.useFakeTimers();
    const m = await fresh();
    await vi.advanceTimersByTimeAsync(10_000);
    fsMock.exists = true;
    expect(m.maintenanceStatus()).toMatchObject({ enabled: true, drained: false });
    await vi.advanceTimersByTimeAsync(4999);
    expect(m.maintenanceStatus().drained).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(m.maintenanceStatus().drained).toBe(true);
  });
  it('clears disconnected uncertainty when errorHandler handles a post-headersSent error', async () => {
    vi.useFakeTimers();
    const m = await fresh();
    const { errorHandler } = await import('../src/middleware/errorHandler');
    const res = response();
    res.headersSent = true;
    m.maintenanceGate(reqOf('POST', '/api/prompt/generate'), res, vi.fn());
    res.emit('close');
    expect(m.maintenanceStatus().uncertain).toBe(true);
    const next = vi.fn();
    errorHandler(new Error('stream aborted'), {} as Request, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    m.beginMaintenance();
    await vi.advanceTimersByTimeAsync(5000);
    expect(m.maintenanceStatus()).toMatchObject({ uncertain: false, drained: true });
  });
});
