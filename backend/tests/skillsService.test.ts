import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
vi.hoisted(async () => { (await import('./databaseFixture')).allocateDatabaseFixture(); });
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/utils/prisma';
import { createSkillsService } from '../src/skills/service';
import { resolveVersion } from '../src/skills';
import { IdentityActor } from '../src/identity/types';
import { identityWrite } from '../src/identity/transaction';

const service = createSkillsService(prisma);
const document = () => ({
  applicability: ['Product catalogue stills'], inputRequirements: ['One approved product photograph'],
  planningMethod: ['List the required camera angles'], productPreservation: ['Keep branding and geometry unchanged'],
  generationStrategy: ['Use a plain background'], refinementStrategy: ['Fix only the selected region'],
  checklist: ['Check label spelling'], outputStructure: ['One image and a short explanation'],
});
const content = (name = 'Private recipe') => ({ name, description: 'A declarative product workflow', document: document() });
async function account(role = 'operator'): Promise<IdentityActor> {
  const user = await prisma.user.create({ data: { username: 'skills-' + randomUUID(), password: 'not-a-login', roles: { create: { role } } } });
  return { userId: user.id, tokenVersion: user.tokenVersion };
}
let owner: IdentityActor, other: IdentityActor, admin: IdentityActor, reviewer: IdentityActor;
beforeAll(async () => { owner = await account(); other = await account(); admin = await account('admin'); reviewer = await account('reviewer'); });
afterAll(() => prisma.$disconnect());

