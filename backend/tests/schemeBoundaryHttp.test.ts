import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(async () => { (await import('./databaseFixture')).allocateDatabaseFixture(); });
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { prisma } from '../src/utils/prisma';
import { accountSession } from '../src/identity/session';
import { createCreationSchemeService } from '../src/services/creationSchemes';
import { createCreationSchemesRouter } from '../src/routes/creationSchemes';
import { schemeReadFilter } from '../src/services/projectAccess';
import { schemeFilter } from '../src/assets/access';

const service = createCreationSchemeService(prisma);
const app = express();
app.use(express.json({ limit: '256kb' }));
app.use('/schemes', createCreationSchemesRouter(service));
const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  res.status(error.statusCode || error.status || 500).json({ error: error.message });
};
app.use(errors);

async function member(role = 'operator', canUseWorkspace = true) {
  const user = await prisma.user.create({
    data: { username: 'scheme-boundary-' + randomUUID(), password: 'not-a-login', canUseWorkspace, roles: { create: { role } } },
    include: { roles: true },
  });
  return { id: user.id, token: accountSession(user).token };
}
type Member = Awaited<ReturnType<typeof member>>;
let owner: Member, other: Member, admin: Member, platformId: string;
const auth = (req: request.Test, actor = owner) => req.auth(actor.token, { type: 'bearer' });
async function project(actor = owner, visibility = 'internal', archivedAt: Date | null = null) {
  return prisma.productProject.create({ data: {
    sku: 'scheme-' + randomUUID(), name: 'Boundary project', ownerId: actor.id, createdById: actor.id, visibility, archivedAt,
  } });
}
async function legacy(projectId: string, actor = owner, visibility = 'inherit', stage = 'requirements') {
  return prisma.creationScheme.create({ data: {
    projectId, platformId, name: 'Historical scheme', ownerId: actor.id, createdById: actor.id, visibility, stage,
    requirements: 'Private historical workflow instructions', draft: '{"snapshots":{"personalSkill":"private-skill-content"},"directions":[{"id":"old-direction"}]}',
  } });
}
const body = (projectId: string) => ({ projectId, platformId, name: 'New scheme', requirements: 'Keep the real product', draft: { attachmentIds: [] } });
const metadataKeys = ['id', 'projectId', 'platformId', 'name', 'ownerId', 'createdById', 'visibility', 'stage', 'revision', 'archivedAt', 'createdAt', 'updatedAt', 'managed'].sort();
beforeAll(async () => {
  owner = await member(); other = await member(); admin = await member('admin');
  platformId = (await prisma.commercePlatform.create({ data: { name: 'Boundary ' + randomUUID() } })).id;
});
afterAll(() => prisma.$disconnect());

describe('legacy scheme stage boundary over real authenticated HTTP', () => {
  it.each([undefined, 'requirements'])('creates only requirements when stage is %s', async stage => {
    const parent = await project();
    const response = await auth(request(app).post('/schemes')).send({ ...body(parent.id), ...(stage ? { stage } : {}) });
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ stage: 'requirements', ownerId: owner.id, createdById: owner.id, managed: false });
    expect(Object.keys(response.body).sort()).toEqual(metadataKeys);
    const saved = await prisma.creationScheme.findUniqueOrThrow({ where: { id: response.body.id } });
    expect(saved.requirements).toBe('Keep the real product');
    expect(JSON.parse(saved.draft)).toEqual({ attachmentIds: [] });
  });

  it.each(['directions', 'samples', 'configuration', 'results'])('rejects creation at %s without writing a scheme', async stage => {
    const parent = await project();
    const response = await auth(request(app).post('/schemes')).send({ ...body(parent.id), stage });
    expect(response.status).toBe(400);
    expect(await prisma.creationScheme.count({ where: { projectId: parent.id } })).toBe(0);
  });

  it.each(['directions', 'samples', 'configuration', 'results'])('rejects legacy advancement to %s with unchanged content', async stage => {
    const row = await legacy((await project()).id);
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: row.name, stage, draft: { overwritten: true } });
    expect(response.status).toBe(409);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  });

  it('does not rewind a historical stage to requirements', async () => {
    const row = await legacy((await project()).id, owner, 'inherit', 'results');
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: row.name, stage: 'requirements' });
    expect(response.status).toBe(409);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  });

  it.each([undefined, 'directions'])('allows a metadata edit without changing historical stage/content (%s)', async stage => {
    const row = await legacy((await project()).id, owner, 'private', 'directions');
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: 'Renamed', ...(stage ? { stage } : {}) });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ name: 'Renamed', stage: 'directions', visibility: 'private', revision: 2, managed: false });
    const saved = await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } });
    expect(saved).toMatchObject({ requirements: row.requirements, draft: row.draft, ownerId: row.ownerId, createdById: row.createdById });
  });

  it('allows explicit legacy input edits and rejects stale writes without dropping the successful edit', async () => {
    const row = await legacy((await project()).id);
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: 'Edited', stage: 'requirements', requirements: 'Updated', draft: { saved: true } });
    expect(response.status).toBe(200);
    expect((await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: 'Stale' })).status).toBe(409);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ revision: 2, requirements: 'Updated', draft: '{"saved":true}', stage: 'requirements' });
  });
});

