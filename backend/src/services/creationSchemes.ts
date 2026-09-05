import { HttpError } from '../utils/httpError';
import { assertRevision, assertSchemeAccess, ProjectActor, schemeReadFilter } from './projectAccess';
import { CREATION_STAGES, CreationStage } from './creationWorkflow';

export interface SchemeRecord {
  id: string; projectId: string; platformId: string; name: string; ownerId: string; createdById: string;
  visibility: string; stage: string; revision: number; requirements: string; draft: string;
  archivedAt: Date | null; createdAt: Date; updatedAt: Date;
  project: { ownerId: string; visibility: string; archivedAt: Date | null };
}
export interface SchemeDatabase {
  creationScheme: {
    findMany(args: any): Promise<any>;
    findUnique(args: any): Promise<any>;
    create(args: any): Promise<any>;
    updateMany(args: any): Promise<{ count: number }>;
  };
  productProject: { findUnique(args: any): Promise<any> };
  commercePlatform: { findUnique(args: any): Promise<any> };
  $transaction<T>(work: (tx: SchemeDatabase) => Promise<T>): Promise<T>;
}

function jsonObject(value: unknown, label: string): string {
  if (value === undefined) return '{}';
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `Invalid ${label}`);
  const encoded = JSON.stringify(value);
  if (encoded.length > 100_000) throw new HttpError(400, `${label} is too large`);
  return encoded;
}
function text(value: unknown, label: string, max: number, required = false): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || (required && !value.trim()) || value.trim().length > max) throw new HttpError(400, `Invalid ${label}`);
  return value.trim();
}
function visibility(value: unknown): 'inherit' | 'internal' | 'private' {
  if (value === undefined) return 'inherit';
  if (!['inherit', 'internal', 'private'].includes(String(value))) throw new HttpError(400, 'Invalid scheme visibility');
  return value as 'inherit' | 'internal' | 'private';
}
function stage(value: unknown): CreationStage {
  if (typeof value !== 'string' || !CREATION_STAGES.includes(value as CreationStage)) throw new HttpError(400, 'Invalid workflow stage');
  return value as CreationStage;
}

export function createCreationSchemeService(database: SchemeDatabase) {
  const include = { project: { select: { ownerId: true, visibility: true, archivedAt: true } } };
  return {
    async list(actor: ProjectActor, projectId: string) {
      const rows = await database.creationScheme.findMany({ where: { projectId, archivedAt: null, ...schemeReadFilter(actor) }, include, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] });
      return rows;
    },
    async get(actor: ProjectActor, id: string) {
      schemeReadFilter(actor);
      const row = await database.creationScheme.findUnique({ where: { id }, include });
      assertSchemeAccess(actor, row);
      return row!;
    },
    async create(actor: ProjectActor, input: any) {
      if (!actor.userId) throw new HttpError(403, 'A verified member identity is required to create a scheme');
      const project = await database.productProject.findUnique({ where: { id: input?.projectId } });
      if (!project || project.archivedAt || (project.visibility === 'private' && project.ownerId !== actor.userId)) throw new HttpError(404, 'Project not found');
      const platform = await database.commercePlatform.findUnique({ where: { id: input?.platformId } });
      if (!platform?.isActive) throw new HttpError(400, 'Select an active platform');
      return database.creationScheme.create({ data: {
        projectId: project.id, platformId: platform.id, name: text(input.name, 'scheme name', 200, true),
        ownerId: actor.userId, createdById: actor.userId, visibility: visibility(input.visibility),
        stage: input.stage === undefined ? 'requirements' : stage(input.stage), requirements: text(input.requirements, 'requirements', 10_000), draft: jsonObject(input.draft, 'draft'),
      }, include });
    },
    async update(actor: ProjectActor, id: string, input: any) {
      schemeReadFilter(actor);
      return database.$transaction(async tx => {
        const row = await tx.creationScheme.findUnique({ where: { id }, include });
        assertSchemeAccess(actor, row, true);
        assertRevision(input?.revision, row!.revision);
        const data = {
          name: text(input.name, 'scheme name', 200, true), visibility: visibility(input.visibility),
          stage: stage(input.stage), requirements: text(input.requirements, 'requirements', 10_000), draft: jsonObject(input.draft, 'draft'),
          revision: { increment: 1 },
        };
        const result = await tx.creationScheme.updateMany({ where: { id, revision: row!.revision, ownerId: row!.ownerId, archivedAt: null }, data });
        if (result.count !== 1) throw new HttpError(409, 'Scheme changed; reload before saving');
        return tx.creationScheme.findUnique({ where: { id }, include });
      });
    },
  };
}
