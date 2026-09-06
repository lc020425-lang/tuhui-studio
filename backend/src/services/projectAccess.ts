import type { Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';

// Actors must come from verified server authentication, never request body fields.
export interface ProjectActor {
  userId?: string;
  adminId?: string;
}

export interface ProjectAccessRecord {
  ownerId: string;
  visibility: string;
  archivedAt: Date | null;
}

export interface SchemeAccessRecord extends ProjectAccessRecord {
  project: ProjectAccessRecord;
}

function requireActor(actor: ProjectActor): void {
  if (!actor.adminId && !actor.userId) throw new HttpError(401, 'Please sign in to continue');
}

export function canReadProject(actor: ProjectActor, project: ProjectAccessRecord): boolean {
  if (!actor.adminId && !actor.userId) return false;
  return Boolean(actor.adminId || actor.userId === project.ownerId || project.visibility === 'internal');
}

export function canReadScheme(actor: ProjectActor, scheme: SchemeAccessRecord): boolean {
  if (!actor.adminId && !actor.userId) return false;
  if (actor.adminId) return true;
  // A shared project does not expose a private scheme. Sharing a scheme cannot
  // expose a private parent project, even to the scheme's owner.
  return canReadProject(actor, scheme.project)
    && (actor.userId === scheme.ownerId || scheme.visibility === 'internal' || scheme.visibility === 'inherit');
}

export function assertProjectAccess(actor: ProjectActor, project: ProjectAccessRecord | null, write = false): void {
  requireActor(actor);
  if (!project || !canReadProject(actor, project)) throw new HttpError(404, 'Project not found');
  if (write && !actor.adminId && actor.userId !== project.ownerId) {
    throw new HttpError(403, 'Only the owner or an administrator can edit this project');
  }
  if (write && project.archivedAt) throw new HttpError(409, 'Restore the project before editing');
}

export function assertSchemeAccess(actor: ProjectActor, scheme: SchemeAccessRecord | null, write = false): void {
  requireActor(actor);
  if (!scheme || !canReadScheme(actor, scheme)) throw new HttpError(404, 'Scheme not found');
  if (write && !actor.adminId && actor.userId !== scheme.ownerId) {
    throw new HttpError(403, 'Only the owner or an administrator can edit this scheme');
  }
  if (write && (scheme.archivedAt || scheme.project.archivedAt)) {
    throw new HttpError(409, 'Restore the project and scheme before editing');
  }
}

// List filters must use the same policy as detail routes. In particular, lists
// must not fetch every private record and filter only after pagination.
export function projectReadFilter(actor: ProjectActor): Prisma.ProductProjectWhereInput {
  requireActor(actor);
  return actor.adminId ? {} : { OR: [{ ownerId: actor.userId! }, { visibility: 'internal' }] };
}

export function schemeReadFilter(actor: ProjectActor): Prisma.CreationSchemeWhereInput {
  requireActor(actor);
  return actor.adminId ? {} : {
    AND: [
      { project: { is: projectReadFilter(actor) } },
      { OR: [{ ownerId: actor.userId! }, { visibility: { in: ['inherit', 'internal'] } }] },
    ],
  };
}

export function assertRevision(expected: unknown, actual: number): number {
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 1) {
    throw new HttpError(400, 'A positive integer revision is required');
  }
  if (expected !== actual) throw new HttpError(409, 'This record was changed; reload before saving');
  return expected;
}