describe('parent access and canonical administrator identity', () => {
  it.each(['private', 'inherit', 'internal'])('denies a scheme owner after the parent becomes private (%s scheme)', async visibility => {
    const parent = await project();
    const row = await legacy(parent.id, other, visibility);
    expect((await auth(request(app).get('/schemes/' + row.id), other)).status).toBe(200);
    await prisma.productProject.update({ where: { id: parent.id }, data: { visibility: 'private' } });
    expect((await auth(request(app).get('/schemes/' + row.id), other)).status).toBe(404);
    const listing = await auth(request(app).get('/schemes').query({ projectId: parent.id }), other);
    expect(listing.status).toBe(200); expect(listing.body.items).toEqual([]);
    expect((await auth(request(app).put('/schemes/' + row.id), other).send({ revision: 1, name: 'Forbidden', stage: row.stage })).status).toBe(404);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
    const actor = { userId: other.id };
    expect(await prisma.creationScheme.findMany({ where: { id: row.id, ...schemeReadFilter(actor) } })).toEqual([]);
    expect(await prisma.creationScheme.findMany({ where: { id: row.id, ...schemeFilter(actor) } })).toEqual([]);
  });

  it('keeps private schemes hidden from a shared-project owner but readable by their own owner and admin', async () => {
    const parent = await project();
    const row = await legacy(parent.id, other, 'private');
    expect((await auth(request(app).get('/schemes/' + row.id))).status).toBe(404);
    expect((await auth(request(app).get('/schemes').query({ projectId: parent.id }))).body.items).toEqual([]);
    expect((await auth(request(app).get('/schemes/' + row.id), other)).status).toBe(200);
    expect((await auth(request(app).get('/schemes/' + row.id), admin)).status).toBe(200);
    expect((await auth(request(app).get('/schemes/admin/' + row.id), admin)).status).toBe(200);
  });

  it('permits a canonical admin to create their own scheme inside another owner\'s private project', async () => {
    const parent = await project(owner, 'private');
    const response = await auth(request(app).post('/schemes'), admin).send(body(parent.id));
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ projectId: parent.id, ownerId: admin.id, createdById: admin.id, stage: 'requirements' });
    expect((await auth(request(app).get('/schemes').query({ projectId: parent.id }), admin)).body.items.map((item: { id: string }) => item.id)).toEqual([response.body.id]);
    expect((await auth(request(app).post('/schemes'), other).send(body(parent.id))).status).toBe(404);
  });

  it('keeps shared schemes readable but writable only by their owner or an administrator', async () => {
    const row = await legacy((await project()).id, other);
    expect((await auth(request(app).get('/schemes/' + row.id))).status).toBe(200);
    expect((await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: 'Denied', stage: row.stage })).status).toBe(403);
    expect((await auth(request(app).put('/schemes/admin/' + row.id), admin).send({ revision: 1, name: 'Admin edit', stage: row.stage })).status).toBe(200);
  });

  it('takes administrator authority only from live server roles, not JWT/body/query/header claims', async () => {
    const parent = await project(owner, 'private');
    const row = await legacy(parent.id, owner, 'private');
    const token = jwt.sign({ userId: other.id, tokenType: 'user', tokenVersion: 0, adminId: admin.id, roles: ['admin'], isAdmin: true }, process.env.JWT_SECRET!);
    expect((await request(app).get('/schemes/' + row.id).auth(token, { type: 'bearer' }).set('x-admin-id', admin.id).query({ adminId: admin.id })).status).toBe(404);
    expect((await request(app).get('/schemes/admin/' + row.id).auth(token, { type: 'bearer' })).status).toBe(403);
    const forgedCreate = await request(app).post('/schemes').auth(token, { type: 'bearer' }).send(body(parent.id));
    expect(forgedCreate.status).toBe(404);
    const forgedBody = await auth(request(app).put('/schemes/' + row.id), other).send({ revision: 1, name: 'Denied', stage: row.stage, adminId: admin.id });
    expect(forgedBody.status).toBe(404);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  });

  it('rejects anonymous, legacy-admin, revoked, disabled and workspace-denied mutations', async () => {
    const parent = await project();
    expect((await request(app).get('/schemes').query({ projectId: parent.id })).status).toBe(401);
    expect((await request(app).post('/schemes').send(body(parent.id))).status).toBe(401);
    const oldToken = jwt.sign({ adminId: admin.id, tokenVersion: 0 }, process.env.JWT_SECRET!);
    expect((await request(app).post('/schemes').auth(oldToken, { type: 'bearer' }).send(body(parent.id))).status).toBe(401);
    const revoked = await member();
    await prisma.user.update({ where: { id: revoked.id }, data: { tokenVersion: { increment: 1 } } });
    expect((await auth(request(app).post('/schemes'), revoked).send(body(parent.id))).status).toBe(401);
    const disabled = await member();
    await prisma.user.update({ where: { id: disabled.id }, data: { isActive: false } });
    expect((await auth(request(app).post('/schemes'), disabled).send(body(parent.id))).status).toBe(401);
    const denied = await member('operator', false);
    expect((await auth(request(app).post('/schemes'), denied).send(body(parent.id))).status).toBe(403);
    expect(await prisma.creationScheme.count({ where: { projectId: parent.id } })).toBe(0);
  });
});

