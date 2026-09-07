import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { ImageJob, ImageJobBatch, Prisma, PrismaClient } from '@prisma/client';
import { createAssetStorage, MAX_GENERATED_ASSET_BYTES, validateGeneratedAssetImage } from '../assets/storage';
import { resolveAssetStorageRoot, type AssetStorageOptions } from '../assets/storageConfiguration';
import type { AssetMime } from '../assets/types';
import { assetId } from '../assets/validation';
import { identityWrite } from '../identity/transaction';
import { HttpError } from '../utils/httpError';
import type { ImageLease, StagingReceipt } from './types';
import { stagingReceipt } from './validation';

type Job = ImageJob & { batch: ImageJobBatch };
type Image = Awaited<ReturnType<typeof validateGeneratedAssetImage>>;
type Directory = { path: string; identity: BigIntStats };
type OwnedFile = { name: string; identity: BigIntStats };
type Claim = { id: string; fingerprint: string };
interface Manifest {
  version: 1; jobId: string; descriptorFingerprint: string; jobFingerprint: string;
  dataId: string; receipt: StagingReceipt;
}
const STAGING_DIRECTORY = '.image-job-staging';
const MANIFEST_BYTES = 8192;
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const conflict = () => new HttpError(409, 'Image output, task inputs or saving lease no longer match');
const unsafe = () => new HttpError(409, 'Image job storage is missing, corrupt or unsafe');
const sameFile = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino;
const errorCode = (error: unknown, code: string) => Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
const normalized = (name: string) => process.platform === 'win32' ? path.resolve(name).toLowerCase() : path.resolve(name);

// The fingerprint deliberately excludes mutable state/leases. A late, already-started
// model result remains recoverable after interruption; this never admits a model call.
function jobFingerprint(job: Job): string {
  if (!job.batch || job.batch.id !== job.batchId || job.batch.createdById !== job.ownerId) throw conflict();
  assetId(job.id); assetId(job.batchId); assetId(job.ownerId); assetId(job.batch.schemeId);
  const batch = job.batch;
  return digest(JSON.stringify([
    job.id, job.batchId, job.ownerId, job.ordinal, job.provider, job.descriptor,
    batch.id, batch.schemeId, batch.inputRevision, batch.directionChoiceId, batch.createdById,
    batch.sessionVersion, batch.requestKey, batch.requestFingerprint, batch.inputSnapshot,
  ]));
}
function claimOf(job: Job): Claim { return { id: assetId(job.id), fingerprint: jobFingerprint(job) }; }
function parseReceipt(value: string | null): StagingReceipt {
  try { return stagingReceipt(JSON.parse(value!)); } catch { throw conflict(); }
}
function sameReceipt(a: StagingReceipt, b: StagingReceipt): boolean {
  return a.key === b.key && a.checksum === b.checksum && a.mime === b.mime && a.bytes === b.bytes;
}
function receiptFor(job: Job): StagingReceipt {
  const receipt = parseReceipt(job.stagingReceipt);
  if (receipt.key !== job.id) throw conflict();
  return receipt;
}

