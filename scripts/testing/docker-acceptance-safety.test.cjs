'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  safeNamespace,
  isSourceFile,
  snapshotSource,
  assertOwnedContainer
} = require('../docker-acceptance/safety.cjs');
test('acceptance names and container stop scope cannot include existing projects', () => {
  const id = 'aip-accept-20260907-abcdef123456';
  assert.equal(safeNamespace(id), id);
  for (const x of ['sub2api', 'ai-drawing-platform', 'aip-accept-../../x', id + ';x']) assert.throws(() => safeNamespace(x));
  const info = {
    Id: 'new',
    Config: {
      Labels: {
        'com.ai-drawing.acceptance': id
      }
    }
  };
  assert.doesNotThrow(() => assertOwnedContainer(info, id, ['old']));
  assert.throws(() => assertOwnedContainer(info, id, ['new']));
  assert.throws(() => assertOwnedContainer({
    ...info,
    Config: {
      Labels: {}
    }
  }, id, []));
});
test('snapshot denylist protects real envs/data/dependencies regardless of Git mistakes', () => {
  for (const f of ['backend/.env', 'frontend/.env.local', 'backend/node_modules/x.js', 'backend/prisma/private.db', 'deploy/secrets/app.env', 'frontend/public/token.key', '.local/proof.json', 'backend/src/../../.env', 'D:/other/file', 'backend/uploads/a.png']) assert.equal(isSourceFile(f), false, f);
  for (const f of ['Dockerfile', 'docker/ops/migration-preflight.cjs', 'backend/src/app.ts', 'backend/prisma/migrations/20260907000000_a/migration.sql', 'frontend/src/main.tsx', 'frontend/package-lock.json', 'release/compatibility.json']) assert.equal(isSourceFile(f), true, f);
});
test('snapshot normalizes only copied nonlegacy SQL and refuses an existing destination', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-context-test-'));
  const sql = 'backend/prisma/migrations/20260907000000_a/migration.sql';
  fs.mkdirSync(path.dirname(path.join(root, sql)), {
    recursive: true
  });
  fs.writeFileSync(path.join(root, sql), 'SELECT 1;\r\n');
  const destination = path.join(root, '.local/docker-acceptance/aip-accept-20260907-abcdef123456/context');
  const result = snapshotSource(root, destination, [sql, 'backend/.env']);
  assert.equal(fs.readFileSync(path.join(root, sql), 'utf8'), 'SELECT 1;\r\n');
  assert.equal(fs.readFileSync(path.join(destination, sql), 'utf8'), 'SELECT 1;\n');
  assert.equal(result.files.length, 1);
  assert.throws(() => snapshotSource(root, destination, [sql]));
  assert.throws(() => snapshotSource(root, path.join(root, 'backend/overwritten'), [sql]));
});
test('snapshot excludes SQLite sidecars and lookalike top-level build files', () => {
  for (const p of ['backend/prisma/live.sqlite-wal', 'backend/prisma/live.sqlite3-shm', 'backend/prisma/live.db-journal', 'backend/prisma/live.sqlite3-wal', 'Dockerfile.private', '.dockerignore.private', 'frontend/package.json.private']) assert.equal(isSourceFile(p), false, p);
});
test('host Docker transport rejects remote named pipes as well as TCP and SSH', () => {
  const {
    environment
  } = require('../docker-acceptance/host.cjs');
  for (const endpoint of ['npipe:////remote-server/pipe/dockerDesktopLinuxEngine', 'tcp://127.0.0.1:2375', 'ssh://server', 'unix:///other.sock']) assert.throws(() => environment({
    endpoint,
    directory: os.tmpdir()
  }));
  assert.equal(environment({
    endpoint: 'npipe:////./pipe/dockerDesktopLinuxEngine',
    directory: os.tmpdir()
  }).DOCKER_HOST, 'npipe:////./pipe/dockerDesktopLinuxEngine');
});