describe('personal Skills transactional boundary', () => {
  it('creates a UUID skill and immutable first content snapshot owned by the authenticated account', async () => {
    const skill = await service.create(owner, content());
    expect(skill).toMatchObject({ ownerId: owner.userId, createdById: owner.userId, revision: 1, sourceSkillId: null });
    expect(skill.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(skill.currentVersion).toMatchObject({ skillId: skill.id, number: 1, createdById: owner.userId, ...content() });
    expect(skill.currentVersion.id).not.toBe(skill.id);
  });

  it('denies other users and reviewers uniformly for detail, version, export and resolver, even with forged actor role flags', async () => {
    const skill = await service.create(owner, content());
    for (const actor of [other, reviewer, { ...other, isAdmin: true, roles: ['admin'] }]) {
      await expect(service.get(actor, skill.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.versions(actor, skill.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.getVersion(actor, skill.id, skill.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.exportSkill(actor, skill.id, skill.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.resolveVersion(actor, skill.id, skill.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.update(actor, skill.id, { revision: 1, ...content('Stolen') })).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.archive(actor, skill.id, { revision: 1 })).rejects.toMatchObject({ statusCode: 404 });
    }
    expect((await service.get(admin, skill.id)).id).toBe(skill.id);
    expect((await service.resolveVersion(admin, skill.id, skill.currentVersion.id)).id).toBe(skill.currentVersion.id);
  });

  it('CAS appends a full snapshot, keeps old content, and rejects stale edits without creating a version', async () => {
    const skill = await service.create(owner, content());
    const next = await service.update(admin, skill.id, { revision: 1, ...content('Admin edit') });
    expect(next.revision).toBe(2);
    expect(next.currentVersion).toMatchObject({ number: 2, name: 'Admin edit', createdById: admin.userId });
    expect(next.createdById).toBe(owner.userId);
    expect((await service.getVersion(owner, skill.id, skill.currentVersion.id)).name).toBe('Private recipe');
    await expect(service.update(owner, skill.id, { revision: 1, ...content('Lost edit') })).rejects.toMatchObject({ statusCode: 409 });
    const versions = await service.versions(owner, skill.id, { page: 1, pageSize: 1 });
    expect(versions).toMatchObject({ page: 1, pageSize: 1, hasMore: true });
    expect(versions.items.map(row => row.number)).toEqual([2]);
    expect((await service.versions(owner, skill.id, { page: 2, pageSize: 1 })).items.map(row => row.number)).toEqual([1]);
    expect(await prisma.skillVersion.count({ where: { skillId: skill.id } })).toBe(2);
  });

  it('serializes competing revisions across separate SQLite clients: one winner, one conflict, no duplicate or skipped version', async () => {
    const skill = await service.create(owner, content());
    const second = new PrismaClient();
    try {
      const results = await Promise.allSettled([
        service.update(owner, skill.id, { revision: 1, ...content('First contender') }),
        createSkillsService(second).update(owner, skill.id, { revision: 1, ...content('Second contender') }),
      ]);
      expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find(row => row.status === 'rejected');
      expect(failed && failed.status === 'rejected' ? failed.reason : undefined).toMatchObject({ statusCode: 409 });
      expect((await service.get(owner, skill.id)).revision).toBe(2);
      expect((await service.versions(owner, skill.id)).items.map(row => row.number)).toEqual([2, 1]);
    } finally { await second.$disconnect(); }
  });

  it('serializes a racing edit/archive so a losing CAS never leaves content or metadata partially updated', async () => {
    const skill = await service.create(owner, content());
    const second = new PrismaClient();
    try {
      const results = await Promise.allSettled([
        service.update(owner, skill.id, { revision: 1, ...content('Concurrent content') }),
        createSkillsService(second).archive(owner, skill.id, { revision: 1 }),
      ]);
      expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1);
      const failure = results.find(row => row.status === 'rejected');
      expect(failure && failure.status === 'rejected' ? failure.reason : undefined).toMatchObject({ statusCode: 409 });
      const after = await service.get(owner, skill.id);
      expect(after.revision).toBe(2);
      const versions = await service.versions(owner, skill.id);
      if (after.archivedAt) {
        expect(after.name).toBe('Private recipe'); expect(versions.items.map(row => row.number)).toEqual([1]);
      } else {
        expect(after.name).toBe('Concurrent content'); expect(versions.items.map(row => row.number)).toEqual([2, 1]);
      }
    } finally { await second.$disconnect(); }
  });
  it('exports selected content and imports independent copies with declared origin/digest but no original updates or live sharing', async () => {
    const original = await service.create(owner, content());
    await service.update(owner, original.id, { revision: 1, ...content('New original content') });
    const packageV1 = await service.exportSkill(owner, original.id, original.currentVersion.id);
    expect(packageV1).toMatchObject({ format: 'personal-skill', schemaVersion: 1, source: { skillId: original.id, versionId: original.currentVersion.id, versionNumber: 1 }, skill: content() });
    expect(packageV1.digest).toMatch(/^[a-f0-9]{64}$/);
    const copy = await service.importSkill(other, packageV1);
    expect(copy).toMatchObject({ ownerId: other.userId, createdById: other.userId, revision: 1, sourceSkillId: original.id, sourceVersionId: original.currentVersion.id, sourcePackageHash: packageV1.digest });
    expect(copy.id).not.toBe(original.id);
    expect(copy.currentVersion.id).not.toBe(original.currentVersion.id);
    expect(copy.currentVersion.name).toBe('Private recipe');
    const copy2 = await service.importSkill(other, packageV1);
    expect(copy2.id).not.toBe(copy.id);
    await service.update(other, copy.id, { revision: 1, ...content('Independent edit') });
    expect((await service.get(owner, original.id)).name).toBe('New original content');
    expect((await service.get(other, copy2.id)).name).toBe('Private recipe');
    await expect(service.get(owner, copy.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.get(other, original.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('rejects a mismatched version/skill pair and provides a deeply immutable resolver snapshot without executing anything', async () => {
    const skill = await service.create(owner, content());
    const different = await service.create(owner, content('Other skill'));
    await expect(service.getVersion(owner, skill.id, different.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.exportSkill(owner, skill.id, different.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.resolveVersion(owner, skill.id, different.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
    const snapshot = await resolveVersion(owner, skill.id, skill.currentVersion.id);
    expect(snapshot).toMatchObject({ id: skill.currentVersion.id, skillId: skill.id, number: 1, document: document() });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.document)).toBe(true);
    expect(Object.isFrozen(snapshot.document.checklist)).toBe(true);
    await service.update(owner, skill.id, { revision: 1, ...content('Later edit') });
    expect(snapshot.name).toBe('Private recipe');
  });

  it('refuses malformed persisted version metadata instead of returning an invalid planning snapshot', async () => {
    const skill = await prisma.personalSkill.create({ data: { ownerId: owner.userId, createdById: owner.userId, name: 'Invalid metadata' } });
    const version = await prisma.skillVersion.create({ data: { skillId: skill.id, number: 0, name: skill.name, description: '', document: JSON.stringify(document()), createdById: owner.userId } });
    await expect(service.resolveVersion(owner, skill.id, version.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.getVersion(owner, skill.id, version.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.exportSkill(owner, skill.id, version.id)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('archives rather than deletes, blocks resolution/edits, retains authorized history/export and restores with CAS', async () => {
    const actor = await account();
    const skill = await service.create(actor, content());
    const archived = await service.archive(actor, skill.id, { revision: 1 });
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(archived.revision).toBe(2);
    expect((await service.list(actor)).items).toEqual([]);
    expect((await service.list(actor, { archived: 'only' })).items.map(row => row.id)).toEqual([skill.id]);
    await expect(service.resolveVersion(actor, skill.id, skill.currentVersion.id)).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.update(actor, skill.id, { revision: 2, ...content() })).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.restore(actor, skill.id, { revision: 1 })).rejects.toMatchObject({ statusCode: 409 });
    expect((await service.get(actor, skill.id)).archivedAt).not.toBeNull();
    expect((await service.exportSkill(actor, skill.id)).skill.name).toBe('Private recipe');
    const restored = await service.restore(actor, skill.id, { revision: 2 });
    expect(restored).toMatchObject({ revision: 3, archivedAt: null });
    const next = await service.update(actor, skill.id, { revision: 3, ...content('Restored edit') });
    expect(next).toMatchObject({ revision: 4, currentVersion: { number: 2 } });
  });

  it('honors central handoff ownership immediately without rewriting immutable creators or content versions', async () => {
    const skill = await service.create(owner, content());
    // Main owns the centralized handoff API. Simulate its atomic ownership-only
    // write here; this test verifies the Skills consumer boundary, not that API.
    await identityWrite(prisma, tx => tx.personalSkill.update({ where: { id: skill.id }, data: { ownerId: other.userId, revision: { increment: 1 } } }));
    const moved = await service.get(other, skill.id);
    expect(moved).toMatchObject({ ownerId: other.userId, createdById: owner.userId, revision: 2, currentVersion: { id: skill.currentVersion.id, createdById: owner.userId } });
    await expect(service.get(owner, skill.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.resolveVersion(owner, skill.id, skill.currentVersion.id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await service.resolveVersion(other, skill.id, skill.currentVersion.id)).id).toBe(skill.currentVersion.id);
    await expect(service.update(other, skill.id, { revision: 1, ...content() })).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.update(admin, skill.id, { revision: 2, ...content(), ownerId: owner.userId })).rejects.toMatchObject({ statusCode: 400 });
  });
  it('reauthorizes revoked sessions and current roles at the service boundary, not from caller claims', async () => {
    const user = await account();
    const skill = await service.create(user, content());
    await prisma.user.update({ where: { id: user.userId }, data: { tokenVersion: { increment: 1 } } });
    await expect(service.update(user, skill.id, { revision: 1, ...content() })).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.get(user, skill.id)).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.resolveVersion(user, skill.id, skill.currentVersion.id)).rejects.toMatchObject({ statusCode: 401 });
    const temporaryAdmin = await account('admin');
    await prisma.userRole.delete({ where: { userId_role: { userId: temporaryAdmin.userId, role: 'admin' } } });
    await expect(service.update(temporaryAdmin, skill.id, { revision: 1, ...content() })).rejects.toMatchObject({ statusCode: 404 });
    const disabled = await account();
    await prisma.user.update({ where: { id: disabled.userId }, data: { isActive: false } });
    await expect(service.create(disabled, content())).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.createPreference(disabled, { name: 'No write', rule: 'Explicit', confirmed: true })).rejects.toMatchObject({ statusCode: 401 });
  });

  it('checks authorization after acquiring the SQLite writer when account revocation wins the lock race', async () => {
    const user = await account();
    const skill = await service.create(user, content());
    const second = new PrismaClient();
    let release!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const revocation = identityWrite(prisma, async tx => {
      await tx.user.update({ where: { id: user.userId }, data: { tokenVersion: { increment: 1 } } });
      locked();
      await gate;
    });
    try {
      await ready;
      const pending = createSkillsService(second).update(user, skill.id, { revision: 1, ...content('Must not commit') });
      // Attach the rejection handler before releasing the writer.
      const assertion = expect(pending).rejects.toMatchObject({ statusCode: 401 });
      release();
      await revocation;
      await assertion;
      expect((await prisma.personalSkill.findUniqueOrThrow({ where: { id: skill.id } })).revision).toBe(1);
    } finally { release(); await revocation; await second.$disconnect(); }
  });
});

describe('explicitly saved personal preferences', () => {
  it('requires literal confirmation for create and edit; never derives preferences from Skill edits', async () => {
    const user = await account();
    for (const confirmed of [undefined, false, 'true', 1]) {
      await expect(service.createPreference(user, { name: 'Background', rule: 'White background', ...(confirmed === undefined ? {} : { confirmed }) })).rejects.toMatchObject({ statusCode: 400 });
    }
    await service.create(user, content());
    expect((await service.listPreferences(user)).items).toEqual([]);
    const preference = await service.createPreference(user, { name: 'Background', rule: 'White background', confirmed: true });
    await expect(service.updatePreference(user, preference.id, { revision: 1, name: 'Background', rule: 'Grey background' })).rejects.toMatchObject({ statusCode: 400 });
    const changed = await service.updatePreference(user, preference.id, { revision: 1, name: 'Background', rule: 'Grey background', confirmed: true });
    expect(changed).toMatchObject({ ownerId: user.userId, revision: 2, rule: 'Grey background' });
    await expect(service.updatePreference(user, preference.id, { revision: 1, name: 'Old tab', rule: 'Wrong', confirmed: true })).rejects.toMatchObject({ statusCode: 409 });
    await expect(service.deletePreference(user, preference.id, { revision: 1 })).rejects.toMatchObject({ statusCode: 409 });
    await service.deletePreference(user, preference.id, { revision: 2 });
    await expect(service.getPreference(user, preference.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('still lets the owner delete a preference at the maximum revision, without overflowing any counter', async () => {
    const user = await account();
    const preference = await service.createPreference(user, { name: 'Long lived', rule: 'Explicit rule', confirmed: true });
    await prisma.personalPreference.update({ where: { id: preference.id }, data: { revision: 2_147_483_647 } });
    await expect(service.updatePreference(user, preference.id, { revision: 2_147_483_647, name: 'Overflow', rule: 'Not saved', confirmed: true })).rejects.toMatchObject({ statusCode: 409 });
    await service.deletePreference(user, preference.id, { revision: 2_147_483_647 });
    expect(await prisma.personalPreference.findUnique({ where: { id: preference.id } })).toBeNull();
  });
  it('does not extrapolate Skills admin/reviewer access to preferences, including pagination and writes', async () => {
    const user = await account();
    const stranger = await account();
    const privateAdmin = await account('admin');
    const preference = await service.createPreference(user, { name: 'Private preference', rule: 'Private detail', confirmed: true });
    for (const actor of [stranger, privateAdmin, reviewer]) {
      expect((await service.listPreferences(actor)).items).toEqual([]);
      await expect(service.getPreference(actor, preference.id)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.updatePreference(actor, preference.id, { revision: 1, name: 'Stolen', rule: 'Stolen', confirmed: true })).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.deletePreference(actor, preference.id, { revision: 1 })).rejects.toMatchObject({ statusCode: 404 });
    }
    expect((await service.getPreference(user, preference.id)).rule).toBe('Private detail');
  });
});
