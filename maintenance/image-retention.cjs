#!/usr/bin/env node
'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const INTERVAL_MS = 15 * 60_000;

async function runRetention({ apply = false, all = false }, service) {
  const scope = all ? 'all_unkept' : 'policy';
  if (!apply) return service.previewMediaCleanup(scope);
  return service.executeMediaCleanup({ scope, trigger: all ? 'manual' : 'auto' });
}
async function cleanup(options) {
  const load = (name) => require(path.join(process.cwd(), 'dist', name));
  const { prisma } = load('utils/prisma');
  try {
    const config = await prisma.siteConfig.findUnique({ where: { key: 'upload_dir' } });
    if (config?.value) load('services/imageStorage').setUploadDirectory(config.value);
    return await runRetention(options, load('services/mediaRetention'));
  } finally {
    await prisma.$disconnect();
  }
}
async function main() {
  const args = new Set(process.argv.slice(2));
  for (const arg of args)
    if (!['--apply', '--all', '--watch'].includes(arg)) throw new Error('Unknown argument: ' + arg);
  if (args.has('--watch') && args.has('--all'))
    throw new Error('A periodic task must never reset current images');
  if (!args.has('--watch')) {
    const result = await cleanup({ apply: args.has('--apply'), all: args.has('--all') });
    console.log(JSON.stringify(result));
    if (result.failed) process.exitCode = 1;
    return;
  }
  // ponytail: one Compose replica; stop it before running a manual reset.
  let stopping = false,
    timer;
  const stop = () => {
    stopping = true;
    clearTimeout(timer);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const tick = async () => {
    try {
      const result = await cleanup({ apply: true });
      console.log(JSON.stringify(result));
      if (result.failed) throw new Error('Some files could not be deleted');
      await fs.writeFile('/tmp/image-retention-last-success', new Date().toISOString());
    } catch (error) {
      console.error(JSON.stringify({ error: error.message, at: new Date().toISOString() }));
    }
    if (!stopping) timer = setTimeout(tick, INTERVAL_MS);
  };
  await tick();
}
module.exports = { runRetention };
if (require.main === module)
  main().catch((error) => {
    console.error(error.stack);
    process.exitCode = 1;
  });
