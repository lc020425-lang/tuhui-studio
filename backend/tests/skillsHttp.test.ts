import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(async () => { (await import('./databaseFixture')).allocateDatabaseFixture(); });
import express, { ErrorRequestHandler } from 'express';
import request from 'supertest';
import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { prisma } from '../src/utils/prisma';
import { accountSession } from '../src/identity/session';
import { createSkillsRouter } from '../src/routes/skills';

const app = express();
const errors: ErrorRequestHandler = (error, _req, res, _next) => { res.status(error.statusCode || error.status || 500).json({ error: error.message }); };
app.use('/api/skills', createSkillsRouter());
app.use(errors);
const doc = () => ({
  applicability: ['Product catalogue'], inputRequirements: ['Approved product photograph'],
  planningMethod: ['List camera angles'], productPreservation: ['Preserve product dimensions'],
  generationStrategy: ['Plain background'], refinementStrategy: ['Local selected region only'],
  checklist: ['Check branding'], outputStructure: ['Image and explanation'],
});
const body = (name = 'HTTP Skill') => ({ name, description: '', document: doc() });
async function user(role = 'operator') {
  const value = await prisma.user.create({ data: { username: 'skills-http-' + randomUUID(), password: 'not-a-login', roles: { create: { role } } }, include: { roles: true } });
  return { id: value.id, token: accountSession(value).token };
}
let owner: Awaited<ReturnType<typeof user>>, other: typeof owner, admin: typeof owner, reviewer: typeof owner;
const auth = (req: request.Test, account = owner) => req.auth(account.token, { type: 'bearer' });
const create = (account = owner, name = 'HTTP Skill') => auth(request(app).post('/api/skills'), account).send(body(name));
beforeAll(async () => { owner = await user(); other = await user(); admin = await user('admin'); reviewer = await user('reviewer'); });
afterAll(() => prisma.$disconnect());

// Independent package hashing fixture: recursively sorted JSON keys, not the production helper.
function seal(payload: Record<string, unknown>) {
  const stable = (value: unknown): string => Array.isArray(value) ? '[' + value.map(stable).join(',') + ']'
    : value !== null && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key])).join(',') + '}'
    : JSON.stringify(value);
  return { ...payload, digest: createHash('sha256').update(stable(payload), 'utf8').digest('hex') };
}