async function checkDirectory(filename: string): Promise<BigIntStats> {
  const stat = await lstat(filename, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || normalized(await realpath(filename)) !== normalized(filename)) throw unsafe();
  return stat;
}
/** Check each ancestor BEFORE creating its child; recursive mkdir would follow a junction. */
async function directories(filename: string, create: boolean): Promise<Directory[]> {
  const absolute = path.resolve(filename), volume = path.parse(absolute).root;
  const chain: Directory[] = [];
  let current = volume;
  for (const component of ['', ...absolute.slice(volume.length).split(path.sep).filter(Boolean)]) {
    current = component ? path.join(current, component) : current;
    let identity: BigIntStats;
    try { identity = await checkDirectory(current); }
    catch (error) {
      if (!create || !errorCode(error, 'ENOENT')) throw error;
      await checkDirectories(chain);
      try { await mkdir(current, { mode: 0o700 }); }
      catch (failure) { if (!errorCode(failure, 'EEXIST')) throw failure; }
      identity = await checkDirectory(current);
    }
    chain.push({ path: current, identity });
  }
  return chain;
}
async function checkDirectories(chain: Directory[]): Promise<void> {
  for (const entry of chain) if (!sameFile(entry.identity, await checkDirectory(entry.path))) throw unsafe();
}
async function syncDirectory(chain: Directory[]): Promise<void> {
  await checkDirectories(chain);
  // Node/Windows cannot fsync a directory handle. File handles are always synced;
  // on POSIX also persist publication metadata before acknowledging the receipt.
  if (process.platform === 'win32') return;
  const directory = chain[chain.length - 1];
  const handle = await open(directory.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!sameFile(directory.identity, await handle.stat({ bigint: true }))) throw unsafe();
    await handle.sync();
  } finally { await handle.close(); }
}
async function readBounded(chain: Directory[], name: string, limit: number): Promise<Buffer> {
  await checkDirectories(chain);
  const filename = path.join(chain[chain.length - 1].path, name);
  const identity = await lstat(filename, { bigint: true });
  if (!identity.isFile() || identity.isSymbolicLink() || identity.size < 1n || identity.size > BigInt(limit)) throw unsafe();
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!sameFile(identity, await handle.stat({ bigint: true }))) throw unsafe();
    await checkDirectories(chain);
    const buffer = Buffer.alloc(Number(identity.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (BigInt(length) !== identity.size || after.size !== identity.size || after.mtimeNs !== identity.mtimeNs || after.ctimeNs !== identity.ctimeNs) throw unsafe();
    const current = await lstat(filename, { bigint: true });
    if (current.isSymbolicLink() || !sameFile(identity, current)) throw unsafe();
    await checkDirectories(chain);
    return buffer.subarray(0, length);
  } finally { await handle.close(); }
}
async function writePrivate(chain: Directory[], name: string, bytes: Buffer, owned: OwnedFile[]): Promise<void> {
  await checkDirectories(chain);
  const handle = await open(path.join(chain[chain.length - 1].path, name), 'wx', 0o600);
  try {
    owned.push({ name, identity: await handle.stat({ bigint: true }) });
    await handle.writeFile(bytes);
    await handle.sync();
    await checkDirectories(chain);
  } finally { await handle.close(); }
}
async function removeOwned(chain: Directory[], owned: OwnedFile[]): Promise<void> {
  await checkDirectories(chain);
  for (const file of owned) {
    const filename = path.join(chain[chain.length - 1].path, file.name);
    try {
      const current = await lstat(filename, { bigint: true });
      if (current.isFile() && !current.isSymbolicLink() && sameFile(current, file.identity)) await unlink(filename);
    } catch (error) { if (!errorCode(error, 'ENOENT')) throw error; }
  }
  // No directory deletion: concurrent stages may share the stable per-job directory.
}

async function loadStaged(chain: Directory[], job: Job): Promise<{ manifest: Manifest; image: Image } | null> {
  let bytes: Buffer;
  try { bytes = await readBounded(chain, 'complete.json', MANIFEST_BYTES); }
  catch (error) { if (errorCode(error, 'ENOENT')) return null; throw error; }
  let manifest: Manifest;
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['version', 'jobId', 'descriptorFingerprint', 'jobFingerprint', 'dataId', 'receipt'].includes(key))
      || value.version !== 1 || value.jobId !== job.id || value.descriptorFingerprint !== digest(job.descriptor)
      || value.jobFingerprint !== jobFingerprint(job)) throw unsafe();
    manifest = { ...value, dataId: assetId(value.dataId), receipt: stagingReceipt(value.receipt) };
    if (manifest.receipt.key !== job.id || (job.stagingReceipt !== null && !sameReceipt(receiptFor(job), manifest.receipt))) throw conflict();
  } catch { throw unsafe(); }
  // No pathname from a caller or manifest: only a validated UUID plus a fixed suffix.
  const original = await readBounded(chain, manifest.dataId + '.image', MAX_GENERATED_ASSET_BYTES);
  if (original.length !== manifest.receipt.bytes || digest(original) !== manifest.receipt.checksum) throw unsafe();
  try {
    const image = await validateGeneratedAssetImage({ bytes: original, mime: manifest.receipt.mime });
    return { manifest, image };
  } catch { throw unsafe(); }
}

/** Internal local-only adapter. The configured storage root and OS administrators
 * must be trusted (same boundary as asset storage); this is not a hostile-OS sandbox.
 * No URL/model calls, caller file paths, image bytes in DB, or job-state mutations.
 */
