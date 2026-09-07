import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const outgoing = vi.hoisted(() => vi.fn());
vi.mock('../src/services/aiProviders/proxyFetch', async original => ({ ...await original<object>(), outboundFetch: outgoing }));
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
import { PrismaClient } from '@prisma/client';
import { constants, copyFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
let db: PrismaClient;
vi.mock('../src/utils/prisma', () => ({ get prisma() { return db; } }));
import { createSub2ApiCatalogService } from '../src/sub2api/service';
import { createSub2ApiCatalogRouter } from '../src/routes/sub2api';
import { errorHandler } from '../src/middleware/errorHandler';
import { getJwtSecret } from '../src/config/environment';
import { decryptApiKey, encryptApiKey } from '../src/utils/apiKeyCrypto';
import type { Sub2ApiCatalogItem } from '../src/services/sub2apiModelSync';
const base = 'https://fixture.invalid/install', adminKey = 'fixture-admin-catalog-only', callKey = 'fixture-selected-invocation-secret';
const route = '/api/config/admin/sub2api/invocation';
let app: express.Express, admin: { userId: string; tokenVersion: number }, member: typeof admin;
let service: ReturnType<typeof createSub2ApiCatalogService>, providers: string[], catalogRevision: string;
const entries: Sub2ApiCatalogItem[] = [[20, 'image-a'], [20, 'image-b'], [21, 'image-a'], [20, 'image-later']].map(([id, model]) => ({ id: createHash('sha256').update(String(id) + ':' + model).digest('hex').slice(0, 24), groupId: Number(id), groupName: 'Fixture group ' + id, model: String(model), suggestedGroup: 'image', source: 'admin-group-candidates', availability: 'unverified' }));
const credential = (patch: Record<string, unknown> = {}) => ({ id: 80, user_id: 7, group_id: 20, key: callKey, name: 'not returned to the browser', status: 'active', expires_at: null, quota: 0, quota_used: 0, ip_whitelist: [], ip_blacklist: [], updated_at: '2026-09-07T00:00:00Z', user: { id: 7, role: 'admin', status: 'active', email: 'not-returned@fixture.invalid' }, ...patch });
const response = (items = [credential()], page = 1, total = items.length) => new Response(JSON.stringify({ code: 0, data: { items, page, page_size: 50, total, pages: Math.ceil(total / 50) } }));
const token = (actor = admin) => jwt.sign({ userId: actor.userId, tokenVersion: actor.tokenVersion, tokenType: 'user' }, getJwtSecret());
const get = () => request(app).get(route).set('Authorization', 'Bearer ' + token());
const post = (suffix: string, body: object, actor = admin) => request(app).post(route + suffix).set('Authorization', 'Bearer ' + token(actor)).send(body);
async function candidates() { const state = await get(); expect(state.status).toBe(200); const res = await post('/candidates', { revision: state.body.revision, groupId: 20 }); expect(res.status).toBe(200); return res.body; }
const bindBody = (view: any, replaceExisting = false) => ({ revision: view.revision, groupId: 20, keyId: view.candidates[0].keyId, userId: view.candidates[0].userId, candidateRevision: view.candidates[0].candidateRevision, confirmed: true, replaceExisting });
beforeEach(async () => {
  const file = path.join(fixture.fixture, randomUUID() + '.db'); copyFileSync(path.join(fixture.fixture, 'fixture.db'), file, constants.COPYFILE_EXCL);
  db = new PrismaClient({ datasources: { db: { url: 'file:' + file.replace(/\\/g, '/') } } });
  const a = await db.user.create({ data: { username: 'binding-admin', password: 'not-a-login', roles: { create: { role: 'admin' } } } });
  const u = await db.user.create({ data: { username: 'binding-member', password: 'not-a-login' } });
  admin = { userId: a.id, tokenVersion: 0 }; member = { userId: u.id, tokenVersion: 0 };
  service = createSub2ApiCatalogService(db, async () => ({ models: entries.map(e => e.model), catalog: entries, activeGroupCount: 2, failedGroupCount: 0, warnings: [] }));
  const empty = await service.get(admin); const saved = await service.sync(admin, { baseUrl: base, apiKey: adminKey, revision: empty.revision }); catalogRevision = saved.revision;
  providers = []; for (const entry of entries.slice(0, 3)) { const imported = await service.importModel(admin, { bindingId: entry.id, revision: catalogRevision, group: 'image', apiProtocol: 'openai-images', textToImage: true, imageToImage: true }); providers.push(imported.provider); }
  outgoing.mockReset(); outgoing.mockImplementation(() => Promise.resolve(response()));
  app = express(); app.use(express.json()); app.use('/api/config/admin/sub2api', createSub2ApiCatalogRouter(service)); app.use(errorHandler);
});
afterEach(async () => { await db.$disconnect(); });
describe('Sub2API explicit shared invocation binding (isolated HTTP and upstream)', () => {
  it('lists only locally imported groups and non-secret readiness, not upstream credentials', async () => {
    const res = await get(); expect(res.status).toBe(200); expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.groups.map((g: any) => g.groupId)).toEqual([20, 21]); expect(res.body.groups[0].providers).toHaveLength(2);
    expect(res.body.groups[0].binding).toBeNull(); expect(outgoing).not.toHaveBeenCalled(); expect(JSON.stringify(res.body)).not.toContain(adminKey);
  });
  it('reads only the selected group through GET and returns projected metadata without keys, names or email', async () => {
    const view = await candidates(); expect(view.candidates[0]).toMatchObject({ keyId: 80, userId: 7, role: 'admin', available: true });
    const serialized = JSON.stringify(view); for (const secret of [adminKey, callKey, 'not-returned@fixture.invalid', 'not returned to the browser']) expect(serialized).not.toContain(secret);
    expect(outgoing).toHaveBeenCalledTimes(1); expect(String(outgoing.mock.calls[0][0])).toBe(base + '/api/v1/admin/groups/20/api-keys?page=1&page_size=50');
    expect(outgoing.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { 'x-api-key': adminKey } });
  });
  it('binds once and atomically enables this group only using encrypted invocation keys, never the admin key', async () => {
    const view = await candidates(); const res = await post('/bind', bindBody(view)); expect(res.status).toBe(200); expect(res.body.updatedProviders.sort()).toEqual(providers.slice(0, 2).sort());
    for (const provider of providers.slice(0, 2)) { const config = await db.apiConfig.findUniqueOrThrow({ where: { provider } }); expect(config.isActive).toBe(true); expect(config.apiKey).not.toContain(callKey); expect(decryptApiKey(config.apiKey, provider)).toBe(callKey); }
    expect((await db.apiConfig.findUniqueOrThrow({ where: { provider: providers[2] } })).apiKey).toBe('');
    expect(res.body.view.groups[0].binding).toMatchObject({ userId: 7, keyId: 80 });
    const stored = await db.siteConfig.findUniqueOrThrow({ where: { key: 'sub2api_invocation_bindings' } }); expect(stored.value).toMatch(/^enc:site:v1:/); expect(stored.value).not.toContain(callKey); expect(JSON.stringify(res.body)).not.toContain(callKey);
    const later = await service.importModel(admin, { bindingId: entries[3].id, revision: catalogRevision, group: 'image', apiProtocol: 'openai-images', imageToImage: true });
    expect(later).toMatchObject({ isActive: true, requiresApiKey: false }); const config = await db.apiConfig.findUniqueOrThrow({ where: { provider: later.provider } }); expect(decryptApiKey(config.apiKey, later.provider)).toBe(callKey);
  });
  it('requires explicit confirmation and refuses unsupported groups before any upstream request', async () => {
    const state = await get(); outgoing.mockClear(); expect((await post('/candidates', { revision: state.body.revision, groupId: 99 })).status).toBe(404); expect(outgoing).not.toHaveBeenCalled();
    expect((await post('/bind', { revision: state.body.revision, groupId: 20, keyId: 80, userId: 7, candidateRevision: 'a'.repeat(64), confirmed: false, replaceExisting: false })).status).toBe(400); expect(outgoing).not.toHaveBeenCalled();
  });
  it('refuses an ordinary account before sending the administrator key', async () => { const state = await get(); expect((await post('/candidates', { revision: state.body.revision, groupId: 20 }, member)).status).toBe(403); expect(outgoing).not.toHaveBeenCalled(); });
  it('keeps unrelated manually configured keys unless replacement was explicitly authorized', async () => {
    await db.apiConfig.update({ where: { provider: providers[0] }, data: { apiKey: encryptApiKey('fixture-independent-key', providers[0]), displayName: 'Keep edited label' } });
    const view = await candidates(); expect((await post('/bind', bindBody(view))).status).toBe(409); expect((await db.apiConfig.findUniqueOrThrow({ where: { provider: providers[1] } })).apiKey).toBe('');
    const res = await post('/bind', bindBody(view, true)); expect(res.status).toBe(200); expect((await db.apiConfig.findUniqueOrThrow({ where: { provider: providers[0] } })).displayName).toBe('Keep edited label');
  });
  it('rejects changed destinations and stale local revisions without copying credentials', async () => {
    const view = await candidates(); await db.apiConfig.update({ where: { provider: providers[0] }, data: { baseUrl: 'https://other.invalid/v1' } }); outgoing.mockClear();
    expect((await post('/bind', bindBody(view))).status).toBe(409); expect(outgoing).not.toHaveBeenCalled();
    const latest = await candidates(); expect((await post('/bind', bindBody(latest))).status).toBe(409); expect(await db.siteConfig.findUnique({ where: { key: 'sub2api_invocation_bindings' } })).toBeNull();
  });
  it('rereads the exact account/key and rejects upstream credential rotation since selection', async () => {
    const view = await candidates(); outgoing.mockImplementation(() => Promise.resolve(response([credential({ key: 'fixture-rotated-secret' })])));
    expect((await post('/bind', bindBody(view))).status).toBe(409); expect(await db.siteConfig.findUnique({ where: { key: 'sub2api_invocation_bindings' } })).toBeNull();
  });
  it.each([{ status: 'disabled' }, { expires_at: '2020-01-01T00:00:00Z' }, { quota: 5, quota_used: 5 }, { key: 'sk-****masked' }, { user: { id: 7, status: 'disabled', role: 'admin' } }])('does not allow unavailable credentials %j', async patch => {
    outgoing.mockImplementation(() => Promise.resolve(response([credential(patch)]))); const view = await candidates(); expect(view.candidates[0].available).toBe(false); expect((await post('/bind', bindBody(view))).status).toBe(409);
  });
  it('refuses a mismatched group or account in an upstream response and never reflects a secret error body', async () => {
    const state = await get(); outgoing.mockImplementation(() => Promise.resolve(response([credential({ group_id: 21 })]))); expect((await post('/candidates', { revision: state.body.revision, groupId: 20 })).status).toBe(502);
    outgoing.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ message: adminKey + callKey }), { status: 403 })));
    const res = await post('/candidates', { revision: state.body.revision, groupId: 20 }); expect(res.status).toBe(502); expect(JSON.stringify(res.body)).not.toMatch(new RegExp(adminKey + '|' + callKey));
  });
});