describe('authenticated Skills HTTP contract', () => {
  it('requires the real canonical bearer session and ignores client role claims', async () => {
    expect((await request(app).get('/api/skills')).status).toBe(401);
    expect((await request(app).post('/api/skills').send(body())).status).toBe(401);
    const legacy = jwt.sign({ adminId: admin.id, tokenVersion: 0 }, process.env.JWT_SECRET!);
    expect((await request(app).get('/api/skills').auth(legacy, { type: 'bearer' })).status).toBe(401);
    const forgedRole = jwt.sign({ userId: other.id, tokenVersion: 0, tokenType: 'user', roles: ['admin'], isAdmin: true }, process.env.JWT_SECRET!);
    const made = await create();
    expect(made.status).toBe(201);
    expect((await request(app).get('/api/skills/' + made.body.id).auth(forgedRole, { type: 'bearer' })).status).toBe(404);
  });

  it('filters ownership in the database before pagination, with stable hasMore and no cross-user counts', async () => {
    const pageOwner = await user();
    const foreign = await user();
    const oldest = await create(pageOwner, 'Owned first');
    const middle = await create(pageOwner, 'Owned second');
    for (let i = 0; i < 3; i++) await create(foreign, 'Foreign newer ' + i);
    const first = await auth(request(app).get('/api/skills?page=1&pageSize=1'), pageOwner);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ page: 1, pageSize: 1, hasMore: true });
    expect(first.body.items.map((row: { id: string }) => row.id)).toEqual([middle.body.id]);
    expect(Object.keys(first.body).sort()).toEqual(['hasMore', 'items', 'page', 'pageSize']);
    const second = await auth(request(app).get('/api/skills?page=2&pageSize=1'), pageOwner);
    expect(second.body).toMatchObject({ hasMore: false });
    expect(second.body.items.map((row: { id: string }) => row.id)).toEqual([oldest.body.id]);
    const empty = await auth(request(app).get('/api/skills?page=3&pageSize=1'), pageOwner);
    expect(empty.body).toEqual({ items: [], page: 3, pageSize: 1, hasMore: false });
    const adminList = await auth(request(app).get('/api/skills?pageSize=100'), admin);
    expect(adminList.body.items.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([oldest.body.id, middle.body.id]));
    expect(first.headers['cache-control']).toBe('private, no-store');
    expect(first.headers.vary).toContain('Authorization');
  });

  it('applies the same owner/admin rule to detail, version pages, selected version and both export selectors', async () => {
    const made = await create();
    const id = made.body.id, versionId = made.body.currentVersion.id;
    for (const suffix of ['', '/versions', `/versions/${versionId}`, '/export', `/export?versionId=${versionId}`]) {
      for (const account of [other, reviewer]) {
        const response = await auth(request(app).get('/api/skills/' + id + suffix), account);
        expect(response.status).toBe(404);
        expect(JSON.stringify(response.body)).not.toContain('HTTP Skill');
      }
      expect((await auth(request(app).get('/api/skills/' + id + suffix), admin)).status).toBe(200);
    }
    const edited = await auth(request(app).patch('/api/skills/' + id), admin).send({ revision: 1, ...body('Administrative edit') });
    expect(edited.status).toBe(200);
    expect(edited.body.currentVersion).toMatchObject({ number: 2, createdById: admin.id });
    const old = await auth(request(app).get(`/api/skills/${id}/export?versionId=${versionId}`), admin);
    expect(old.body.skill.name).toBe('HTTP Skill');
    const current = await auth(request(app).get(`/api/skills/${id}/export`), admin);
    expect(current.body.skill.name).toBe('Administrative edit');
    const imported = await auth(request(app).post('/api/skills/imports'), admin).send(old.body);
    expect(imported.status).toBe(201);
    expect(imported.body.ownerId).toBe(admin.id);
  });

  it('exposes archive, restore and CAS conflicts without hard delete or a competing transfer API', async () => {
    const made = await create(); const id = made.body.id;
    expect((await auth(request(app).post(`/api/skills/${id}/transfer`), admin).send({ revision: 1, ownerId: other.id })).status).toBe(404);
    expect((await auth(request(app).patch(`/api/skills/${id}`), admin).send({ revision: 1, ...body(), ownerId: other.id })).status).toBe(400);
    expect((await auth(request(app).delete(`/api/skills/${id}`), other).send({ revision: 1 })).status).toBe(404);
    expect((await auth(request(app).delete(`/api/skills/${id}`)).send({ revision: 1 })).status).toBe(200);
    expect((await auth(request(app).patch(`/api/skills/${id}`)).send({ revision: 2, ...body() })).status).toBe(409);
    const restored = await auth(request(app).post(`/api/skills/${id}/restore`)).send({ revision: 2 });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ ownerId: owner.id, createdById: owner.id, revision: 3 });
    expect((await auth(request(app).patch(`/api/skills/${id}`)).send({ revision: 1, ...body() })).status).toBe(409);
    expect(await prisma.skillVersion.count({ where: { skillId: id } })).toBe(1);
  });
  it('rejects disabled accounts and stale tokens on both read and mutation endpoints', async () => {
    const revoked = await user();
    const made = await create(revoked);
    await prisma.user.update({ where: { id: revoked.id }, data: { tokenVersion: { increment: 1 } } });
    expect((await auth(request(app).get('/api/skills'), revoked)).status).toBe(401);
    expect((await auth(request(app).patch('/api/skills/' + made.body.id), revoked).send({ revision: 1, ...body() })).status).toBe(401);
    const disabled = await user();
    await prisma.user.update({ where: { id: disabled.id }, data: { isActive: false } });
    expect((await create(disabled)).status).toBe(401);
  });
});