describe('metadata privacy, retention and archive behavior', () => {
  it('returns only metadata in list, detail and admin detail without parsing legacy draft content', async () => {
    const parent = await project();
    const row = await legacy(parent.id);
    await prisma.creationScheme.update({ where: { id: row.id }, data: { draft: 'old non-JSON content must survive' } });
    for (const response of [
      await auth(request(app).get('/schemes').query({ projectId: parent.id })),
      await auth(request(app).get('/schemes/' + row.id)),
      await auth(request(app).get('/schemes/admin/' + row.id), admin),
    ]) {
      expect(response.status).toBe(200);
      const metadata = response.body.items ? response.body.items[0] : response.body;
      expect(Object.keys(metadata).sort()).toEqual(metadataKeys);
      expect(metadata.managed).toBe(false);
      expect(JSON.stringify(response.body)).not.toContain('Private historical');
      expect(JSON.stringify(response.body)).not.toContain('old non-JSON');
    }
    expect((await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).draft).toBe('old non-JSON content must survive');
  });

  it.each(['project', 'scheme'])('retains readable archived %s history but disallows edits, including admin edits', async archived => {
    const parent = await project();
    const row = await legacy(parent.id);
    if (archived === 'project') await prisma.productProject.update({ where: { id: parent.id }, data: { archivedAt: new Date() } });
    else await prisma.creationScheme.update({ where: { id: row.id }, data: { archivedAt: new Date() } });
    const before = await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } });
    expect((await auth(request(app).get('/schemes/' + row.id))).status).toBe(200);
    for (const [url, actor] of [['/schemes/' + row.id, owner], ['/schemes/admin/' + row.id, admin]] as const) {
      const response = await auth(request(app).put(url), actor).send({ revision: 1, name: 'No edit', stage: row.stage });
      expect(response.status).toBe(409); expect(response.body.error).toContain('Restore');
    }
    const listing = await auth(request(app).get('/schemes').query({ projectId: parent.id }));
    expect(listing.body.items.map((item: { id: string }) => item.id)).toEqual(archived === 'scheme' ? [] : [row.id]);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(before);
  });

  it('cannot create under an archived project or inactive platform even as admin', async () => {
    const archived = await project(owner, 'private', new Date());
    expect((await auth(request(app).post('/schemes'), admin).send(body(archived.id))).status).toBe(404);
    const parent = await project();
    const inactive = await prisma.commercePlatform.create({ data: { name: 'Inactive ' + randomUUID(), isActive: false } });
    expect((await auth(request(app).post('/schemes'), admin).send({ ...body(parent.id), platformId: inactive.id })).status).toBe(400);
  });
});

