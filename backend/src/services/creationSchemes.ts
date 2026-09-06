import type { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { assertProjectAccess, assertRevision, assertSchemeAccess, type ProjectActor, schemeReadFilter } from './projectAccess';
import { CREATION_STAGES, type CreationStage } from './creationWorkflow';

// Retained for app callers; this is the real generated client, not a permissive mock interface.
export type SchemeDatabase = PrismaClient;

// Deliberately never load legacy content or authoritative inputs/snapshots for metadata routes.
const schemeSelect = {
  id: true, projectId: true, platformId: true, name: true, ownerId: true, createdById: true,
  visibility: true, stage: true, revision: true, archivedAt: true, createdAt: true, updatedAt: true,
  project: { select: { ownerId: true, visibility: true, archivedAt: true } },
  workspace: { select: { schemeId: true, stage: true } },
} satisfies Prisma.CreationSchemeSelect;
export type SchemeRecord = Prisma.CreationSchemeGetPayload<{ select: typeof schemeSelect }>;

const MUTABLE_FIELDS = ['name', 'visibility', 'stage', 'requirements', 'draft'] as const;
const WORKSPACE_CONFLICT = 'Use the authoritative creation workspace';
const MAX_DRAFT_BYTES = 100_000;
const MAX_DRAFT_DEPTH = 32;
const MAX_DRAFT_VALUES = 10_000;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isObject(value) || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new HttpError(400, 'Unsupported scheme request fields');
  }
  return value;
}

function uuid(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, `Invalid ${label} UUID`);
  }
  return value;
}

function text(value: unknown, label: string, max: number, required = false): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new HttpError(400, `Invalid ${label}`);
  }
  return value.trim();
}

function visibility(value: unknown): 'inherit' | 'internal' | 'private' {
  if (value === undefined) return 'inherit';
  if (value !== 'inherit' && value !== 'internal' && value !== 'private') {
    throw new HttpError(400, 'Invalid scheme visibility');
  }
  return value;
}

function stage(value: unknown): CreationStage {
  if (typeof value !== 'string' || !CREATION_STAGES.includes(value as CreationStage)) {
    throw new HttpError(400, 'Invalid workflow stage');
  }
  return value as CreationStage;
}

function jsonObject(value: unknown): string {
  if (!isObject(value)) throw new HttpError(400, 'Invalid draft');
  // Bound traversal before serialization so deeply nested/cyclic/non-JSON service input
  // cannot cause a stack overflow or silently lose values through JSON.stringify.
  const ancestors = new Set<object>();
  let values = 0;
  function visit(item: unknown, depth: number): void {
    if (++values > MAX_DRAFT_VALUES || depth > MAX_DRAFT_DEPTH) throw new HttpError(400, 'Draft is too complex');
    if (item === null || typeof item === 'boolean') return;
    if (typeof item === 'string') {
      if (Buffer.byteLength(item, 'utf8') > MAX_DRAFT_BYTES) throw new HttpError(400, 'Draft is too large');
      if (/^\s*data:[^,]*;base64,/i.test(item)) throw new HttpError(400, 'Use stored asset references instead of embedded Base64 media');
      return;
    }
    if (typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item !== 'object' || (!Array.isArray(item) && !isObject(item)) || ancestors.has(item)) {
      throw new HttpError(400, 'Invalid draft JSON');
    }
    ancestors.add(item);
    if (Array.isArray(item)) {
      if (item.length > MAX_DRAFT_VALUES) throw new HttpError(400, 'Draft is too complex');
      if (Object.getPrototypeOf(item) !== Array.prototype || Object.getOwnPropertySymbols(item).length
        || Object.getOwnPropertyNames(item).length !== item.length + 1) throw new HttpError(400, 'Invalid draft JSON');
      for (let index = 0; index < item.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, index);
        if (!descriptor || !('value' in descriptor)) throw new HttpError(400, 'Invalid draft JSON');
        visit(descriptor.value, depth + 1);
      }
    } else {
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(item))) {
        if (!descriptor.enumerable || !('value' in descriptor)) throw new HttpError(400, 'Invalid draft JSON');
        if (Buffer.byteLength(key, 'utf8') > MAX_DRAFT_BYTES) throw new HttpError(400, 'Draft is too large');
        visit(descriptor.value, depth + 1);
      }
      if (Object.getOwnPropertySymbols(item).length) throw new HttpError(400, 'Invalid draft JSON');
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  const encoded = JSON.stringify(value);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_DRAFT_BYTES) throw new HttpError(400, 'Draft is too large');
  return encoded;
}