describe('bounded declarative input and JSON packages', () => {
  it.each([
    ['client owner', () => ({ ...body(), ownerId: other.id })],
    ['client admin', () => ({ ...body(), isAdmin: true })],
    ['live sharing', () => ({ ...body(), sharing: 'public' })],
    ['script entry', () => ({ ...body(), script: 'process.exit(1)' })],
    ['document code field', () => ({ ...body(), document: { ...doc(), execute: 'rm -rf /' } })],
    ['missing document field', () => ({ ...body(), document: { ...doc(), outputStructure: undefined } })],
    ['document string', () => ({ ...body(), document: 'console.log(1)' })],
    ['nested object', () => ({ ...body(), document: { ...doc(), checklist: [{ rule: 'Nested' }] } })],
    ['empty array', () => ({ ...body(), document: { ...doc(), checklist: [] } })],
    ['too many entries', () => ({ ...body(), document: { ...doc(), checklist: Array(17).fill('Check') } })],
    ['entry too long', () => ({ ...body(), document: { ...doc(), checklist: ['x'.repeat(513)] } })],
    ['name too long', () => body('x'.repeat(121))],
    ['description too long', () => ({ ...body(), description: 'x'.repeat(1001) })],
    ['empty name', () => body('  ')],
    ['script tag', () => ({ ...body(), document: { ...doc(), checklist: ['<script>alert(1)</script>'] } })],
    ['template directive', () => ({ ...body(), document: { ...doc(), generationStrategy: ['{{ eval(product) }}'] } })],
    ['shell fence', () => ({ ...body(), document: { ...doc(), refinementStrategy: ['```sh\nrm -rf /\n```'] } })],
    ['prototype field', () => JSON.parse(JSON.stringify(body()).replace('{', '{"__proto__":{"admin":true},'))],
  ])('rejects %s without persisting partial work', async (_name, value) => {
    const count = await prisma.personalSkill.count();
    // Send raw JSON so the test client cannot consume a literal __proto__ key while merging objects.
    const result = await auth(request(app).post('/api/skills')).set('Content-Type', 'application/json').send(JSON.stringify(value()));
    expect(result.status).toBe(400);
    expect(await prisma.personalSkill.count()).toBe(count);
  });

  it.each(['page=0', 'page=1.2', 'page=100001', 'pageSize=0', 'pageSize=101', 'page=1&page=2', 'ownerId=somebody', 'isAdmin=true', 'archived=whatever', 'unknown=true'])('rejects invalid list query %s', async query => {
    expect((await auth(request(app).get('/api/skills?' + query))).status).toBe(400);
  });

  it('rejects malformed JSON, media type, raw oversized/whitespace bodies and normalized pre-parsed oversized bodies', async () => {
    expect((await auth(request(app).post('/api/skills')).set('Content-Type', 'application/json').send('{')).status).toBe(400);
    expect((await auth(request(app).post('/api/skills')).set('Content-Type', 'text/plain').send(JSON.stringify(body()))).status).toBe(415);
    const oversize = JSON.stringify({ ...body(), description: 'x'.repeat(70_000) });
    expect((await auth(request(app).post('/api/skills')).set('Content-Type', 'application/json').send(oversize)).status).toBe(413);
    expect((await auth(request(app).post('/api/skills')).set('Content-Type', 'application/json').send(' '.repeat(65_536) + JSON.stringify(body()))).status).toBe(413);
    const preParsed = express(); preParsed.use(express.json({ limit: '1mb' })); preParsed.use('/api/skills', createSkillsRouter()); preParsed.use(errors);
    expect((await auth(request(preParsed).post('/api/skills')).send({ ...body(), description: 'x'.repeat(70_000) })).status).toBe(413);
  });

  it('enforces the raw limit for chunked JSON and rejects compressed bodies', async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected private TCP fixture');
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port: address.port, path: '/api/skills', method: 'POST',
          headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' } }, res => {
          res.resume(); res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
        req.write(' '.repeat(65_536)); req.end(JSON.stringify(body()));
      });
      expect(status).toBe(413);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    expect((await auth(request(app).post('/api/skills')).set('Content-Type', 'application/json')
      .set('Content-Encoding', 'gzip').send(gzipSync(JSON.stringify(body())))).status).toBe(415);
  });
  it('enforces an aggregate 48 KiB document budget even when every individual field is valid', async () => {
    const hugeDocument = Object.fromEntries(Object.keys(doc()).map(key => [key, Array(16).fill('x'.repeat(500))]));
    const result = await auth(request(app).post('/api/skills')).send({ ...body(), document: hugeDocument });
    expect(result.status).toBe(400);
  });

  it('validates digest/schema, ignores source as authority, never resolves source existence and serializes a portable validated package', async () => {
    const made = await create();
    const exported = await auth(request(app).get(`/api/skills/${made.body.id}/export`));
    const { digest, ...unsigned } = exported.body;
    expect(seal(unsigned).digest).toBe(digest);
    expect(Object.keys(exported.body).sort()).toEqual(['digest', 'format', 'schemaVersion', 'skill', 'source']);
    const copy = await auth(request(app).post('/api/skills/imports'), other).send(exported.body);
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ sourceSkillId: made.body.id, sourceVersionId: made.body.currentVersion.id, sourcePackageHash: digest, ownerId: other.id });
    expect((await auth(request(app).get('/api/skills/' + made.body.id), other)).status).toBe(404);
    const declared = { ...unsigned, source: { skillId: randomUUID(), versionId: randomUUID(), versionNumber: 28 } };
    const independent = await auth(request(app).post('/api/skills/imports'), other).send(seal(declared));
    expect(independent.status).toBe(201);
    expect(independent.body.currentVersion.number).toBe(1);
    expect(independent.body.sourceSkillId).toBe(declared.source.skillId);
    for (const invalid of [
      { ...exported.body, digest: 'a'.repeat(64) },
      { ...exported.body, skill: body('Tampered') },
      seal({ ...unsigned, schemaVersion: 2 }),
      seal({ ...unsigned, source: { ...unsigned.source, ownerId: owner.id } }),
      seal({ ...unsigned, source: { ...unsigned.source, skillId: 'not-a-uuid' } }),
      seal({ ...unsigned, skill: { ...body(), document: { ...doc(), script: 'alert(1)' } } }),
      seal({ ...unsigned, source: { ...unsigned.source, versionNumber: 0 } }),
      { ...exported.body, sync: true },
    ]) {
      expect((await auth(request(app).post('/api/skills/imports'), other).send(invalid)).status).toBe(400);
    }
  });

  it('validates output too: malformed persisted documents are not exported as packages', async () => {
    const skill = await prisma.personalSkill.create({ data: { ownerId: owner.id, createdById: owner.id, name: 'Unvalidated old content' } });
    await prisma.skillVersion.create({ data: { skillId: skill.id, number: 1, name: skill.name, description: '', document: '{"execute":"arbitrary code"}', createdById: owner.id } });
    const result = await auth(request(app).get(`/api/skills/${skill.id}/export`));
    expect(result.status).toBe(409);
    expect(result.body.digest).toBeUndefined();
  });
});

