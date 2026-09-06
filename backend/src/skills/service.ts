import { PersonalPreference, PersonalSkill, Prisma, PrismaClient, SkillVersion } from '@prisma/client';
import { IdentityActor } from '../identity/types';
import { identityWrite, requireCurrentAccount } from '../identity/transaction';
import { HttpError } from '../utils/httpError';
import { Page, Pagination, SkillContent, SkillPackage, SkillSnapshot } from './types';
import { makePackage, pagination, parseContent, parseEdit, parsePackage, parsePreference, parseRevision, positiveInteger, skillId, skillListOptions } from './validation';

type Tx = Prisma.TransactionClient;
type Account = Awaited<ReturnType<typeof requireCurrentAccount>>;
export type SkillDetail = PersonalSkill & { currentVersion: SkillSnapshot };
const MAX_REVISION = 2_147_483_647;
const missing = () => new HttpError(404, 'Skill not found');
const conflict = () => new HttpError(409, 'Revision conflict; reload before saving');

function skillScope(account: Account): Prisma.PersonalSkillWhereInput {
  return account.roles.some(row => row.role === 'admin') ? {} : { ownerId: account.id };
}
function page<T>(rows: T[], options: Pagination): Page<T> {
  return { items: rows.slice(0, options.pageSize), ...options, hasMore: rows.length > options.pageSize };
}
function window(options: Pagination) {
  return { skip: (options.page - 1) * options.pageSize, take: options.pageSize + 1 };
}
function assertRevision(actual: number, expected: number, advancing = true): void {
  if (actual !== expected || (advancing && actual >= MAX_REVISION)) throw conflict();
}
function snapshot(version: SkillVersion): SkillSnapshot {
  try {
    skillId(version.id); skillId(version.skillId); positiveInteger(version.number, 'versionNumber');
    const content = parseContent({ name: version.name, description: version.description, document: JSON.parse(version.document) });
    return Object.freeze({ id: version.id, skillId: version.skillId, number: version.number,
      ...content, createdById: version.createdById, createdAt: version.createdAt.toISOString() });
  } catch {
    // Never export or resolve historical content that does not pass today's v1
    // declaration validator, including rows inserted outside this service.
    throw new HttpError(409, 'Stored Skill version is not a valid version-one declaration');
  }
}
async function authorizedSkill(tx: Tx, account: Account, id: string): Promise<PersonalSkill> {
  const skill = await tx.personalSkill.findFirst({ where: { id, ...skillScope(account) } });
  if (!skill) throw missing();
  return skill;
}
async function currentVersion(tx: Tx, id: string): Promise<SkillVersion> {
  const version = await tx.skillVersion.findFirst({ where: { skillId: id }, orderBy: { number: 'desc' } });
  if (!version) throw new HttpError(409, 'Skill has no content version');
  return version;
}
async function selectedVersion(tx: Tx, id: string, versionId?: string): Promise<SkillVersion> {
  if (versionId === undefined) return currentVersion(tx, id);
  const version = await tx.skillVersion.findFirst({ where: { id: versionId, skillId: id } });
  if (!version) throw missing();
  return version;
}
async function detail(tx: Tx, skill: PersonalSkill): Promise<SkillDetail> {
  return { ...skill, currentVersion: snapshot(await currentVersion(tx, skill.id)) };
}
async function insertSkill(tx: Tx, account: Account, content: SkillContent, source?: SkillPackage): Promise<SkillDetail> {
  const skill = await tx.personalSkill.create({ data: {
    ownerId: account.id, createdById: account.id, name: content.name, description: content.description,
    ...(source ? { sourceSkillId: source.source.skillId, sourceVersionId: source.source.versionId, sourcePackageHash: source.digest } : {}),
  } });
  const version = await tx.skillVersion.create({ data: { skillId: skill.id, number: 1,
    name: content.name, description: content.description, document: JSON.stringify(content.document), createdById: account.id } });
  return { ...skill, currentVersion: snapshot(version) };
}
async function authorizedPreference(tx: Tx, account: Account, id: string): Promise<PersonalPreference> {
  // Deliberately no administrator override: section 10 only grants that for Skills.
  const preference = await tx.personalPreference.findFirst({ where: { id, ownerId: account.id } });
  if (!preference) throw new HttpError(404, 'Preference not found');
  return preference;
}