describe('defensive request validation', () => {
  const cases: [string, () => Record<string, unknown>][] = [
    ['missing project', () => ({ projectId: undefined })], ['bad project UUID', () => ({ projectId: 'not-a-uuid' })],
    ['query-shaped project', () => ({ projectId: { not: null } })], ['bad platform UUID', () => ({ platformId: 12 })],
    ['missing name', () => ({ name: undefined })], ['empty name', () => ({ name: '  ' })], ['array name', () => ({ name: [] })],
    ['long name', () => ({ name: 'x'.repeat(201) })], ['non-string visibility', () => ({ visibility: ['private'] })],
    ['unknown visibility', () => ({ visibility: 'public' })], ['invalid stage', () => ({ stage: 'anything' })],
    ['null stage', () => ({ stage: null })], ['array stage', () => ({ stage: ['requirements'] })],
    ['non-string requirements', () => ({ requirements: { secret: true } })], ['long requirements', () => ({ requirements: 'x'.repeat(10_001) })],
    ['null draft', () => ({ draft: null })], ['array draft', () => ({ draft: [] })], ['oversize draft', () => ({ draft: { text: 'x'.repeat(100_000) } })],
    ['UTF-8 oversize draft', () => ({ draft: { text: '图'.repeat(34_000) } })],
    ['deep draft', () => ({ draft: JSON.parse('{"a":'.repeat(40) + '{}' + '}'.repeat(40)) })],
    ['owner override', () => ({ ownerId: other.id })], ['creator override', () => ({ createdById: other.id })],
    ['admin override', () => ({ adminId: admin.id })], ['workspace injection', () => ({ workspace: { stage: 'results' } })],
    ['unknown field', () => ({ unexpected: true })],
  ];
  it.each(cases)('rejects %s before writing', async (_label, invalid) => {
    const parent = await project();
    const response = await auth(request(app).post('/schemes')).send({ ...body(parent.id), ...invalid() });
    expect(response.status).toBe(400);
    expect(await prisma.creationScheme.count({ where: { projectId: parent.id } })).toBe(0);
  });

  it.each([[], null, 'text', 1])('rejects non-object JSON body %s', async input => {
    const response = await auth(request(app).post('/schemes')).set('Content-Type', 'application/json').send(JSON.stringify(input));
    expect(response.status).toBe(400);
  });

  it.each([undefined, null, '1', 0, -1, 1.5])('rejects invalid update revision %s without changing content', async revision => {
    const row = await legacy((await project()).id);
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision, name: row.name, stage: row.stage });
    expect(response.status).toBe(400);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  });

  it.each(['/schemes/not-a-uuid', '/schemes/admin/not-a-uuid', '/schemes?projectId=bad', '/schemes', '/schemes?projectId[]=bad'])('rejects invalid URL %s', async url => {
    expect((await auth(request(app).get(url), admin)).status).toBe(400);
  });

  it('checks UUIDs and object bodies for direct service callers too', async () => {
    const actor = { userId: owner.id };
    await expect(service.list(actor, 'bad')).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.get(actor, 'bad')).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.update(actor, 'bad', {})).rejects.toMatchObject({ statusCode: 400 });
    await expect(service.create(actor, null)).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('managed workspaces have no legacy mutation path', () => {
  async function managed(visibility = 'inherit') {
    const parent = await project();
    const row = await legacy(parent.id, owner, visibility, 'directions');
    const workspace = await prisma.creationWorkspace.create({ data: {
      schemeId: row.id, stage: 'directions', revision: 7, inputRevision: 3,
      input: '{"skillSnapshot":"private-workspace-input","assets":["private-reference"]}',
      dependencyStamp: '{"snapshot":"private-dependency"}',
    } });
    return { parent, row, workspace };
  }

  it('includes managed true in metadata without exposing workspace inputs or legacy snapshots', async () => {
    const { parent, row } = await managed();
    for (const response of [
      await auth(request(app).get('/schemes').query({ projectId: parent.id }), other),
      await auth(request(app).get('/schemes/' + row.id), other),
      await auth(request(app).get('/schemes/admin/' + row.id), admin),
    ]) {
      expect(response.status).toBe(200);
      const metadata = response.body.items ? response.body.items[0] : response.body;
      expect(Object.keys(metadata).sort()).toEqual(metadataKeys);
      expect(metadata).toMatchObject({ id: row.id, managed: true });
      expect(JSON.stringify(response.body)).not.toContain('private-');
    }
  });

  it.each(['owner', 'canonical admin', 'admin route'])('returns the authoritative-workspace conflict for %s and preserves both records', async caller => {
    const { row, workspace } = await managed('private');
    const actor = caller === 'owner' ? owner : admin;
    const url = '/schemes/' + (caller === 'admin route' ? 'admin/' : '') + row.id;
    for (const payload of [
      { revision: row.revision, name: 'Overwrite', stage: row.stage, requirements: 'Overwrite', draft: {} },
      { revision: row.revision, name: 'Rename only' },
      { revision: row.revision, stage: 'results' },
      { revision: 999, name: 'Stale legacy writer' },
    ]) {
      const response = await auth(request(app).put(url), actor).send(payload);
      expect(response.status).toBe(409);
      expect(response.body.error).toBe('Use the authoritative creation workspace');
      expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
      expect(await prisma.creationWorkspace.findUniqueOrThrow({ where: { schemeId: row.id } })).toEqual(workspace);
    }
  });

  it('conceals managed-private schemes and still denies non-owner writes to a shared scheme', async () => {
    const privateValue = await managed('private');
    expect((await auth(request(app).get('/schemes/' + privateValue.row.id), other)).status).toBe(404);
    expect((await auth(request(app).put('/schemes/' + privateValue.row.id), other).send({ revision: 1, name: 'Probe' })).status).toBe(404);
    const shared = await managed();
    expect((await auth(request(app).put('/schemes/' + shared.row.id), other).send({ revision: 1, name: 'Denied' })).status).toBe(403);
  });
});

