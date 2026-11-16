import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
vi.mock('../src/middleware/auth', () => ({
  userAuthMiddleware: (req: express.Request, res: express.Response, next: express.NextFunction) => req.get('authorization') === 'Bearer test-user' ? next() : res.sendStatus(401),
  authMiddleware: (req: express.Request, res: express.Response, next: express.NextFunction) => req.get('authorization') === 'Bearer test-admin' ? next() : res.sendStatus(401),
}));
vi.mock('../src/services/runtimeStatus', () => ({ getHealthStatus: vi.fn(async () => ({ database: 'ok', redis: 'ok', worker: 'ok', degraded: false })) }));
let directory: string;
beforeEach(async () => { vi.resetModules(); directory = await mkdtemp(path.join(os.tmpdir(), 'draw-diag-router-')); vi.stubEnv('DIAGNOSTICS_DIR', directory); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); });
async function app() { const { diagnosticsRouter, adminDiagnosticsRouter } = await import('../src/routes/diagnostics'); const a = express(); a.use('/api/diagnostics', diagnosticsRouter); a.use('/api/admin/connection-diagnostics', adminDiagnosticsRouter); return a; }
describe('diagnostic routes', () => {
  it('makes minimal no-cache ping public but keeps reports admin-only', async () => {
    const a = await app(); const ping = await request(a).get('/api/diagnostics/ping'); expect(ping.status).toBe(200); expect(ping.headers['cache-control']).toContain('no-store'); expect(ping.body).not.toHaveProperty('database');
    expect((await request(a).get('/api/admin/connection-diagnostics')).status).toBe(401);
    expect((await request(a).get('/api/admin/connection-diagnostics').set('Authorization', 'Bearer test-user')).status).toBe(401);
    expect((await request(a).get('/api/admin/connection-diagnostics').set('Authorization', 'Bearer test-admin')).status).toBe(200);
  });
  it('validates session without clearing credentials and rejects cross-site uploads', async () => {
    const a = await app(); expect((await request(a).get('/api/diagnostics/session')).status).toBe(401);
    expect((await request(a).get('/api/diagnostics/session').set('Authorization', 'Bearer test-user')).status).toBe(200);
    expect((await request(a).post('/api/diagnostics/upload').set('Origin', 'https://evil.example').set('Content-Type', 'application/octet-stream').send(Buffer.alloc(32))).status).toBe(403);
    const upload = await request(a).post('/api/diagnostics/upload').set('Content-Type', 'application/octet-stream').send(Buffer.alloc(32768)); expect(upload.status).toBe(200); expect(upload.body.receivedBytes).toBe(32768);
    expect((await request(a).post('/api/diagnostics/upload').set('Content-Type', 'application/octet-stream').send(Buffer.alloc(65537))).status).toBe(413);
  });
  it('accepts bounded anonymous reports and never reflects sensitive data in admin statistics', async () => {
    const a = await app(); const submitted = await request(a).post('/api/diagnostics/events').send({ events: [{ category: 'self_test', page: '/login', checks: [{ key: 'session', state: 'fail', code: 'expired', token: 'secret-token' }], prompt: 'private text' }] });
    expect(submitted.status).toBe(202); expect(submitted.body.ids[0]).toMatch(/^[a-f0-9-]{36}$/);
    const stats = await request(a).get('/api/admin/connection-diagnostics').set('Authorization', 'Bearer test-admin'); expect(stats.body.selfTests).toBe(1); expect(JSON.stringify(stats.body)).not.toMatch(/private text|secret-token/);
    expect((await request(a).post('/api/diagnostics/events').send({ events: Array(11).fill({ category: 'timeout' }) })).status).toBe(400);
    expect((await request(a).post('/api/diagnostics/events').send({ events: [{ category: 'unsupported' }] })).status).toBe(400);
  });
  it('sends synthetic SSE incrementally and completes without model calls', async () => {
    const a = await app(); const server = a.listen(0, '127.0.0.1'); await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address() as { port: number }; const response = await fetch(`http://127.0.0.1:${address.port}/api/diagnostics/stream`); expect(response.headers.get('x-accel-buffering')).toBe('no');
      const reader = response.body!.getReader(); const chunks: { time: number; value: string }[] = []; const decoder = new TextDecoder();
      for (;;) { const r = await reader.read(); if (r.done) break; chunks.push({ time: Date.now(), value: decoder.decode(r.value) }); }
      expect(chunks.length).toBeGreaterThanOrEqual(3); expect(chunks.at(-1)!.time - chunks[0].time).toBeGreaterThan(1000); expect(chunks.map(c => c.value).join('')).toContain('"sequence":3');
    } finally { await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); }
  });
});
