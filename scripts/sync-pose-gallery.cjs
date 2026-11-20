#!/usr/bin/env node
'use strict';
/**
 * Optional offline mount helper for ai-pose-gallery-zh.
 * Clones or updates the upstream reference gallery into a standalone directory
 * outside the TUHUI git repository so Docker images and git history stay lean.
 *
 * Usage:
 *   node scripts/sync-pose-gallery.cjs [target-dir]
 *
 * Then mount [target-dir] to /data/pose-gallery in Docker (or set MODEL_LIBRARY_DIR).
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoUrl = process.env.POSE_GALLERY_REPO || 'https://github.com/anhao/ai-pose-gallery-zh.git';
const targetDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data', 'pose-gallery'));

function run(cmd, args, cwd) {
  const res = spawnSync(cmd, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (res.error) throw res.error;
  if (res.status !== 0) process.exit(res.status || 1);
}

if (fs.existsSync(path.join(targetDir, '.git'))) {
  console.log(`Updating existing pose gallery mirror in ${targetDir}...`);
  run('git', ['pull', '--ff-only'], targetDir);
} else {
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  console.log(`Cloning ${repoUrl} (shallow) into ${targetDir}...`);
  run('git', ['clone', '--depth=1', repoUrl, targetDir], path.dirname(targetDir));
}

console.log('Done! Mount this folder to /data/pose-gallery or set MODEL_LIBRARY_DIR=' + targetDir);
