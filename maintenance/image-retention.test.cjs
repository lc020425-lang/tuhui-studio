'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { expiresBefore, urlsIn, scanFiles, fileCanExpire } = require('./image-retention.cjs');
(async () => {
  const cutoff = new Date('2026-10-17T08:00:00Z');
  assert.equal(expiresBefore({ createdAt: '2026-10-17T07:59:59Z' }, cutoff), true);
  assert.equal(expiresBefore({ createdAt: cutoff }, cutoff), false);
  assert.equal(expiresBefore({ createdAt: '2026-10-10', completedAt: '2026-10-20' }, cutoff), false);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'drawing-retention-'));
  try {
    const root = path.join(temp, 'uploads');
    await fs.mkdir(path.join(root, 'thumbnails'), { recursive: true });
    await fs.writeFile(path.join(root, 'old.png'), 'old');
    await fs.writeFile(path.join(root, 'fresh.png'), 'fresh');
    await fs.writeFile(path.join(root, 'thumbnails', 'old.webp'), 'thumb');
    await fs.writeFile(path.join(temp, 'outside.txt'), 'must survive');
    await fs.symlink(temp, path.join(root, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir');
    await fs.utimes(path.join(root, 'old.png'), 1, 1);
    const files = await scanFiles(root);
    assert.equal(files.length, 3, 'Must not follow a symbolic link outside uploads');
    const old = files.find(file => file.url === '/uploads/old.png');
    const fresh = files.find(file => file.url === '/uploads/fresh.png');
    assert.equal(fileCanExpire(old, cutoff, new Set(), []), true);
    assert.equal(fileCanExpire(fresh, cutoff, new Set(), []), false);
    assert.equal(fileCanExpire(old, cutoff, new Set([old.url]), []), false);
    assert.equal(fileCanExpire(old, cutoff, new Set(), ['/uploads/old']), false);
    assert.deepEqual(urlsIn({ payload: JSON.stringify({ sourceImageUrl: '/uploads/old.png?accessToken=secret' }) }), ['/uploads/old.png']);
    assert.equal(await fs.readFile(path.join(temp, 'outside.txt'), 'utf8'), 'must survive');
    console.log('PASS: 72-hour boundary, completion time, active references, fresh files, and symlink isolation');
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