describe('invocation binding revocation and response boundary checks', () => {
  it('does not expose an upstream key disguised as a status value', async () => {
    const state = await get(); outgoing.mockImplementation(() => Promise.resolve(response([credential({ status: callKey })])));
    const res = await post('/candidates', { revision: state.body.revision, groupId: 20 });
    expect(res.status).toBe(502); expect(JSON.stringify(res.body)).not.toContain(callKey);
  });
  it('rechecks the current administrator after a remote response before saving a binding', async () => {
    const view = await candidates(); await db.user.create({ data: { username: 'second-root', password: 'not-a-login', roles: { create: { role: 'admin' } } } });
    outgoing.mockImplementation(async () => { await db.user.update({ where: { id: admin.userId }, data: { isActive: false, tokenVersion: { increment: 1 } } }); return response(); });
    const res = await post('/bind', bindBody(view)); expect(res.status).toBe(401); expect(await db.siteConfig.findUnique({ where: { key: 'sub2api_invocation_bindings' } })).toBeNull();
    for (const provider of providers) expect((await db.apiConfig.findUniqueOrThrow({ where: { provider } })).apiKey).toBe('');
  });
  it('rejects a provider edit that races the credential fetch without partial local updates', async () => {
    const view = await candidates(); outgoing.mockImplementation(async () => { await db.apiConfig.update({ where: { provider: providers[1] }, data: { displayName: 'Concurrent edit preserved' } }); return response(); });
    const res = await post('/bind', bindBody(view)); expect(res.status).toBe(409); expect(await db.siteConfig.findUnique({ where: { key: 'sub2api_invocation_bindings' } })).toBeNull();
    expect((await db.apiConfig.findUniqueOrThrow({ where: { provider: providers[1] } })).displayName).toBe('Concurrent edit preserved');
  });
  it('does not use an existing group binding after the management target changes', async () => {
    const view = await candidates(); expect((await post('/bind', bindBody(view))).status).toBe(200);
    const cfg = await service.get(admin); const changed = await service.sync(admin, { baseUrl: 'https://different-fixture.invalid', apiKey: 'fixture-other-administrator', revision: cfg.revision });
    const imported = await service.importModel(admin, { bindingId: entries[3].id, revision: changed.revision, group: 'image', apiProtocol: 'openai-images', imageToImage: true });
    expect(imported).toMatchObject({ isActive: false, requiresApiKey: true }); expect((await db.apiConfig.findUniqueOrThrow({ where: { provider: imported.provider } })).apiKey).toBe('');
  });
  it('does not follow a redirected key-list response or accept duplicate credential IDs', async () => {
    const state = await get(); outgoing.mockImplementation(() => Promise.resolve(new Response('', { status: 302, headers: { location: 'https://other.invalid' } })));
    expect((await post('/candidates', { revision: state.body.revision, groupId: 20 })).status).toBe(502);
    outgoing.mockImplementation(() => Promise.resolve(response([credential(), credential()])));
    expect((await post('/candidates', { revision: state.body.revision, groupId: 20 })).status).toBe(502);
  });
});


