import { Prisma } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { AssetActor } from './types';

export function principal(actor: AssetActor): string {
  if (!actor || typeof actor.userId !== 'string' || !actor.userId) throw new HttpError(401, 'Please sign in to continue');
  return actor.userId;
}
export function projectFilter(actor: AssetActor): Prisma.ProductProjectWhereInput {
  principal(actor); if (actor.isAdmin) return {};
  return { OR: [{ ownerId: principal(actor) }, { visibility: 'internal' }] };
}
// Deliberately require parent readability even for a scheme owner.
export function schemeFilter(actor: AssetActor): Prisma.CreationSchemeWhereInput {
  principal(actor); if (actor.isAdmin) return {};
  return { AND: [
    { project: { is: projectFilter(actor) } },
    { OR: [{ ownerId: principal(actor) }, { visibility: { in: ['internal', 'inherit'] } }] },
  ] };
}
export function assetReadFilter(actor: AssetActor): Prisma.AssetWhereInput {
  principal(actor); if (actor.isAdmin) return { deletedAt: null };
  return { deletedAt: null, AND: [
    { OR: [{ ownerId: principal(actor) }, { visibility: 'internal' }] },
    { OR: [{ projectId: null }, { project: { is: projectFilter(actor) } }] },
    { OR: [{ schemeId: null }, { scheme: { is: schemeFilter(actor) } }] },
  ] };
}
export function executableAssetFilter(actor: AssetActor): Prisma.AssetWhereInput {
  return { AND: [assetReadFilter(actor),
    { OR: [{ projectId: null }, { project: { is: { archivedAt: null } } }] },
    { OR: [{ schemeId: null }, { scheme: { is: { archivedAt: null, project: { is: { archivedAt: null } } } } }] },
  ] };
}