export function createCreationSchemeService(database: SchemeDatabase) {
  return {
    async list(actor: ProjectActor, projectId: unknown): Promise<SchemeRecord[]> {
      const access = schemeReadFilter(actor);
      return database.creationScheme.findMany({
        where: { projectId: uuid(projectId, 'project'), archivedAt: null, ...access },
        select: schemeSelect, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      });
    },
    async get(actor: ProjectActor, id: string): Promise<SchemeRecord> {
      const access = schemeReadFilter(actor);
      const row = await database.creationScheme.findFirst({ where: { id: uuid(id, 'scheme'), ...access }, select: schemeSelect });
      if (!row) throw new HttpError(404, 'Scheme not found');
      assertSchemeAccess(actor, row);
      return row;
    },
    async create(actor: ProjectActor, input: unknown): Promise<SchemeRecord> {
      if (!actor.userId) throw new HttpError(403, 'A verified member identity is required to create a scheme');
      const ownerId = actor.userId;
      const value = fields(input, ['projectId', 'platformId', ...MUTABLE_FIELDS]);
      const projectId = uuid(value.projectId, 'project');
      const platformId = uuid(value.platformId, 'platform');
      if (value.stage !== undefined && stage(value.stage) !== 'requirements') {
        throw new HttpError(400, 'Legacy schemes must start at requirements');
      }
      const data = {
        projectId, platformId, name: text(value.name, 'scheme name', 200, true),
        ownerId, createdById: ownerId, visibility: visibility(value.visibility), stage: 'requirements',
        requirements: text(value.requirements, 'requirements', 10_000),
        draft: value.draft === undefined ? '{}' : jsonObject(value.draft),
      } satisfies Prisma.CreationSchemeUncheckedCreateInput;
      return database.$transaction(async (tx: Prisma.TransactionClient) => {
        const project = await tx.productProject.findUnique({
          where: { id: projectId }, select: { ownerId: true, visibility: true, archivedAt: true },
        });
        // Creation requires parent readability, not parent ownership. Canonical admins
        // retain private-project access while attribution remains their own User ID.
        assertProjectAccess(actor, project);
        if (project!.archivedAt) throw new HttpError(404, 'Project not found');
        const platform = await tx.commercePlatform.findUnique({ where: { id: platformId }, select: { isActive: true } });
        if (!platform?.isActive) throw new HttpError(400, 'Select an active platform');
        return tx.creationScheme.create({ data, select: schemeSelect });
      });
    },
    async update(actor: ProjectActor, id: string, input: unknown): Promise<SchemeRecord> {
      const access = schemeReadFilter(actor);
      const schemeId = uuid(id, 'scheme');
      return database.$transaction(async (tx: Prisma.TransactionClient) => {
        const row = await tx.creationScheme.findFirst({ where: { id: schemeId, ...access }, select: schemeSelect });
        if (!row) throw new HttpError(404, 'Scheme not found');
        assertSchemeAccess(actor, row);
        // After read/write authority is established, every managed legacy write uses
        // the same conflict, even for archived records or stale revisions.
        if (row.workspace && (actor.adminId || actor.userId === row.ownerId)) throw new HttpError(409, WORKSPACE_CONFLICT);
        assertSchemeAccess(actor, row, true);
        const value = fields(input, ['revision', ...MUTABLE_FIELDS]);
        assertRevision(value.revision, row.revision);
        if (value.stage !== undefined && stage(value.stage) !== row.stage) throw new HttpError(409, WORKSPACE_CONFLICT);
        // Omitted legacy fields must not reset content, visibility or historical stages.
        // Even an unchanged client stage is never included in the database write.
        const data: Prisma.CreationSchemeUpdateManyMutationInput = { revision: { increment: 1 } };
        if (value.name !== undefined) data.name = text(value.name, 'scheme name', 200, true);
        if (value.visibility !== undefined) data.visibility = visibility(value.visibility);
        if (value.requirements !== undefined) data.requirements = text(value.requirements, 'requirements', 10_000);
        if (value.draft !== undefined) data.draft = jsonObject(value.draft);
        const result = await tx.creationScheme.updateMany({
          where: {
            id: schemeId, revision: row.revision, ownerId: row.ownerId, archivedAt: null,
            workspace: { is: null },
            AND: [access, { project: { is: { archivedAt: null } } }],
          },
          data,
        });
        if (result.count !== 1) throw new HttpError(409, 'Scheme changed; reload before saving');
        return tx.creationScheme.findUniqueOrThrow({ where: { id: schemeId }, select: schemeSelect });
      });
    },
  };
}
