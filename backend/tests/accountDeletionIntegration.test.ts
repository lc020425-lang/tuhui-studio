import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  db: undefined as any,
  failUserDelete: undefined as Error | undefined,
  transactionOptions: [] as any[],
  remove: vi.fn(),
}));

// Route all service access to the runner's generated test client. In particular,
// never import the application's default client or load its DATABASE_URL/.env.
vi.mock('../src/utils/prisma', () => ({
  prisma: new Proxy({}, {
    get(_target, property) {
      if (!fixture.db) throw new Error('Account deletion fixture is not initialized');
      if (property === '$transaction') {
        return (work: (tx: any) => Promise<unknown>, options: any) => {
          fixture.transactionOptions.push(options);
          return fixture.db.$transaction((tx: any) => work(new Proxy(tx, {
            get(target, key) {
              if (key === 'user') return new Proxy(target.user, {
                get(users, operation) {
                  if (operation === 'delete') return (args: any) => {
                    if (fixture.failUserDelete) throw fixture.failUserDelete;
                    return users.delete(args);
                  };
                  const value = Reflect.get(users, operation);
                  return typeof value === 'function' ? value.bind(users) : value;
                },
              });
              const value = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          })), options);
        };
      }
      const value = Reflect.get(fixture.db, property);
      return typeof value === 'function' ? value.bind(fixture.db) : value;
    },
  }),
}));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/services/videoStorage', () => ({
  getVideoStorage: () => ({ remove: fixture.remove }),
  resolveVideoStorageDirectory: async (directory: string) => directory,
}));

const directory = process.env.PROJECT_INTEGRATION_DIR;