describe('owner-only preference HTTP contract', () => {
  it('saves only with explicit confirmation, supports owner CRUD/CAS, and never gives admins private preference access', async () => {
    const payload = { name: 'Backdrop', rule: 'Use neutral colours' };
    expect((await auth(request(app).post('/api/skills/preferences')).send(payload)).status).toBe(400);
    expect((await auth(request(app).post('/api/skills/preferences')).send({ ...payload, confirmed: 'true' })).status).toBe(400);
    const made = await auth(request(app).post('/api/skills/preferences')).send({ ...payload, confirmed: true });
    expect(made.status).toBe(201); const id = made.body.id;
    for (const account of [other, reviewer, admin]) {
      expect((await auth(request(app).get(`/api/skills/preferences/${id}`), account)).status).toBe(404);
      expect((await auth(request(app).patch(`/api/skills/preferences/${id}`), account).send({ ...payload, revision: 1, confirmed: true })).status).toBe(404);
      expect((await auth(request(app).delete(`/api/skills/preferences/${id}`), account).send({ revision: 1 })).status).toBe(404);
      expect((await auth(request(app).get('/api/skills/preferences'), account)).body.items).toEqual([]);
    }
    expect((await auth(request(app).patch(`/api/skills/preferences/${id}`)).send({ ...payload, revision: 1 })).status).toBe(400);
    const changed = await auth(request(app).patch(`/api/skills/preferences/${id}`)).send({ ...payload, rule: 'Use white', revision: 1, confirmed: true });
    expect(changed.body).toMatchObject({ revision: 2, rule: 'Use white' });
    expect((await auth(request(app).delete(`/api/skills/preferences/${id}`)).send({ revision: 1 })).status).toBe(409);
    expect((await auth(request(app).delete(`/api/skills/preferences/${id}`)).send({ revision: 2 })).status).toBe(204);
    expect((await auth(request(app).get(`/api/skills/preferences/${id}`))).status).toBe(404);
  });

  it.each([
    { name: 'Rule limit', rule: 'x'.repeat(2001), confirmed: true },
    { name: 'Blank', rule: '  ', confirmed: true },
    { name: 'Type', rule: ['Not text'], confirmed: true },
    { name: 'Script', rule: '```js\nprocess.exit(0)\n```', confirmed: true },
    { name: 'No confirmation', rule: 'Explicit only', confirmed: false },
  ])('rejects invalid preference content without storing a row: $name', async payload => {
    const before = await prisma.personalPreference.count();
    expect((await auth(request(app).post('/api/skills/preferences')).send(payload)).status).toBe(400);
    expect(await prisma.personalPreference.count()).toBe(before);
  });
  it('paginates preferences after owner filtering and rejects inferred-save or owner override fields', async () => {
    const local = await user();
    const payload = { name: 'Preference', rule: 'Keep detail', confirmed: true };
    const first = await auth(request(app).post('/api/skills/preferences'), local).send(payload);
    for (let i = 0; i < 3; i++) await auth(request(app).post('/api/skills/preferences'), other).send(payload);
    const listed = await auth(request(app).get('/api/skills/preferences?page=1&pageSize=1'), local);
    expect(listed.body).toMatchObject({ page: 1, pageSize: 1, hasMore: false });
    expect(listed.body.items.map((row: { id: string }) => row.id)).toEqual([first.body.id]);
    for (const extra of [{ ownerId: other.id }, { inferred: true }, { feedback: 'AI learned' }, { source: 'selection' }]) {
      expect((await auth(request(app).post('/api/skills/preferences'), local).send({ ...payload, ...extra })).status).toBe(400);
    }
  });
});
