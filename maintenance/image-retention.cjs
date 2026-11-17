#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const DAY_MS = 86_400_000;
const INTERVAL_MS = 15 * 60_000;
const DEFAULT_DAYS = 3;

function expiresBefore(record, cutoff) {
  return new Date(record.completedAt || record.createdAt).getTime() < cutoff.getTime();
}
function isRetainedGalleryAsset(record) {
  return Boolean(record && (record.kept === true || record.lifecycle === 'kept' || record.galleryGroupId));
}
function urlsIn(value) {
  return (JSON.stringify(value).match(/\/uploads\/[A-Za-z0-9_./%+-]+/g) || []);
}
async function scanFiles(root, directory = root) {
  const files = [];
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return files; throw error; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await scanFiles(root, target));
    else if (entry.isFile()) {
      try {
        const stat = await fs.lstat(target);
        if (stat.isFile()) files.push({ path: target, url: '/uploads/' + path.relative(root, target).split(path.sep).join('/'), bytes: stat.size, mtimeMs: stat.mtimeMs });
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    // Never follow symbolic links outside the upload directory.
  }
  return files;
}
function fileCanExpire(file, cutoff, protectedUrls, protectedPrefixes) {
  return file.mtimeMs < cutoff.getTime() && !protectedUrls.has(file.url)
    && !protectedPrefixes.some(prefix => file.url.startsWith(prefix));
}

