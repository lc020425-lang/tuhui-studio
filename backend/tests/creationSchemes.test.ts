import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
import { PrismaClient, type Prisma, type ProductProject } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createCreationSchemeService } from '../src/services/creationSchemes';

// Exercise the genuine generated client and transactions against a newly migrated
// disposable database, rather than casting a partial mock to SchemeDatabase.
const db = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
const service = createCreationSchemeService(db);
let owner: string, other: string, admin: string, platformId: string;
let project: ProductProject;

beforeAll(async () => {
  const member = (role = 'operator') => db.user.create({ data: {
    username: 'scheme-persistence-' + randomUUID(), password: 'not-a-login', roles: { create: { role } },
  } });
  owner = (await member()).id;
  other = (await member()).id;
  admin = (await member('admin')).id;
  platformId = (await db.commercePlatform.create({ data: { name: 'Scheme platform ' + randomUUID() } })).id;
});
beforeEach(async () => {
  // Each scenario gets its own project; no table clearing, resets or history deletion.
  project = await db.productProject.create({ data: {
    sku: 'scheme-persistence-' + randomUUID(), name: 'Scheme project',
    ownerId: owner, createdById: owner, visibility: 'internal',
  } });
});
afterAll(() => db.$disconnect());

const input = () => ({
  projectId: project.id, platformId, name: 'New scheme',
  requirements: 'Preserve product facts', draft: { directions: [{ title: 'Saved legacy draft' }] },
});
function legacy(overrides: Partial<Prisma.CreationSchemeUncheckedCreateInput> = {}) {
  return db.creationScheme.create({ data: {
    projectId: project.id, platformId, name: 'Historical scheme',
    ownerId: owner, createdById: overrides.ownerId ?? owner, visibility: 'inherit', stage: 'directions',
    requirements: 'Original requirements', draft: '{"directions":[{"title":"Historical direction"}]}',
    ...overrides,
  } });
}

