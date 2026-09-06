import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture({ excludeMigrations: ['20260906120000_personal_skills'] }));
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { migrateDatabaseFixture } from './databaseFixture';

const db = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
let ownerId: string;
let otherId: string;
let skillId: string;
let versionId: string;
let before: unknown;
let image: { id: string };
let originalImage: unknown;
beforeAll(async () => {
  const owner = await db.user.create({ data: { username: 'skills-pre-upgrade', password: 'not-a-login' } });
  ownerId = owner.id;
  before = owner;
  const oldImage = await db.generatedImage.create({ data: { userId: ownerId, provider: 'fixture', model: 'fixture', prompt: 'Preserve this history', imageUrl: '/uploads/old.png', lifecycle: 'kept', isPublic: false } });
  image = oldImage;
  originalImage = oldImage;
  await db.$disconnect();
  migrateDatabaseFixture(fixture, ['20260906120000_personal_skills']);
  otherId = (await db.user.create({ data: { username: 'skills-another-user', password: 'not-a-login' } })).id;
  const skill = await db.personalSkill.create({ data: { ownerId, createdById: ownerId, name: 'Historical skill' } });
  skillId = skill.id;
  const version = await db.skillVersion.create({ data: { skillId, number: 1, name: skill.name, description: '', document: '{}', createdById: ownerId } });
  versionId = version.id;
}, 60_000);
afterAll(() => db.$disconnect());

