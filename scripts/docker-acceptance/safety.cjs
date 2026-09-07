'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const legacy = 'backend/prisma/migrations/20260822120000_remove_sales_analysis/migration.sql';
function safeNamespace(value) {
  if (typeof value !== 'string' || !/^aip-accept-\d{8}-[a-f0-9]{12}$/.test(value)) throw Error('Invalid acceptance namespace');
  return value;
}
function isSourceFile(p) {
  if (typeof p !== 'string' || p.includes('\\') || p.includes(':') || path.posix.normalize(p) !== p || p.startsWith('/') || p.split('/').some(s => ['..', '.git', '.local', 'node_modules', 'secrets'].includes(s) || s.startsWith('.env')) || /\.(?:env|db(?:-.*)?|sqlite3?(?:-.*)?|log|pem|key|pfx|p12)$/i.test(p)) return false;
  if (['Dockerfile', '.dockerignore', 'deploy/setup.cjs', 'deploy/compose.release.yaml', 'release/compatibility.json'].includes(p)) return true;
  if (/^(?:docker\/|deploy\/updater\/|backend\/(?:src|python|prisma)\/|frontend\/(?:src|public)\/|scripts\/release\/)/.test(p)) return true;
  return /^(?:backend\/(?:package(?:-lock)?\.json|tsconfig\.json)|frontend\/(?:package(?:-lock)?\.json|index\.html|tsconfig[^/]*\.json|[^/]+\.config\.[a-z]+))$/.test(p);
}
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function snapshotSource(root, destination, candidates) {
  root = fs.realpathSync(root);
  const rel = path.relative(root, path.resolve(destination)).replace(/\\/g, '/');
  if (!/^\.local\/docker-acceptance\/aip-accept-\d{8}-[a-f0-9]{12}\/context$/.test(rel)) throw Error('Refused snapshot outside fresh acceptance directory');
  if (fs.existsSync(destination)) throw Error('Snapshot destination already exists');
  fs.mkdirSync(destination, {
    recursive: true
  });
  const files = [];
  for (const p of [...new Set(candidates)].sort()) {
    if (!isSourceFile(p)) continue;
    const source = path.join(root, p);
    if (!fs.existsSync(source)) continue;
    const st = fs.lstatSync(source);
    if (!st.isFile() || st.isSymbolicLink() || fs.realpathSync(source).toLowerCase() !== path.resolve(source).toLowerCase()) throw Error('Unsafe source entry');
    const original = fs.readFileSync(source);
    let bytes = original;
    if (p === legacy) {
      if (sha(bytes) !== '40658adf5bc1f0da5150b387349eb9cae3fb9e2078874ede7d8f41ccdc6c708f') throw Error('Immutable legacy migration changed');
    } else if (p.endsWith('/migration.sql')) bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
    const target = path.join(destination, p);
    fs.mkdirSync(path.dirname(target), {
      recursive: true
    });
    fs.writeFileSync(target, bytes, {
      flag: 'wx'
    });
    files.push({
      path: p,
      sourceSha256: sha(original),
      snapshotSha256: sha(bytes)
    });
  }
  return {
    files,
    digest: sha(JSON.stringify(files)),
    sqlSourceFilesRewritten: false
  };
}
function assertOwnedContainer(info, runId, baselineIds) {
  safeNamespace(runId);
  if (!info || baselineIds.includes(info.Id) || info.Config?.Labels?.['com.ai-drawing.acceptance'] !== runId) throw Error('Refused action on a container outside this acceptance run');
}
module.exports = {
  safeNamespace,
  isSourceFile,
  snapshotSource,
  assertOwnedContainer
};