describe('non-HTTP callers cannot bypass bounded JSON validation', () => {
  it.each([
    ['cyclic', () => { const value: Record<string, unknown> = {}; value.self = value; return value; }],
    ['bigint', () => ({ value: BigInt(1) })],
    ['undefined value', () => ({ value: undefined })],
    ['non-finite value', () => ({ value: Infinity })],
    ['date conversion', () => ({ value: new Date() })],
    ['too many values', () => ({ values: Array(10_001).fill(0) })],
  ] as const)('rejects a %s draft as a controlled 400', async (_label, draft) => {
    const parent = await project();
    await expect(service.create({ userId: owner.id }, { ...body(parent.id), draft: draft() })).rejects.toMatchObject({ statusCode: 400 });
    expect(await prisma.creationScheme.count({ where: { projectId: parent.id } })).toBe(0);
  });
});

describe('boundary edge cases', () => {
  it('rejects an array-shaped project query even when its only value is a valid UUID', async () => {
    const parent = await project();
    const response = await auth(request(app).get('/schemes').query({ 'projectId[]': parent.id }));
    expect(response.status).toBe(400);
  });

  it.each(['project', 'scheme'])('returns the authoritative-workspace conflict even for an archived %s', async archived => {
    const parent = await project();
    const row = await legacy(parent.id);
    await prisma.creationWorkspace.create({ data: { schemeId: row.id, input: '{}', dependencyStamp: '{}' } });
    if (archived === 'project') await prisma.productProject.update({ where: { id: parent.id }, data: { archivedAt: new Date() } });
    else await prisma.creationScheme.update({ where: { id: row.id }, data: { archivedAt: new Date() } });
    const before = await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } });
    const response = await auth(request(app).put('/schemes/admin/' + row.id), admin).send({ revision: 1, name: 'No edit' });
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('Use the authoritative creation workspace');
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(before);
  });

  it('rejects custom array serialization rather than storing unvalidated output', async () => {
    const parent = await project();
    const values = [1];
    Object.defineProperty(values, 'toJSON', { value: () => ({ substituted: true }) });
    await expect(service.create({ userId: owner.id }, { ...body(parent.id), draft: { values } })).rejects.toMatchObject({ statusCode: 400 });
    expect(await prisma.creationScheme.count({ where: { projectId: parent.id } })).toBe(0);
  });

  it('rejects new embedded Base64 media while preserving pre-existing legacy content', async () => {
    const row = await legacy((await project()).id);
    const embedded = { image: 'data:image/png;base64,aW52YWxpZC1maWxl' };
    await prisma.creationScheme.update({ where: { id: row.id }, data: { draft: JSON.stringify(embedded) } });
    const rename = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, name: 'Keep history' });
    expect(rename.status).toBe(200);
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 2, draft: embedded });
    expect(response.status).toBe(400);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ draft: JSON.stringify(embedded), revision: 2 });
  });

  it('accepts supported fields and JSON values exactly at their documented bounds', async () => {
    const parent = await project();
    const draft = { text: '图'.repeat(33_329) + 'xx' };
    expect(Buffer.byteLength(JSON.stringify(draft), 'utf8')).toBe(100_000);
    const response = await auth(request(app).post('/schemes')).send({ ...body(parent.id), name: 'x'.repeat(200), requirements: 'r'.repeat(10_000), draft });
    expect(response.status).toBe(201);
    expect((await prisma.creationScheme.findUniqueOrThrow({ where: { id: response.body.id } })).draft).toBe(JSON.stringify(draft));
    const update = await auth(request(app).put('/schemes/' + response.body.id)).send({ revision: 1, draft: { nested: [null, true, false, 0, -1.5, { assetId: randomUUID() }] } });
    expect(update.status).toBe(200);
  });

  it.each([
    { ownerId: randomUUID() }, { createdById: randomUUID() }, { projectId: randomUUID() }, { platformId: randomUUID() },
    { visibility: ['private'] }, { name: null }, { requirements: [] }, { draft: null }, { stage: null },
  ])('rejects malformed or immutable update fields %j without mutating content', async invalid => {
    const row = await legacy((await project()).id);
    const response = await auth(request(app).put('/schemes/' + row.id)).send({ revision: 1, ...invalid });
    expect(response.status).toBe(400);
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  });
});