describe.skipIf(!directory)('account deletion with real isolated SQLite foreign keys and transactions', () => {
  let db: any;
  let deleteAccount: (userId: string, transferToUserId?: string) => Promise<any>;
  let AccountTransferRequiredError: any;
  let source: any;
  let recipient: any;
  let other: any;
  let inactive: any;
  let projects: any[];
  let schemes: any[];
  let images: any[];

  beforeAll(async () => {
    const require = createRequire(import.meta.url);
    const { fixtureDirectory, fixtureEntry } = require('./fixture-path.cjs');
    const root = fixtureDirectory(directory!);
    fixtureEntry(root, 'client');
    const database = fixtureEntry(root, 'platform-integration.db');
    const { PrismaClient } = require(path.join(root, 'client'));
    db = new PrismaClient({ datasources: { db: { url: `file:${database.replaceAll('\\', '/')}` } } });
    fixture.db = db;
    const service = await import('../src/services/accountDeletion');
    deleteAccount = service.deleteAccount;
    AccountTransferRequiredError = (service as any).AccountTransferRequiredError;
  });

  afterAll(async () => {
    await db?.$disconnect();
    fixture.db = undefined;
  });

  beforeEach(async () => {
    fixture.failUserDelete = undefined;
    fixture.transactionOptions = [];
    fixture.remove.mockReset().mockResolvedValue(true);
    const suffix = randomUUID();
    const createUser = (label: string, isActive = true) => db.user.create({
      data: { username: `account-delete-${label}-${suffix}`, password: 'non-login-test-fixture', isActive },
    });
    source = await createUser('source');
    recipient = await createUser('recipient');
    other = await createUser('other');
    inactive = await createUser('inactive', false);
    const platform = await db.commercePlatform.create({ data: { name: `account-delete-${suffix}` } });

    // The third row covers both references at once: its revision must increase
    // once, not twice. Archived rows must transfer just like active records.
    const references = [
      { ownerId: source.id, createdById: other.id, archivedAt: null },
      { ownerId: other.id, createdById: source.id, archivedAt: new Date('2026-01-01T00:00:00Z') },
      { ownerId: source.id, createdById: source.id, archivedAt: new Date('2026-01-02T00:00:00Z') },
      { ownerId: other.id, createdById: other.id, archivedAt: null },
    ];
    projects = [];
    schemes = [];
    for (const [index, refs] of references.entries()) {
      const project = await db.productProject.create({
        data: { sku: `DELETE-${suffix}-${index}`, name: `Project ${index}`, visibility: 'private', revision: index + 3, ...refs },
      });
      projects.push(project);
      schemes.push(await db.creationScheme.create({
        data: { projectId: project.id, platformId: platform.id, name: `Scheme ${index}`, visibility: 'private', revision: index + 7, ...refs },
      }));
    }
    images = [];
    for (const [index, user] of [source, other].entries()) images.push(await db.generatedImage.create({
      data: {
        userId: user.id, prompt: `Retained fixture ${index}`, provider: 'fixture', model: 'fixture',
        imageUrl: `/uploads/account-delete-${suffix}-${index}.png`, status: 'completed', lifecycle: 'kept',
      },
    }));
  });

  async function snapshot() {
    return {
      users: await db.user.findMany({ where: { id: { in: [source.id, recipient.id, other.id, inactive.id] } }, orderBy: { id: 'asc' } }),
      projects: await db.productProject.findMany({ where: { id: { in: projects.map(row => row.id) } }, orderBy: { id: 'asc' } }),
      schemes: await db.creationScheme.findMany({ where: { id: { in: schemes.map(row => row.id) } }, orderBy: { id: 'asc' } }),
      images: await db.generatedImage.findMany({ where: { id: { in: images.map(row => row.id) } }, orderBy: { id: 'asc' } }),
      cleanup: await db.siteConfig.findMany({ where: { key: `__account_video_cleanup:${source.id}` } }),
    };
  }

  it('enforces real Restrict foreign keys and reports reference counts without a recipient', async () => {
    const before = await snapshot();
    await expect(db.user.delete({ where: { id: source.id } })).rejects.toMatchObject({ code: 'P2003' });
    let failure: any;
    try { await deleteAccount(source.id); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(AccountTransferRequiredError);
    expect(failure).toMatchObject({ statusCode: 409, references: { projects: 3, schemes: 3 } });
    expect(await snapshot()).toEqual(before);
    expect(fixture.remove).not.toHaveBeenCalled();
  });

  it('retains real dispatch and human review rows through account deletion; unresolved work blocks it', async () => {
    const taskId = images[0].id;
    const revision = randomUUID().replace(/-/g, '').repeat(2);
    await db.generationChannelSnapshot.create({ data: { revision, keyId: 'test', ciphertext: 'fixture' } });
    await db.paidImageDispatch.create({ data: { taskId, requestHash: 'a'.repeat(64), channelRevision: revision, requestId: randomUUID(), state: 'unknown' } });
    const before = await snapshot();
    await expect(deleteAccount(source.id, recipient.id)).rejects.toMatchObject({statusCode: 409});
    expect(await snapshot()).toEqual(before);
    const review = await db.paidImageReview.create({ data: { taskId, adminId: 'fixture', decision: 'confirmed_no_charge', evidence: 'fixture billing records verified' } });
    await db.generatedImage.update({ where:{id:taskId}, data:{status:'failed'} });
    await deleteAccount(source.id, recipient.id);
    expect(await db.paidImageReview.findUnique({where:{taskId}})).toEqual(review);
    expect((await db.paidImageDispatch.findUnique({where:{taskId}})).state).toBe('unknown');
    expect((await db.generatedImage.findUnique({where:{id:taskId}})).userId).toBeNull();
  });

  it('transfers all owner and creator references atomically while retaining records and images', async () => {
    const result = await deleteAccount(source.id, recipient.id);
    expect(result).toMatchObject({ success: true, retainedImages: 1 });
    expect(await db.user.findUnique({ where: { id: source.id } })).toBeNull();
    for (const [model, originalRows] of [['productProject', projects], ['creationScheme', schemes]] as const) {
      for (const original of originalRows) {
        const affected = original.ownerId === source.id || original.createdById === source.id;
        const saved = await db[model].findUnique({ where: { id: original.id } });
        expect(saved).toMatchObject({
          ownerId: original.ownerId === source.id ? recipient.id : original.ownerId,
          createdById: original.createdById === source.id ? recipient.id : original.createdById,
          revision: original.revision + Number(affected),
          archivedAt: original.archivedAt,
        });
        if (!affected) expect(saved).toEqual(original);
      }
    }
    expect(await db.generatedImage.findUnique({ where: { id: images[0].id } })).toEqual({ ...images[0], userId: null });
    expect(await db.generatedImage.findUnique({ where: { id: images[1].id } })).toEqual(images[1]);
    expect(await db.siteConfig.findMany({ where: { key: `__account_video_cleanup:${source.id}` } })).toEqual([]);
    expect(fixture.transactionOptions).toContainEqual(expect.objectContaining({ isolationLevel: 'Serializable' }));
  });

  it.each(['self', 'missing', 'inactive'] as const)('rejects %s recipient without modifying any account or reference', async kind => {
    const before = await snapshot();
    const targetId = kind === 'self' ? source.id : kind === 'missing' ? randomUUID() : inactive.id;
    let failure: any;
    try { await deleteAccount(source.id, targetId); } catch (error) { failure = error; }
    expect(failure).toBeDefined();
    expect(failure.statusCode).toBeGreaterThanOrEqual(400);
    expect(failure.statusCode).toBeLessThan(500);
    expect(await snapshot()).toEqual(before);
    expect(fixture.remove).not.toHaveBeenCalled();
  });

  it('rolls back all transfers, revisions and cleanup writes if deleting the user fails', async () => {
    const before = await snapshot();
    const injected = new Error('Injected user deletion failure after transfer');
    fixture.failUserDelete = injected;
    await expect(deleteAccount(source.id, recipient.id)).rejects.toBe(injected);
    expect(await snapshot()).toEqual(before);
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.transactionOptions).toContainEqual(expect.objectContaining({ isolationLevel: 'Serializable' }));
  });
});