export function createImageJobStorage(db: PrismaClient, options: AssetStorageOptions = {}, now: () => Date = () => new Date()) {
  async function current(tx: Prisma.TransactionClient, claim: Claim): Promise<Job> {
    const row = await tx.imageJob.findUnique({ where: { id: claim.id }, include: { batch: true } });
    if (!row || jobFingerprint(row) !== claim.fingerprint) throw conflict();
    return row;
  }
  function liveSaving(row: Job, token: string): void {
    if (!token || row.status !== 'saving' || row.leaseToken !== token || !row.leaseExpiresAt || !(now().getTime() < row.leaseExpiresAt.getTime())) throw conflict();
  }
  async function location(job: Job, create: boolean) {
    const root = await resolveAssetStorageRoot(db, options);
    try { return await directories(path.join(root, STAGING_DIRECTORY, job.id), create); }
    catch (error) { if (!create && errorCode(error, 'ENOENT')) return null; throw error; }
  }
  async function stage(job: ImageLease, bytes: Buffer, mime: AssetMime): Promise<StagingReceipt> {
    const claim = claimOf(job);
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'A non-empty image is required');
    if (bytes.length > MAX_GENERATED_ASSET_BYTES) throw new HttpError(413, 'Generated image exceeds 64 MiB');
    // Snapshot before the first await so the caller cannot mutate validation/write input.
    const original = Buffer.from(bytes);
    const row = await current(db, claim);
    if (!row.modelStartedAt || row.modelAttempts !== 1) throw conflict();
    const image = await validateGeneratedAssetImage({ bytes: original, mime });
    const receipt: StagingReceipt = { key: row.id, checksum: image.checksum, mime: image.mime, bytes: image.bytes };
    if (row.stagingReceipt !== null && !sameReceipt(receiptFor(row), receipt)) throw conflict();
    const chain = (await location(row, true))!;
    const previous = await loadStaged(chain, row);
    if (previous) {
      if (!sameReceipt(previous.manifest.receipt, receipt)) throw conflict();
      return previous.manifest.receipt;
    }
    const dataId = randomUUID(), manifestName = randomUUID() + '.pending';
    const manifest: Manifest = { version: 1, jobId: row.id, descriptorFingerprint: digest(row.descriptor), jobFingerprint: claim.fingerprint, dataId, receipt };
    const owned: OwnedFile[] = [];
    let published = false;
    try {
      await writePrivate(chain, dataId + '.image', image.original, owned);
      await writePrivate(chain, manifestName, Buffer.from(JSON.stringify(manifest)), owned);
      await syncDirectory(chain);
      const directory = chain[chain.length - 1].path;
      // Hard-link publication is atomic and no-clobber; rename would replace a winner.
      try {
        await link(path.join(directory, manifestName), path.join(directory, 'complete.json'));
        published = true; // Never compensate an acknowledged/published result.
      } catch (error) {
        if (!errorCode(error, 'EEXIST')) throw error;
        const winner = await loadStaged(chain, row);
        if (!winner || !sameReceipt(winner.manifest.receipt, receipt)) throw conflict();
      }
      await syncDirectory(chain);
      // Persist parent directory entries as well on platforms supporting directory fsync.
      for (let depth = chain.length - 1; depth > 0; depth--) await syncDirectory(chain.slice(0, depth));
      return receipt;
    } finally {
      // Losers remove only their own exclusive candidate files; published bytes survive.
      await removeOwned(chain, published ? owned.filter(file => file.name === manifestName) : owned);
    }
  }
  async function findStaged(job: Job): Promise<StagingReceipt | null> {
    const row = await current(db, claimOf(job));
    const chain = await location(row, false);
    if (!chain) return null;
    return (await loadStaged(chain, row))?.manifest.receipt ?? null;
  }
  async function accepted(claim: Claim, supplied: StagingReceipt, tx: Prisma.TransactionClient = db): Promise<Job> {
    const row = await current(tx, claim);
    if (!sameReceipt(receiptFor(row), supplied)) throw conflict();
    return row;
  }
  async function readImage(row: Job): Promise<Image> {
    const chain = await location(row, false);
    const staged = chain && await loadStaged(chain, row);
    if (!staged) throw unsafe();
    return staged.image;
  }
  async function read(job: ImageLease): Promise<{ bytes: Buffer; mime: AssetMime }> {
    const claim = claimOf(job), receipt = receiptFor(job);
    const image = await readImage(await accepted(claim, receipt));
    return { bytes: image.original, mime: image.mime };
  }
  async function stored(tx: Prisma.TransactionClient, row: Job, receipt: StagingReceipt): Promise<string | null> {
    const mapping = await tx.imageJobStoredResult.findUnique({ where: { jobId: row.id }, include: { version: { include: { asset: true } } } });
    if (!mapping) return null;
    const version = mapping.version, asset = version.asset;
    const scheme = await tx.creationScheme.findUniqueOrThrow({ where: { id: row.batch.schemeId } });
    if (mapping.receiptKey !== receipt.key || mapping.checksum !== receipt.checksum
      || version.checksum !== receipt.checksum || version.bytes !== receipt.bytes || version.mime !== receipt.mime
      || version.createdById !== row.ownerId || asset.ownerId !== row.ownerId || asset.createdById !== row.ownerId
      || asset.visibility !== 'private' || asset.deletedAt || asset.schemeId !== scheme.id || asset.projectId !== scheme.projectId) throw conflict();
    const protection = await tx.assetReference.findFirst({ where: {
      assetVersionId: version.id, role: 'edit-source', description: 'Image task result ' + row.id,
      schemeId: scheme.id, createdById: row.ownerId, assetOwnerId: row.ownerId,
      assetProjectId: scheme.projectId, assetSchemeId: scheme.id,
    } });
    if (!protection) throw conflict();
    return version.id;
  }
  async function store(job: ImageLease): Promise<string> {
    const claim = claimOf(job), receipt = receiptFor(job), token = job.leaseToken;
    const row = await accepted(claim, receipt);
    liveSaving(row, token);
    const existing = await stored(db, row, receipt);
    if (existing) return identityWrite(db, async tx => {
      const latest = await accepted(claim, receipt, tx);
      liveSaving(latest, token);
      const id = await stored(tx, latest, receipt);
      if (!id) throw conflict();
      liveSaving(latest, token);
      return id;
    });

    // Image decode and both file writes stay outside the identity writer reservation.
    const image = await readImage(row);
    const root = await resolveAssetStorageRoot(db, options);
    const chain = await directories(path.join(root, 'assets'), true);
    const lease = await createAssetStorage(root).store(image);
    const versionId = randomUUID();
    let result: string;
    try {
      await checkDirectories(chain);
      await syncDirectory(await directories(path.join(root, 'assets', path.dirname(lease.file.storageKey)), false));
      for (let depth = chain.length; depth > 0; depth--) await syncDirectory(chain.slice(0, depth));
      result = await identityWrite(db, async tx => {
        const latest = await accepted(claim, receipt, tx);
        liveSaving(latest, token);
        const winner = await stored(tx, latest, receipt);
        if (winner) { liveSaving(latest, token); return winner; }
        const scheme = await tx.creationScheme.findUniqueOrThrow({ where: { id: latest.batch.schemeId } });
        const name = 'Image task result ' + latest.id;
        // No new model/account admission: revocation must not discard existing output.
        const asset = await tx.asset.create({ data: { name, description: '', visibility: 'private', ownerId: latest.ownerId, createdById: latest.ownerId, projectId: scheme.projectId, schemeId: scheme.id } });
        await tx.assetVersion.create({ data: { id: versionId, assetId: asset.id, number: 1, name, description: '', createdById: latest.ownerId, ...lease.file } });
        await tx.imageJobStoredResult.create({ data: { jobId: latest.id, assetVersionId: versionId, receiptKey: receipt.key, checksum: receipt.checksum } });
        // Protect the pending output in THIS transaction, not later in queue.complete.
        await tx.assetReference.create({ data: { assetVersionId: versionId, role: 'edit-source', description: name, schemeId: scheme.id, createdById: latest.ownerId,
          assetName: asset.name, assetDescription: asset.description, assetOwnerId: asset.ownerId, assetProjectId: asset.projectId, assetSchemeId: asset.schemeId } });
        liveSaving(latest, token); // Also fence expiry during transaction work, just before commit.
        return versionId;
      });
    } catch (error) {
      // A lost commit acknowledgement is ambiguous. Confirm no committed row owns our
      // keys before compensating; a failed confirmation deliberately retains the files.
      let uncommitted = false;
      try {
        uncommitted = !await db.assetVersion.findFirst({ where: { OR: [{ storageKey: lease.file.storageKey }, { previewKey: lease.file.previewKey }] }, select: { id: true } });
      } catch { /* Keep possible committed output; recovery may retry the mapping. */ }
      if (uncommitted) await lease.rollback();
      throw error;
    }
    if (result !== versionId) await lease.rollback(); // Another client's atomic mapping won.
    return result;
  }
  return { stage, read, store, findStaged };
}