describe('authoritative managed stage metadata (F4)', () => {
  it.each([
    { legacyStage: 'requirements', workspaceStage: 'directions', expectedStage: 'directions' },
    { legacyStage: 'results', workspaceStage: undefined, expectedStage: 'requirements' },
  ])('reports workspace $expectedStage instead of legacy $legacyStage without changing history', async ({ legacyStage, workspaceStage, expectedStage }) => {
    const parent = await project();
    const row = await legacy(parent.id, owner, 'inherit', legacyStage);
    const workspace = await prisma.creationWorkspace.create({ data: {
      schemeId: row.id, ...(workspaceStage === undefined ? {} : { stage: workspaceStage }),
      input: '{"requirements":"private-authoritative-input"}', dependencyStamp: '{"privateSnapshot":true}',
    } });
    for (const response of [
      await auth(request(app).get('/schemes').query({ projectId: parent.id }), other),
      await auth(request(app).get('/schemes/' + row.id), other),
      await auth(request(app).get('/schemes/admin/' + row.id), admin),
    ]) {
      expect(response.status).toBe(200);
      const metadata = response.body.items ? response.body.items[0] : response.body;
      expect(metadata).toMatchObject({ id: row.id, managed: true, stage: expectedStage });
      expect(Object.keys(metadata).sort()).toEqual(metadataKeys);
      expect(JSON.stringify(metadata)).not.toContain('private');
    }
    const metadataRecord = await service.get({ userId: owner.id }, row.id);
    expect(metadataRecord.workspace).toEqual({ schemeId: row.id, stage: expectedStage });
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
    expect(await prisma.creationWorkspace.findUniqueOrThrow({ where: { schemeId: row.id } })).toEqual(workspace);
  });

  it('still reports the stored legacy stage for an unmanaged historical scheme', async () => {
    const row = await legacy((await project()).id, owner, 'inherit', 'results');
    const response = await auth(request(app).get('/schemes/' + row.id));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ managed: false, stage: 'results' });
    expect(await prisma.creationScheme.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
  });
});