describe('review regressions for safe dates and durable group ownership', () => {
  it('never returns parseable date comments containing credentials or PII', async () => {
    const state = await get();
    for (const suffix of [callKey, 'private-person@fixture.invalid']) {
      outgoing.mockImplementation(() => Promise.resolve(response([credential({ expires_at: '2099-01-01 (' + suffix + ')' })])));
      const res = await post('/candidates', { revision: state.body.revision, groupId: 20 });
      expect(res.status).toBe(502); expect(JSON.stringify(res.body)).not.toContain(suffix);
    }
  });
  it('keeps all previously imported group members on rebind after catalog removal', async () => {
    const first = await candidates(); expect((await post('/bind', bindBody(first))).status).toBe(200);
    const reduced = createSub2ApiCatalogService(db, async () => ({ models: ['image-a'], catalog: entries.filter(e => e.model !== 'image-b'), activeGroupCount: 2, failedGroupCount: 0, warnings: [] }));
    const cfg = await reduced.get(admin); await reduced.sync(admin, { revision: cfg.revision, baseUrl: base, apiKey: '' });
    outgoing.mockImplementation(() => Promise.resolve(response([credential({ key: 'fixture-second-account-key', id: 81, user_id: 8, user: { id: 8, role: 'admin', status: 'active' } })])));
    const next = await candidates(); const rebound = await post('/bind', bindBody(next)); expect(rebound.status).toBe(200);
    expect(rebound.body.updatedProviders.sort()).toEqual(providers.slice(0, 2).sort());
    for (const provider of providers.slice(0, 2)) expect(decryptApiKey((await db.apiConfig.findUniqueOrThrow({ where: { provider } })).apiKey, provider)).toBe('fixture-second-account-key');
  });
  it('retains imported origin membership even before the first binding when discovery changes', async () => {
    const reduced = createSub2ApiCatalogService(db, async () => ({ models: ['image-a'], catalog: entries.filter(e => e.model !== 'image-b'), activeGroupCount: 2, failedGroupCount: 0, warnings: [] }));
    const cfg = await reduced.get(admin); await reduced.sync(admin, { revision: cfg.revision, baseUrl: base, apiKey: '' });
    const view = await candidates(); const bound = await post('/bind', bindBody(view)); expect(bound.status).toBe(200); expect(bound.body.updatedProviders.sort()).toEqual(providers.slice(0, 2).sort());
  });
  it('does not turn ordinary usage timestamps or still-available quota consumption into a rotation conflict', async () => {
    outgoing.mockImplementation(() => Promise.resolve(response([credential({ quota: 100, quota_used: 1 })]))); const view = await candidates();
    outgoing.mockImplementation(() => Promise.resolve(response([credential({ quota: 100, quota_used: 2, updated_at: '2026-09-07T00:01:00Z' })])));
    expect((await post('/bind', bindBody(view))).status).toBe(200);
  });
  it('does require reconfirmation if the selected key network policy changes', async () => {
    outgoing.mockImplementation(() => Promise.resolve(response([credential({ ip_whitelist: ['192.0.2.1'] })]))); const view = await candidates();
    outgoing.mockImplementation(() => Promise.resolve(response([credential({ ip_whitelist: ['192.0.2.2'] })])));
    expect((await post('/bind', bindBody(view))).status).toBe(409);
  });
});


