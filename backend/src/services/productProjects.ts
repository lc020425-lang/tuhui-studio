import { HttpError } from '../utils/httpError';
import { assertProjectAccess, assertRevision, ProjectAccessRecord, ProjectActor, projectReadFilter } from './projectAccess';

export interface ProjectRecord extends ProjectAccessRecord {
  id: string;
  sku: string;
  name: string;
  description: string;
  productRules: string;
  createdById: string;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}
export interface ProjectFields {
  sku: string;
  name: string;
  description: string;
  productRules: string;
  visibility: 'internal' | 'private';
}
export interface ProjectTransaction {
  productProject: {
    findMany(args: { where: ReturnType<typeof projectReadFilter> & { archivedAt: null }; skip: number; take: number; orderBy: Array<{ updatedAt?: 'desc'; id?: 'asc' }> }): Promise<ProjectRecord[]>;
    findUnique(args: { where: { id: string } }): Promise<ProjectRecord | null>;
    create(args: { data: ProjectFields & { ownerId: string; createdById: string } }): Promise<ProjectRecord>;
    updateMany(args: { where: { id: string; revision: number; ownerId: string; archivedAt: null }; data: ProjectFields & { revision: { increment: number } } }): Promise<{ count: number }>;
  };
}
export interface ProjectDatabase extends ProjectTransaction {
  $transaction<T>(work: (tx: ProjectTransaction) => Promise<T>): Promise<T>;
}

export function parseProjectFields(value: unknown): ProjectFields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Project fields are required');
  const input = value as Record<string, unknown>;
  const text = (key: string, max: number, required = false) => {
    const raw = input[key] ?? '';
    if (typeof raw !== 'string' || raw.trim().length > max || (required && !raw.trim())) {
      throw new HttpError(400, `Invalid ${key}`);
    }
    return raw.trim();
  };
  const rules = input.productRules ?? {};
  if (typeof rules !== 'object' || !rules || Array.isArray(rules) || JSON.stringify(rules).length > 20000) throw new HttpError(400, 'Invalid product rules');
  const visibility = input.visibility ?? 'internal';
  if (visibility !== 'internal' && visibility !== 'private') throw new HttpError(400, 'Invalid project visibility');
  return { sku: text('sku', 128, true), name: text('name', 200, true), description: text('description', 4000), productRules: JSON.stringify(rules), visibility };
}

async function conflicts<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); }
  catch (error) {
    // Do not reveal which user's private project owns the conflicting SKU.
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      throw new HttpError(409, 'SKU is unavailable; contact an administrator');
    }
    throw error;
  }
}

export function createProductProjectService(database: ProjectDatabase) {
  return {
    async list(actor: ProjectActor, page = 1, pageSize = 20) {
      if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new HttpError(400, 'Invalid pagination');
      const rows = await database.productProject.findMany({ where: { ...projectReadFilter(actor), archivedAt: null }, skip: (page - 1) * pageSize, take: pageSize + 1, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] });
      return { items: rows.slice(0, pageSize), page, pageSize, hasMore: rows.length > pageSize };
    },
    async get(actor: ProjectActor, id: string) {
      projectReadFilter(actor);
      const row = await database.productProject.findUnique({ where: { id } });
      assertProjectAccess(actor, row);
      return row!;
    },
    async create(actor: ProjectActor, input: unknown) {
      // Creation needs a verified User identity. Never derive an owner from a
      // matching administrator username; unified identity is a separate migration.
      if (!actor.userId) throw new HttpError(403, 'A verified member identity is required to create a project');
      const data = parseProjectFields(input);
      return conflicts(() => database.productProject.create({ data: { ...data, ownerId: actor.userId!, createdById: actor.userId! } }));
    },
    async update(actor: ProjectActor, id: string, revision: unknown, input: unknown) {
      projectReadFilter(actor);
      const data = parseProjectFields(input);
      return conflicts(() => database.$transaction(async tx => {
        const row = await tx.productProject.findUnique({ where: { id } });
        assertProjectAccess(actor, row, true);
        const expected = assertRevision(revision, row!.revision);
        const updated = await tx.productProject.updateMany({
          where: { id, revision: expected, ownerId: row!.ownerId, archivedAt: null },
          data: { ...data, revision: { increment: 1 } },
        });
        if (updated.count !== 1) throw new HttpError(409, 'Project changed; reload before saving');
        return tx.productProject.findUnique({ where: { id } });
      }));
    },
  };
}