describe('additive personal Skills migration and database invariants', () => {
  it('preserves existing user/image values and adds the generated model tables without resetting history', async () => {
    expect(await db.user.findUnique({ where: { id: ownerId } })).toEqual(before);
    expect(await db.generatedImage.findUnique({ where: { id: image.id } })).toEqual(originalImage);
    expect(await db.personalPreference.count()).toBe(0);
    expect(await db.$queryRaw`PRAGMA foreign_key_check`).toEqual([]);
    const columns = await db.$queryRaw<Array<{ name: string }>>`PRAGMA table_info('PersonalSkill')`;
    expect(columns.map(row => row.name)).toEqual(['id', 'ownerId', 'createdById', 'name', 'description', 'revision', 'sourceSkillId', 'sourceVersionId', 'sourcePackageHash', 'archivedAt', 'createdAt', 'updatedAt']);
  });

  it('matches the Prisma defaults and owner/update indexes', async () => {
    const row = await db.personalSkill.findUniqueOrThrow({ where: { id: skillId } });
    expect(row).toMatchObject({ description: '', revision: 1, sourceSkillId: null, sourceVersionId: null, sourcePackageHash: null, archivedAt: null });
    expect(row.createdAt).toBeInstanceOf(Date);
    const indexes = await db.$queryRaw<Array<{ name: string }>>`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('PersonalSkill','SkillVersion','PersonalPreference')`;
    expect(indexes.map(row => row.name)).toEqual(expect.arrayContaining(['PersonalSkill_ownerId_updatedAt_idx', 'SkillVersion_skillId_number_key', 'PersonalPreference_ownerId_updatedAt_idx']));
    const preference = await db.personalPreference.create({ data: { ownerId, name: 'Explicit', rule: 'Use clear labels' } });
    expect(preference.revision).toBe(1);
  });

  it('matches every supplied scalar column, SQLite type, nullability and SQL default exactly', async () => {
    const expected: Record<string, Array<[string, string, number, string | null, number]>> = {
      PersonalSkill: [
        ['id','TEXT',1,null,1], ['ownerId','TEXT',1,null,0], ['createdById','TEXT',1,null,0],
        ['name','TEXT',1,null,0], ['description','TEXT',1,"''",0], ['revision','INTEGER',1,'1',0],
        ['sourceSkillId','TEXT',0,null,0], ['sourceVersionId','TEXT',0,null,0], ['sourcePackageHash','TEXT',0,null,0],
        ['archivedAt','DATETIME',0,null,0], ['createdAt','DATETIME',1,'CURRENT_TIMESTAMP',0], ['updatedAt','DATETIME',1,null,0],
      ],
      SkillVersion: [
        ['id','TEXT',1,null,1], ['skillId','TEXT',1,null,0], ['number','INTEGER',1,null,0],
        ['name','TEXT',1,null,0], ['description','TEXT',1,null,0], ['document','TEXT',1,null,0],
        ['createdById','TEXT',1,null,0], ['createdAt','DATETIME',1,'CURRENT_TIMESTAMP',0],
      ],
      PersonalPreference: [
        ['id','TEXT',1,null,1], ['ownerId','TEXT',1,null,0], ['name','TEXT',1,null,0],
        ['rule','TEXT',1,null,0], ['revision','INTEGER',1,'1',0],
        ['createdAt','DATETIME',1,'CURRENT_TIMESTAMP',0], ['updatedAt','DATETIME',1,null,0],
      ],
    };
    for (const [table, columns] of Object.entries(expected)) {
      const actual = await db.$queryRawUnsafe<Array<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>>(`PRAGMA table_info('${table}')`);
      expect(actual.map(row => [row.name, row.type, Number(row.notnull), row.dflt_value, Number(row.pk)])).toEqual(columns);
    }
    for (const [index, columns] of [
      ['PersonalSkill_ownerId_updatedAt_idx', ['ownerId','updatedAt']],
      ['SkillVersion_skillId_number_key', ['skillId','number']],
      ['PersonalPreference_ownerId_updatedAt_idx', ['ownerId','updatedAt']],
    ] as const) {
      const actual = await db.$queryRawUnsafe<Array<{ name: string }>>(`PRAGMA index_info('${index}')`);
      expect(actual.map(row => row.name)).toEqual(columns);
    }
  });
  it('blocks any direct update or deletion of an immutable version', async () => {
    const original = await db.skillVersion.findUniqueOrThrow({ where: { id: versionId } });
    for (const data of [{ name: 'Changed' }, { document: '{"new":true}' }, { number: 5 }, { createdById: otherId }, { skillId: randomUUID() }, { createdAt: new Date(0) }]) {
      await expect(db.skillVersion.update({ where: { id: versionId }, data })).rejects.toThrow();
    }
    await expect(db.skillVersion.delete({ where: { id: versionId } })).rejects.toThrow();
    expect(await db.skillVersion.findUnique({ where: { id: versionId } })).toEqual(original);
  });

  it('blocks INSERT OR REPLACE overwrite paths even when SQLite recursive delete triggers are off', async () => {
    await db.$executeRawUnsafe('PRAGMA recursive_triggers = OFF');
    await expect(db.$executeRaw`INSERT OR REPLACE INTO "SkillVersion" ("id","skillId","number","name","description","document","createdById") VALUES (${versionId},${skillId},1,'Replaced','','{}',${ownerId})`).rejects.toThrow();
    await expect(db.$executeRaw`INSERT OR REPLACE INTO "SkillVersion" ("id","skillId","number","name","description","document","createdById") VALUES (${randomUUID()},${skillId},1,'Replaced','','{}',${ownerId})`).rejects.toThrow();
    expect((await db.skillVersion.findUniqueOrThrow({ where: { id: versionId } })).name).toBe('Historical skill');
  });

  it('keeps skill creator, creation time, identifier and import provenance immutable while permitting ownership transfer', async () => {
    for (const data of [{ createdById: otherId }, { createdAt: new Date(0) }, { id: randomUUID() }, { sourceSkillId: randomUUID() }, { sourceVersionId: randomUUID() }, { sourcePackageHash: 'a'.repeat(64) }]) {
      await expect(db.personalSkill.update({ where: { id: skillId }, data })).rejects.toThrow();
    }
    await db.personalSkill.update({ where: { id: skillId }, data: { ownerId: otherId } });
    expect(await db.personalSkill.findUnique({ where: { id: skillId } })).toMatchObject({ ownerId: otherId, createdById: ownerId });
  });

  it('restricts all declared delete FKs, never cascades historical work and does not turn source metadata into foreign keys', async () => {
    for (const table of ['PersonalSkill', 'SkillVersion', 'PersonalPreference']) {
      const keys = await db.$queryRawUnsafe<Array<{ on_delete: string; on_update: string; from: string }>>(`PRAGMA foreign_key_list('${table}')`);
      expect(keys.length).toBe(table === 'PersonalPreference' ? 1 : 2);
      expect(keys.every(key => key.on_delete === 'RESTRICT' && key.on_update === 'CASCADE')).toBe(true);
      expect(keys.some(key => key.from.startsWith('source'))).toBe(false);
    }
    await expect(db.personalSkill.delete({ where: { id: skillId } })).rejects.toThrow();
    await expect(db.user.delete({ where: { id: otherId } })).rejects.toThrow();
    await expect(db.skillVersion.create({ data: { skillId: randomUUID(), number: 1, name: 'Orphan', description: '', document: '{}', createdById: ownerId } })).rejects.toThrow();
    await expect(db.personalPreference.create({ data: { ownerId: randomUUID(), name: 'Orphan', rule: 'Never stored' } })).rejects.toThrow();
    const independent = await db.personalSkill.create({ data: { ownerId, createdById: ownerId, name: 'Declared origin only', sourceSkillId: randomUUID(), sourceVersionId: randomUUID(), sourcePackageHash: '0'.repeat(64) } });
    expect(independent.name).toBe('Declared origin only');
    await expect(db.personalSkill.delete({ where: { id: independent.id } })).rejects.toThrow();
  });
});