/** All callers must pass an authenticated IdentityActor, never client role/owner
 * claims. Recheck the current database session/roles inside every transaction. */
export function createSkillsService(db: PrismaClient) {
  function read<T>(actor: IdentityActor, work: (tx: Tx, account: Account) => Promise<T>): Promise<T> {
    return db.$transaction(async tx => work(tx, await requireCurrentAccount(tx, actor)));
  }
  function write<T>(actor: IdentityActor, work: (tx: Tx, account: Account) => Promise<T>): Promise<T> {
    return identityWrite(db, async tx => work(tx, await requireCurrentAccount(tx, actor)));
  }
  async function lifecycle(actor: IdentityActor, id: string, value: unknown, archive: boolean) {
    skillId(id); const revision = parseRevision(value);
    return write(actor, async (tx, account) => {
      const skill = await authorizedSkill(tx, account, id);
      assertRevision(skill.revision, revision);
      if ((skill.archivedAt !== null) === archive) throw new HttpError(409, archive ? 'Skill is already archived' : 'Skill is not archived');
      const changed = await tx.personalSkill.updateMany({ where: { id, revision, ...skillScope(account) },
        data: { revision: { increment: 1 }, archivedAt: archive ? new Date() : null } });
      if (changed.count !== 1) throw conflict();
      return detail(tx, await authorizedSkill(tx, account, id));
    });
  }
  return {
    async list(actor: IdentityActor, value: unknown = {}): Promise<Page<PersonalSkill>> {
      const { archived, ...options } = skillListOptions(value);
      return read(actor, async (tx, account) => {
        const rows = await tx.personalSkill.findMany({ where: { ...skillScope(account),
          ...(archived === 'exclude' ? { archivedAt: null } : archived === 'only' ? { archivedAt: { not: null } } : {}) },
          orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], ...window(options) });
        return page(rows, options);
      });
    },
    async create(actor: IdentityActor, value: unknown): Promise<SkillDetail> {
      const content = parseContent(value);
      return write(actor, (tx, account) => insertSkill(tx, account, content));
    },
    async get(actor: IdentityActor, id: string): Promise<SkillDetail> {
      skillId(id);
      return read(actor, async (tx, account) => detail(tx, await authorizedSkill(tx, account, id)));
    },
    async update(actor: IdentityActor, id: string, value: unknown): Promise<SkillDetail> {
      skillId(id); const { revision, ...content } = parseEdit(value);
      return write(actor, async (tx, account) => {
        const skill = await authorizedSkill(tx, account, id);
        assertRevision(skill.revision, revision);
        if (skill.archivedAt) throw new HttpError(409, 'Restore the archived Skill before editing');
        const previous = await currentVersion(tx, id);
        if (previous.number >= MAX_REVISION) throw new HttpError(409, 'Skill version limit reached');
        const changed = await tx.personalSkill.updateMany({ where: { id, revision, archivedAt: null, ...skillScope(account) },
          data: { name: content.name, description: content.description, revision: { increment: 1 } } });
        if (changed.count !== 1) throw conflict();
        const version = await tx.skillVersion.create({ data: { skillId: id, number: previous.number + 1,
          name: content.name, description: content.description, document: JSON.stringify(content.document), createdById: account.id } });
        return { ...await authorizedSkill(tx, account, id), currentVersion: snapshot(version) };
      });
    },
    archive: (actor: IdentityActor, id: string, value: unknown) => lifecycle(actor, id, value, true),
    restore: (actor: IdentityActor, id: string, value: unknown) => lifecycle(actor, id, value, false),
    async versions(actor: IdentityActor, id: string, value: unknown = {}): Promise<Page<SkillSnapshot>> {
      skillId(id); const options = pagination(value);
      return read(actor, async (tx, account) => {
        await authorizedSkill(tx, account, id);
        const rows = await tx.skillVersion.findMany({ where: { skillId: id }, orderBy: { number: 'desc' }, ...window(options) });
        const result = page(rows, options);
        return { ...result, items: result.items.map(snapshot) };
      });
    },
    async getVersion(actor: IdentityActor, id: string, versionId: string): Promise<SkillSnapshot> {
      skillId(id); skillId(versionId);
      return read(actor, async (tx, account) => {
        await authorizedSkill(tx, account, id);
        return snapshot(await selectedVersion(tx, id, versionId));
      });
    },
    async exportSkill(actor: IdentityActor, id: string, versionId?: string): Promise<SkillPackage> {
      skillId(id); if (versionId !== undefined) skillId(versionId);
      return read(actor, async (tx, account) => {
        await authorizedSkill(tx, account, id);
        const version = snapshot(await selectedVersion(tx, id, versionId));
        return makePackage({ skillId: id, versionId: version.id, versionNumber: version.number },
          { name: version.name, description: version.description, document: version.document });
      });
    },
    async importSkill(actor: IdentityActor, value: unknown): Promise<SkillDetail> {
      const imported = parsePackage(value);
      // Origin is self-declared metadata, not a live FK, lookup or sharing grant.
      // Repeated imports intentionally create different local UUIDs/version ones.
      return write(actor, (tx, account) => insertSkill(tx, account, imported.skill, imported));
    },
    async resolveVersion(actor: IdentityActor, id: string, versionId: string): Promise<SkillSnapshot> {
      skillId(id); skillId(versionId);
      return read(actor, async (tx, account) => {
        const skill = await authorizedSkill(tx, account, id);
        if (skill.archivedAt) throw new HttpError(409, 'Archived Skills cannot be used for planning');
        return snapshot(await selectedVersion(tx, id, versionId));
      });
    },
    async listPreferences(actor: IdentityActor, value: unknown = {}): Promise<Page<PersonalPreference>> {
      const options = pagination(value);
      return read(actor, async (tx, account) => page(await tx.personalPreference.findMany({ where: { ownerId: account.id },
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], ...window(options) }), options));
    },
    async createPreference(actor: IdentityActor, value: unknown): Promise<PersonalPreference> {
      const { name, rule } = parsePreference(value);
      return write(actor, (tx, account) => tx.personalPreference.create({ data: { ownerId: account.id, name, rule } }));
    },
    async getPreference(actor: IdentityActor, id: string): Promise<PersonalPreference> {
      skillId(id);
      return read(actor, (tx, account) => authorizedPreference(tx, account, id));
    },
    async updatePreference(actor: IdentityActor, id: string, value: unknown): Promise<PersonalPreference> {
      skillId(id); const { revision, name, rule } = parsePreference(value, true);
      return write(actor, async (tx, account) => {
        const preference = await authorizedPreference(tx, account, id);
        assertRevision(preference.revision, revision!);
        const changed = await tx.personalPreference.updateMany({ where: { id, ownerId: account.id, revision },
          data: { name, rule, revision: { increment: 1 } } });
        if (changed.count !== 1) throw conflict();
        return authorizedPreference(tx, account, id);
      });
    },
    async deletePreference(actor: IdentityActor, id: string, value: unknown): Promise<void> {
      skillId(id); const revision = parseRevision(value);
      return write(actor, async (tx, account) => {
        const preference = await authorizedPreference(tx, account, id);
        assertRevision(preference.revision, revision, false);
        const deleted = await tx.personalPreference.deleteMany({ where: { id, ownerId: account.id, revision } });
        if (deleted.count !== 1) throw conflict();
      });
    },
  };
}
export type SkillsService = ReturnType<typeof createSkillsService>;