async function cleanup({ apply = false, all = false } = {}) {
  const appRequire = name => require(path.join(process.cwd(), name));
  const { prisma } = appRequire('dist/utils/prisma');
  const { getUploadDirectory, setUploadDirectory } = appRequire('dist/services/imageStorage');
  try {
    const startedAt = new Date();
    const configs = await prisma.siteConfig.findMany({ where: { key: { in: ['upload_dir', 'image_retention_days'] } } });
    const config = Object.fromEntries(configs.map(row => [row.key, row.value]));
    const days = Number(config.image_retention_days ?? DEFAULT_DAYS);
    if (!Number.isSafeInteger(days) || days < 1) throw new Error('image_retention_days must be a positive integer');
    const cutoff = new Date(startedAt.getTime() - (all ? 0 : days * DAY_MS));
    setUploadDirectory(config.upload_dir || '');
    const root = getUploadDirectory();
    const [images, activeImages, turns, activeRuns, files] = await Promise.all([
      prisma.generatedImage.findMany({ where: { status: 'completed', OR: [{ imageUrl: { not: '' } }, { thumbnailUrl: { not: '' } }] }, select: { id: true, imageUrl: true, thumbnailUrl: true, storageDir: true, kept: true, lifecycle: true, galleryGroupId: true, createdAt: true, completedAt: true } }),
      prisma.generatedImage.findMany({ where: { status: { in: ['pending', 'running'] } }, select: { id: true, sourceImageUrl: true, jobPayload: true } }),
      prisma.imageChatTurn.findMany({ select: { id: true, sessionId: true, status: true, generationId: true, createdAt: true, completedAt: true, referenceImages: true, modelParts: true } }),
      prisma.agentRun.findMany({ where: { status: { notIn: ['completed', 'partial', 'failed', 'cancelled'] } }, select: { id: true } }),
      scanFiles(root),
    ]);
    const activeIds = new Set(activeImages.map(row => row.id));
    const activeSessions = new Set(turns.filter(turn => activeIds.has(turn.generationId) || ['pending', 'running'].includes(turn.status)).map(turn => turn.sessionId));
    const expiredTurns = turns.filter(turn => !activeSessions.has(turn.sessionId) && expiresBefore(turn, cutoff));
    const expiredTurnIds = new Set(expiredTurns.map(turn => turn.id));
    const protectedUrls = new Set(activeImages.flatMap(urlsIn));
    const protectedImageIds = new Set();
    const protectedPrefixes = [
      ...activeRuns.map(run => `/uploads/agent-inputs/${run.id}/`),
      ...[...activeSessions].map(id => `/uploads/image-chat/${id}/`),
    ];
    for (const turn of turns) {
      if (!expiredTurnIds.has(turn.id)) {
        urlsIn([turn.referenceImages, turn.modelParts]).forEach(url => protectedUrls.add(url));
        if (turn.generationId) protectedImageIds.add(turn.generationId);
      }
    }
    for (const image of images) {
      if (isRetainedGalleryAsset(image) || !expiresBefore(image, cutoff) || protectedImageIds.has(image.id)) {
        if (isRetainedGalleryAsset(image)) protectedImageIds.add(image.id);
        [image.imageUrl, image.thumbnailUrl].filter(Boolean).forEach(url => protectedUrls.add(url));
      }
    }
    // A worker writes UUID-named files before committing its completed row.
    for (const file of files) {
      const name = path.basename(file.path);
      if ([...activeIds].some(id => name.startsWith(id + '.'))) protectedUrls.add(file.url);
    }
    const differentRoots = images.filter(image => image.storageDir && path.resolve(image.storageDir) !== root);
    if (differentRoots.length) throw new Error(`Refusing cleanup: ${differentRoots.length} image records use a different upload directory`);
    const candidates = images.filter(image => !isRetainedGalleryAsset(image)
      && expiresBefore(image, cutoff)
      && !protectedImageIds.has(image.id)
      && ![image.imageUrl, image.thumbnailUrl].some(url => protectedUrls.has(url)));
    const fileByUrl = new Map(files.map(file => [file.url, file]));
    const candidateUrls = new Set(candidates.flatMap(image => [image.imageUrl, image.thumbnailUrl]).filter(Boolean));
    for (const turn of expiredTurns) urlsIn([turn.referenceImages, turn.modelParts]).forEach(url => candidateUrls.add(url));
    for (const file of files) if (fileCanExpire(file, cutoff, protectedUrls, protectedPrefixes)) candidateUrls.add(file.url);
    const plannedFiles = [...candidateUrls].filter(url => fileByUrl.has(url) && !protectedUrls.has(url)
      && !protectedPrefixes.some(prefix => url.startsWith(prefix)));
    const summary = {
      startedAt: startedAt.toISOString(), cutoff: cutoff.toISOString(), retentionDays: days,
      mode: all ? 'reset-current' : 'expire', apply, uploadRoot: root,
      scannedFiles: files.length, imageRecords: candidates.length, chatTurns: expiredTurns.length,
      plannedFiles: plannedFiles.length, plannedBytes: plannedFiles.reduce((sum, url) => sum + fileByUrl.get(url).bytes, 0),
      activeGenerations: activeImages.length, protectedFiles: files.filter(file => protectedUrls.has(file.url) || protectedPrefixes.some(prefix => file.url.startsWith(prefix))).length,
      deletedFiles: 0, deletedBytes: 0, discardedImages: 0, deletedChatTurns: 0, failures: 0,
    };
    if (!apply) return summary;
    const removed = new Set();
    for (const url of plannedFiles) {
      const file = fileByUrl.get(url);
      try {
        const stat = await fs.lstat(file.path);
        if (!stat.isFile() || stat.size !== file.bytes || stat.mtimeMs !== file.mtimeMs) {
          summary.failures += 1;
          continue;
        }
        await fs.unlink(file.path);
        removed.add(url);
        summary.deletedFiles += 1;
        summary.deletedBytes += file.bytes;
      } catch (error) {
        if (error.code === 'ENOENT') removed.add(url);
        else { summary.failures += 1; console.error(JSON.stringify({ file: url, error: error.message })); }
      }
    }
    const ready = candidates.filter(image => [image.imageUrl, image.thumbnailUrl].filter(Boolean)
      .every(url => !fileByUrl.has(url) || removed.has(url)));
    for (let offset = 0; offset < ready.length; offset += 200) {
      const batch = ready.slice(offset, offset + 200);
      const result = await prisma.generatedImage.updateMany({
        where: { status: 'completed', kept: false, lifecycle: { not: 'kept' }, galleryGroupId: null, OR: batch.map(image => ({ id: image.id, imageUrl: image.imageUrl, thumbnailUrl: image.thumbnailUrl })) },
        data: { lifecycle: 'discarded', discardedAt: startedAt, imageUrl: '', thumbnailUrl: '', isPublic: false },
      });
      summary.discardedImages += result.count;
      await prisma.agentShot.updateMany({ where: { generationId: { in: batch.map(image => image.id) } }, data: { imageUrl: '' } });
    }
    const readyTurns = expiredTurns.filter(turn => urlsIn([turn.referenceImages, turn.modelParts])
      .every(url => !fileByUrl.has(url) || removed.has(url) || protectedUrls.has(url)));
    for (let offset = 0; offset < readyTurns.length; offset += 200) {
      const ids = readyTurns.slice(offset, offset + 200).map(turn => turn.id);
      const [, result] = await prisma.$transaction([
        prisma.imageChatTurn.updateMany({ where: { parentTurnId: { in: ids } }, data: { parentTurnId: null } }),
        prisma.imageChatTurn.deleteMany({ where: { id: { in: ids }, status: { notIn: ['pending', 'running'] } } }),
      ]);
      summary.deletedChatTurns += result.count;
    }
    if (!config.image_retention_days) await prisma.siteConfig.upsert({ where: { key: 'image_retention_days' }, create: { key: 'image_retention_days', value: String(DEFAULT_DAYS) }, update: {} });
    return { ...summary, finishedAt: new Date().toISOString() };
  } finally { await prisma.$disconnect(); }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  for (const arg of args) if (!['--apply', '--all', '--watch'].includes(arg)) throw new Error('Unknown argument: ' + arg);
  if (args.has('--watch') && args.has('--all')) throw new Error('A periodic task must never reset current images');
  if (!args.has('--watch')) {
    const result = await cleanup({ apply: args.has('--apply'), all: args.has('--all') });
    console.log(JSON.stringify(result));
    if (result.failures) process.exitCode = 1;
    return;
  }
  // ponytail: one Compose replica; stop it before running a manual reset.
  let stopping = false, timer;
  const stop = () => { stopping = true; clearTimeout(timer); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const tick = async () => {
    try {
      const result = await cleanup({ apply: true });
      console.log(JSON.stringify(result));
      if (result.failures) throw new Error('Some files could not be deleted');
      await fs.writeFile('/tmp/image-retention-last-success', new Date().toISOString());
    } catch (error) { console.error(JSON.stringify({ error: error.message, at: new Date().toISOString() })); }
    if (!stopping) timer = setTimeout(tick, INTERVAL_MS);
  };
  await tick();
}
module.exports = { expiresBefore, isRetainedGalleryAsset, urlsIn, scanFiles, fileCanExpire };
if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });
