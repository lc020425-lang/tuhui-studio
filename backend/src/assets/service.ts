import { Prisma, PrismaClient } from '@prisma/client';
import { HttpError } from '../utils/httpError';
import { assetReadFilter, executableAssetFilter, principal, projectFilter, schemeFilter } from './access';
import { createAssetStorage, validateAssetImage } from './storage';
import { AssetStorageOptions, resolveAssetStorageRoot } from './storageConfiguration';
import { AssetActor, AssetDTO, AssetListDTO, AssetReferenceDTO, AssetUpload, AssetVersionDTO } from './types';
import { assetId, assetMime, parseMetadata, parseReference, parseSearch, parseUpdate, role, visibility } from './validation';

const versionSelect = {
  id: true, assetId: true, number: true, name: true, description: true,
  mime: true, width: true, height: true, bytes: true, checksum: true,
  storageKey: true, previewKey: true, createdById: true, createdAt: true,
} satisfies Prisma.AssetVersionSelect;
const assetSelect = {
  id: true, name: true, description: true, visibility: true, ownerId: true, createdById: true,
  projectId: true, schemeId: true, createdAt: true, updatedAt: true,
  versions: { select: versionSelect, orderBy: { number: 'desc' } },
} satisfies Prisma.AssetSelect;
const referenceSelect = {
  id: true, assetVersionId: true, role: true, description: true, schemeId: true,
  assetName: true, assetDescription: true, assetOwnerId: true, assetProjectId: true, assetSchemeId: true,
  createdById: true, createdAt: true, version: { select: versionSelect },
} satisfies Prisma.AssetReferenceSelect;
type AssetRow = Prisma.AssetGetPayload<{ select: typeof assetSelect }>;
type VersionRow = Prisma.AssetVersionGetPayload<{ select: typeof versionSelect }>;
type ReferenceRow = Prisma.AssetReferenceGetPayload<{ select: typeof referenceSelect }>;

function versionDTO(row: VersionRow): AssetVersionDTO {
  const prefix = `/api/assets/${row.assetId}/versions/${row.id}`;
  return { id: row.id, assetId: row.assetId, number: row.number, name: row.name, description: row.description,
    mime: assetMime(row.mime), width: row.width, height: row.height, bytes: row.bytes, checksum: row.checksum,
    createdById: row.createdById, createdAt: row.createdAt.toISOString(), contentPath: `${prefix}/content`, previewPath: `${prefix}/preview` };
}
function assetDTO(row: AssetRow): AssetDTO {
  return { id: row.id, name: row.name, description: row.description, visibility: visibility(row.visibility),
    ownerId: row.ownerId, createdById: row.createdById, projectId: row.projectId, schemeId: row.schemeId,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), versions: row.versions.map(versionDTO) };
}
function referenceDTO(row: ReferenceRow): AssetReferenceDTO {
  const version = versionDTO(row.version);
  return { id: row.id, assetId: version.assetId, assetVersionId: row.assetVersionId, role: role(row.role), description: row.description,
    schemeId: row.schemeId, createdById: row.createdById, createdAt: row.createdAt.toISOString(),
    snapshot: { name: row.assetName, description: row.assetDescription, ownerId: row.assetOwnerId, projectId: row.assetProjectId, schemeId: row.assetSchemeId,
      mime: version.mime, width: version.width, height: version.height, bytes: version.bytes, checksum: version.checksum },
    contentPath: version.contentPath, previewPath: version.previewPath };
}
function missing(): never { throw new HttpError(404, 'Asset not found'); }
function writeConflict(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034', 'P2028'].includes(error.code)) throw new HttpError(409, 'Asset changed concurrently; retry the operation');
  throw error;
}

/** Inject the genuine Prisma client, not a weakened adapter. Route mounting is intentionally external.
 * User IDs remain stable principals; unified Admin/User identity is an integration dependency.
 */
export function createAssetService(db: PrismaClient, options: AssetStorageOptions = {}) {
  const storage = async () => createAssetStorage(await resolveAssetStorageRoot(db, options));
  // Normalize genuine transaction conflicts at every transactional service boundary.
  // The caller chooses whether to retry; never silently repeat snapshots or uploads.
  async function transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try { return await db.$transaction(async tx => {
      await tx.identityWriteLock.update({where:{id:'identity'},data:{revision:{increment:1}}});
      return work(tx);
    }); }
    catch (error) { return writeConflict(error); }
  }
  async function currentActor(tx:Prisma.TransactionClient, actor:AssetActor):Promise<AssetActor> {
    const user=await tx.user.findUnique({where:{id:principal(actor)},select:{id:true,isActive:true,tokenVersion:true,roles:true,canUseWorkspace:true,canUseGallery:true}});
    if(!user || !user.isActive || (actor.tokenVersion!==undefined && actor.tokenVersion!==user.tokenVersion)) throw new HttpError(401,'Asset session is no longer active');
    const isAdmin=user.roles.some(row=>row.role==='admin');
    if(!isAdmin && !user.canUseWorkspace && !user.canUseGallery) throw new HttpError(401,'Asset principal is no longer active');
    return {userId:user.id,tokenVersion:user.tokenVersion,isAdmin};
  }
  async function getRow(tx: Prisma.TransactionClient, actor: AssetActor, id: string, write = false): Promise<AssetRow> {
    actor=await currentActor(tx,actor);
    const row = await tx.asset.findFirst({
      where: { id: assetId(id), ...(write ? executableAssetFilter(actor) : assetReadFilter(actor)) }, select: assetSelect,
    });
    if (!row) return missing();
    if (write && !actor.isAdmin && row.ownerId !== principal(actor)) throw new HttpError(403, 'Only the asset owner may edit it');
    return row;
  }
  async function scope(tx: Prisma.TransactionClient, actor: AssetActor, projectId?: string, schemeId?: string) {
    let resolvedProjectId = projectId;
    if (schemeId) {
      const scheme = await tx.creationScheme.findFirst({ where: { id: schemeId, AND: [schemeFilter(actor), { archivedAt: null, project: { is: { archivedAt: null } } }] }, select: { id: true, projectId: true } });
      if (!scheme) return missing();
      if (projectId && projectId !== scheme.projectId) throw new HttpError(400, 'Scheme does not belong to this project');
      resolvedProjectId = scheme.projectId;
    }
    if (resolvedProjectId) {
      const project = await tx.productProject.findFirst({ where: { id: resolvedProjectId, archivedAt: null, AND: [projectFilter(actor)] }, select: { id: true } });
      if (!project) return missing();
    }
    return { projectId: resolvedProjectId ?? null, schemeId: schemeId ?? null };
  }
  async function referenceTarget(tx: Prisma.TransactionClient, actor: AssetActor, schemeId: string) {
    const target = await tx.creationScheme.findFirst({ where: { id: schemeId, ...(actor.isAdmin ? {} : { ownerId: principal(actor) }), archivedAt: null, AND: [schemeFilter(actor)], project: { is: { archivedAt: null } } }, select: { id: true } });
    if (!target) return missing();
  }
  async function create(actor: AssetActor, input: unknown, upload: AssetUpload): Promise<AssetDTO> {
    actor=await currentActor(db,actor);
    const ownerId = principal(actor);
    const metadata = parseMetadata(input);
    await scope(db, actor, metadata.projectId, metadata.schemeId);
    const validated = await validateAssetImage(upload);
    const lease = await (await storage()).store(validated);
    let row: AssetRow;
    try {
      row = await transaction(async tx => {
        actor=await currentActor(tx,actor);
        const parent = await scope(tx, actor, metadata.projectId, metadata.schemeId);
        return tx.asset.create({ data: { name: metadata.name, description: metadata.description, visibility: metadata.visibility, ownerId, createdById: ownerId, ...parent,
          versions: { create: { number: 1, name: metadata.name, description: metadata.description, createdById: ownerId, ...lease.file } },
        }, select: assetSelect });
      });
    } catch (error) { await lease.rollback(); return writeConflict(error); }
    // Never compensate after a committed write because response/DTO generation failed.
    return assetDTO(row);
  }
  async function appendVersion(actor: AssetActor, id: string, upload: AssetUpload): Promise<AssetDTO> {
    actor=await currentActor(db,actor);
    await getRow(db, actor, id, true);
    const validated = await validateAssetImage(upload);
    const lease = await (await storage()).store(validated);
    let row: AssetRow;
    try {
      row = await transaction(async tx => {
        const asset = await getRow(tx, actor, id, true);
        const latest = asset.versions[0]?.number ?? 0;
        await tx.assetVersion.create({ data: { assetId: asset.id, number: latest + 1, name: asset.name, description: asset.description, createdById: principal(actor), ...lease.file } });
        return getRow(tx, actor, id);
      });
    } catch (error) { await lease.rollback(); return writeConflict(error); }
    return assetDTO(row);
  }
  async function list(actor: AssetActor, page = 1, pageSize = 20, projectId?: string, schemeId?: string, search?: string): Promise<AssetListDTO> {
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new HttpError(400, 'Invalid pagination');
    actor=await currentActor(db,actor);
    const term = parseSearch(search);
    const rows = await db.asset.findMany({
      where: {
        AND: [assetReadFilter(actor), ...(term ? [{ OR: [{ name: { contains: term } }, { description: { contains: term } }] }] : [])],
        ...(projectId ? { projectId: assetId(projectId) } : {}), ...(schemeId ? { schemeId: assetId(schemeId) } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize + 1,
      select: { ...assetSelect, versions: { ...assetSelect.versions, take: 1 } },
    });
    return { items: rows.slice(0, pageSize).map(assetDTO), page, pageSize, hasMore: rows.length > pageSize };
  }
  async function get(actor: AssetActor, id: string) { return assetDTO(await getRow(db, actor, id)); }
  async function update(actor: AssetActor, id: string, input: unknown) {
    const change = parseUpdate(input);
    const row = await transaction(async tx => {
      await getRow(tx, actor, id, true);
      return tx.asset.update({ where: { id }, data: change, select: assetSelect });
    });
    return assetDTO(row);
  }
  async function recycle(actor: AssetActor, id: string) {
    await transaction(async tx => {
      await getRow(tx, actor, id, true);
      if (await tx.assetReference.count({ where: { version: { is: { assetId: id } } } })) throw new HttpError(409, 'Referenced assets cannot be recycled');
      await tx.asset.update({ where: { id }, data: { deletedAt: new Date() } });
    });
    // Retain every original, preview and version; no unlink or history conversion.
  }
  async function content(actor: AssetActor, id: string, versionId: string, preview = false) {
    actor=await currentActor(db,actor);
    const version = await db.assetVersion.findFirst({ where: { id: assetId(versionId), assetId: assetId(id), asset: { is: assetReadFilter(actor) } }, select: versionSelect });
    if (!version) return missing();
    return { bytes: await (await storage()).read(preview ? version.previewKey : version.storageKey, preview ? undefined : version.bytes, preview ? undefined : version.checksum),
      mime: preview ? 'image/webp' : assetMime(version.mime) };
  }
  async function createReference(actor: AssetActor, input: unknown) {
    const data = parseReference(input);
    const row = await transaction(async tx => {
      actor=await currentActor(tx,actor);
      if (data.schemeId) await referenceTarget(tx, actor, data.schemeId);
      const version = await tx.assetVersion.findFirst({ where: { id: data.assetVersionId, asset: { is: executableAssetFilter(actor) } }, select: { id: true, asset: { select: { name: true, description: true, ownerId: true, projectId: true, schemeId: true } } } });
      if (!version) return missing();
      return tx.assetReference.create({ data: { assetVersionId: version.id, role: data.role, description: data.description,
        schemeId: data.schemeId ?? null, createdById: principal(actor), assetName: version.asset.name, assetDescription: version.asset.description,
        assetOwnerId: version.asset.ownerId, assetProjectId: version.asset.projectId, assetSchemeId: version.asset.schemeId }, select: referenceSelect });
    });
    return referenceDTO(row);
  }
  async function resolveReferences(actor: AssetActor, ids: readonly string[]): Promise<AssetReferenceDTO[]> {
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || new Set(ids).size !== ids.length) throw new HttpError(400, 'Supply 1-50 distinct reference IDs');
    ids.forEach(assetId);
    return transaction(async tx => {
      actor=await currentActor(tx,actor);
      const rows = await tx.assetReference.findMany({ where: { id: { in: [...ids] }, createdById: principal(actor),
        version: { is: { asset: { is: executableAssetFilter(actor) } } },
        OR: [{ schemeId: null }, { scheme: { is: { ...(actor.isAdmin ? {} : { ownerId: principal(actor) }), AND: [schemeFilter(actor)], archivedAt: null, project: { is: { archivedAt: null } } } } }],
      }, select: referenceSelect });
      if (rows.length !== ids.length) return missing();
      const byId = new Map(rows.map(row => [row.id, row]));
      return ids.map(id => { const row = byId.get(id); if (!row) return missing(); return referenceDTO(row); });
    });
  }
  return { create, appendVersion, list, get, update, recycle, content, createReference, resolveReferences };
}
export type AssetService = ReturnType<typeof createAssetService>;