// Retains the six original persistence scenarios, replacing unsafe stage/access
// expectations and mock-call assertions with observable database behavior.
describe('creation scheme persistence with real disposable SQLite', () => {
  it('persists only requirements as the first stage while retaining the supplied draft', async () => {
    for (const requestedStage of [undefined, 'requirements']) {
      const created = await service.create({ userId: owner }, { ...input(), stage: requestedStage });
      const saved = await db.creationScheme.findUniqueOrThrow({ where: { id: created.id } });
      expect(saved).toMatchObject({
        projectId: project.id, platformId, name: 'New scheme', stage: 'requirements', revision: 1,
        ownerId: owner, createdById: owner, requirements: 'Preserve product facts',
      });
      expect(JSON.parse(saved.draft)).toEqual({ directions: [{ title: 'Saved legacy draft' }] });
    }
    for (const stage of ['directions', 'samples', 'configuration', 'results']) {
      await expect(service.create({ userId: owner }, { ...input(), stage })).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(await db.creationScheme.count({ where: { projectId: project.id } })).toBe(2);
  });

  it('rejects forged ownership and inactive platforms independently, attributing valid creation to the actor', async () => {
    for (const forged of [{ ownerId: other }, { createdById: other }]) {
      await expect(service.create({ userId: owner }, { ...input(), ...forged })).rejects.toMatchObject({ statusCode: 400 });
    }
    const inactive = await db.commercePlatform.create({ data: { name: 'Inactive ' + randomUUID(), isActive: false } });
    await expect(service.create({ userId: owner }, { ...input(), platformId: inactive.id })).rejects.toMatchObject({
      statusCode: 400, message: expect.stringContaining('active platform'),
    });
    expect(await db.creationScheme.count({ where: { projectId: project.id } })).toBe(0);

    const created = await service.create({ userId: owner }, input());
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
      ownerId: owner, createdById: owner, platformId,
    });
  });

  it('conceals private projects during member creation while allowing canonical administrators to create their own scheme', async () => {
    await db.productProject.update({ where: { id: project.id }, data: { ownerId: other, visibility: 'private' } });
    await expect(service.create({ userId: owner }, input())).rejects.toMatchObject({ statusCode: 404, message: 'Project not found' });
    expect(await db.creationScheme.count({ where: { projectId: project.id } })).toBe(0);

    const created = await service.create({ userId: admin, adminId: admin }, input());
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({
      projectId: project.id, ownerId: admin, createdById: admin, stage: 'requirements',
    });
    const projectOwnerScheme = await service.create({ userId: other }, input());
    expect(projectOwnerScheme).toMatchObject({ ownerId: other, createdById: other });
  });

  it('filters lists and details by parent readability, scheme privacy, project scope and archive state', async () => {
    const owned = await legacy({ visibility: 'private' });
    const privateOther = await legacy({ ownerId: other, visibility: 'private' });
    const inherited = await legacy({ ownerId: other });
    const shared = await legacy({ ownerId: other, visibility: 'internal' });
    const archived = await legacy({ archivedAt: new Date() });
    const anotherProject = await db.productProject.create({ data: {
      sku: 'another-project-' + randomUUID(), name: 'Another project', ownerId: owner, createdById: owner,
    } });
    await legacy({ projectId: anotherProject.id });

    expect((await service.list({ userId: owner }, project.id)).map(row => row.id).sort())
      .toEqual([owned.id, inherited.id, shared.id].sort());
    await expect(service.get({ userId: owner }, privateOther.id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await service.get({ userId: other }, privateOther.id)).id).toBe(privateOther.id);
    expect((await service.get({ userId: owner }, archived.id)).id).toBe(archived.id);

    // Owning a scheme no longer overrides a private parent owned by somebody else.
    await db.productProject.update({ where: { id: project.id }, data: { visibility: 'private' } });
    expect(await service.list({ userId: other }, project.id)).toEqual([]);
    for (const row of [privateOther, inherited, shared]) {
      await expect(service.get({ userId: other }, row.id)).rejects.toMatchObject({ statusCode: 404 });
    }
    expect((await service.list({ userId: admin, adminId: admin }, project.id)).map(row => row.id).sort())
      .toEqual([owned.id, privateOther.id, inherited.id, shared.id].sort());
  });

  it('enforces owner/admin updates and revision increments without rewriting attribution or historical content', async () => {
    const original = await legacy();
    await expect(service.update({ userId: other }, original.id, {
      revision: 1, name: 'Forbidden edit', stage: 'directions',
    })).rejects.toMatchObject({ statusCode: 403 });
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toEqual(original);

    const edited = await service.update({ userId: owner }, original.id, { revision: 1, name: 'Owner edit', stage: 'directions' });
    expect(edited).toMatchObject({ name: 'Owner edit', revision: 2, stage: 'directions', ownerId: owner, createdById: owner });
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toMatchObject({
      requirements: original.requirements, draft: original.draft, visibility: original.visibility,
    });

    await service.update({ userId: admin, adminId: admin }, original.id, {
      revision: 2, name: 'Admin edit', stage: 'directions', requirements: 'Explicitly revised', draft: { saved: true },
    });
    const saved = await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } });
    expect(saved).toMatchObject({
      name: 'Admin edit', revision: 3, stage: 'directions', ownerId: owner, createdById: owner,
      requirements: 'Explicitly revised', draft: '{"saved":true}',
    });
    await expect(service.update({ userId: owner }, original.id, { revision: 3, ownerId: other }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toEqual(saved);
  });

  it('rejects stale revisions, invalid stages, arbitrary stage changes and managed writes without changing saved content', async () => {
    const original = await legacy();
    await service.update({ userId: owner }, original.id, { revision: 1, name: 'Current saved edit' });
    const current = await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } });
    expect(current).toMatchObject({ revision: 2, stage: 'directions', draft: original.draft });
    await expect(service.update({ userId: owner }, original.id, { revision: 1, name: 'Stale edit', stage: 'directions' }))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('changed') });
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toEqual(current);
    await expect(service.update({ userId: owner }, original.id, { revision: 2, stage: 'skipped' }))
      .rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('stage') });
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toEqual(current);
    for (const stage of ['requirements', 'samples', 'configuration', 'results']) {
      await expect(service.update({ userId: owner }, original.id, { revision: 2, stage }))
        .rejects.toMatchObject({ statusCode: 409, message: 'Use the authoritative creation workspace' });
      expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toEqual(current);
    }

    const workspace = await db.creationWorkspace.create({ data: { schemeId: original.id, input: '{}', dependencyStamp: '{}' } });
    await expect(service.update({ userId: owner }, original.id, { revision: 2, name: 'Forbidden managed edit' }))
      .rejects.toMatchObject({ statusCode: 409, message: 'Use the authoritative creation workspace' });
    expect(await db.creationScheme.findUniqueOrThrow({ where: { id: original.id } })).toEqual(current);
    expect(await db.creationWorkspace.findUniqueOrThrow({ where: { schemeId: original.id } })).toEqual(workspace);
  });
});