describe('legacy import upgrade preservation', () => {
  it.each([false, true])('preserves pre-registry imports before replacing their catalog (previously bound=%s)', async alreadyBound => {
    if (alreadyBound) { const initial = await candidates(); expect((await post('/bind', bindBody(initial))).status).toBe(200); }
    // This deletion affects only the brand-new isolated fixture and simulates the previous release.
    await db.siteConfig.deleteMany({ where: { key: 'sub2api_import_registry' } });
    const reduced = createSub2ApiCatalogService(db, async () => ({ models: ['image-a'], catalog: entries.filter(e => e.model !== 'image-b'), activeGroupCount: 2, failedGroupCount: 0, warnings: [] }));
    const cfg = await reduced.get(admin); await reduced.sync(admin, { revision: cfg.revision, baseUrl: base, apiKey: '' });
    outgoing.mockImplementation(() => Promise.resolve(response([credential({ id: 81, key: 'fixture-legacy-rebind-key', user_id: 8, user: { id: 8, role: 'admin', status: 'active' } })])));
    const next = await candidates(); const res = await post('/bind', bindBody(next)); expect(res.status).toBe(200);
    expect(res.body.updatedProviders.sort()).toEqual(providers.slice(0, 2).sort());
    for (const provider of providers.slice(0, 2)) expect(decryptApiKey((await db.apiConfig.findUniqueOrThrow({ where: { provider } })).apiKey, provider)).toBe('fixture-legacy-rebind-key');
  });
});
