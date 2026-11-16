import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DiagnosticsStore, sanitizeDiagnostic, diagnosticRoute, diagnosticBrowser, clientIpFamily } from '../src/services/connectionDiagnostics';

const UA = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0.1234.1 Safari/537.36';
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'draw-diag-')); vi.stubEnv('DIAGNOSTICS_DIR', dir); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });
describe('metadata-only diagnostics', () => {
  it('does not persist prompts, tokens, query strings, usernames, raw user agents or exception text', () => {
    const event = sanitizeDiagnostic({ category: 'network_error', route: '/api/agent/sessions/private-user-id/messages?token=secret', page: '/workspace?prompt=secret', message: 'password=secret', body: { prompt: 'secret' }, authorization: 'Bearer secret', session: 'secret', requestId: 'secret', build: 'token=secret', online: false }, UA, 'IPv6');
    expect(event?.route).toBe('/api/agent/sessions/:id/messages');
    expect(event?.page).toBe('/other'); expect(event?.browser).toBe('Chrome 140');
    expect(JSON.stringify(event)).not.toMatch(/secret|private-user-id|Mozilla|authorization|prompt|password/);
  });
  it('keeps correlation UUIDs and enumerated self-test checks but removes arbitrary nested data', () => {
    const id = '12345678-1234-4234-8234-123456789abc';
    const event = sanitizeDiagnostic({ category: 'self_test', session: id, requestId: id, checks: [{ key: 'stream', state: 'fail', code: 'interrupted', durationMs: 123, value: 2, body: 'secret' }, { key: 'credentials', state: 'fail', code: 'secret' }] }, UA, 'IPv4');
    expect(event?.session).toBe(id); expect(event?.requestId).toBe(id); expect(event?.checks).toEqual([{ key: 'stream', state: 'fail', code: 'interrupted', durationMs: 123, value: 2 }]);
    expect(event?.source).toBe('selftest');
  });
  it('rejects unsupported categories and caps hostile numeric fields', () => {
    expect(sanitizeDiagnostic({ category: '<script>' }, UA, 'IPv4')).toBeNull();
    const event = sanitizeDiagnostic({ category: 'timeout', status: 99999, durationMs: Infinity, checks: [{ key: 'upload', state: 'pass', value: -4 }] }, UA, 'invalid');
    expect(event?.status).toBe(599); expect(event?.durationMs).toBe(0); expect(event?.ipFamily).toBe('unknown');
  });
  it('classifies browser family and only reports coarse platform', () => {
    expect(diagnosticBrowser(UA + ' Edg/140.0.0.0')).toEqual({ browser: 'Edge 140', platform: 'Windows' });
    expect(clientIpFamily('::ffff:127.0.0.1')).toBe('IPv4'); expect(clientIpFamily('2604:2dc0:222::18e')).toBe('IPv6');
    expect(diagnosticRoute('https://evil.example/?token=secret')).toBe('');
    expect(diagnosticRoute('/assets/secret.js')).toBe('/assets/:file');
  });
  it('survives restart, links by browser session and separates server evidence from client events', async () => {
    const store = new DiagnosticsStore(dir); const session = '12345678-1234-4234-8234-123456789abc';
    const event = sanitizeDiagnostic({ category: 'network_error', session, route: '/api/generate' }, UA, 'IPv6')!;
    store.record(event); store.record({ ...event, id: '23456789-1234-4234-8234-123456789abc', source: 'server', category: 'server_error', status: 500 });
    store.count(500, 123); store.count(200, 30); await store.snapshot(24);
    const restarted = new DiagnosticsStore(dir); const result = await restarted.snapshot(24, session);
    expect(result.recent).toHaveLength(2); expect(result.clientEvents).toBe(1); expect(result.serverEvents).toBe(1); expect(result.affectedBrowserSessions).toBe(1);
    expect(result.requests.total).toBe(2); expect(result.requests.serverFailed).toBe(1); expect(result.browsers).toEqual([{ name: 'Chrome 140', count: 1 }]);
  });
  it('bounds disk growth and removes expired own files without touching unrelated data', async () => {
    const store = new DiagnosticsStore(dir, 600);
    await writeFile(path.join(dir, '2020-01-01.jsonl'), '{}\n'); await writeFile(path.join(dir, 'keep-me.txt'), 'preserve');
    for (let i = 0; i < 8; i++) store.record(sanitizeDiagnostic({ category: 'timeout' }, UA, 'IPv4')!);
    await store.flush(); const result = await store.snapshot(24);
    expect(result.telemetry.dropped).toBeGreaterThan(0); expect(await readdir(dir)).not.toContain('2020-01-01.jsonl');
    expect(await readFile(path.join(dir, 'keep-me.txt'), 'utf8')).toBe('preserve');
    const day = new Date().toISOString().slice(0, 10); expect((await readFile(path.join(dir, day + '.jsonl'))).length).toBeLessThanOrEqual(600);
  });
});
