#!/usr/bin/env node
'use strict';

/**
 * Stage an offline release artifact and build the release image.
 *
 * Why: the dev worktree uses a symlinked node_modules, so a plain `docker build`
 * cannot copy dependencies. The audited source has the same dependency tree as
 * the currently deployed image (verified by comparing package.json), so the
 * image reuses that immutable dependency layer and replaces only compiled code,
 * migrations, the generated Prisma client and the frontend bundle.
 *
 * This script never talks to production. It writes `.release/` and builds a
 * local image tag.
 */
const { execFileSync } = require('node:child_process');
const { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const release = join(root, '.release');
const backend = join(root, 'backend');
const frontend = join(root, 'frontend');
// BuildKit interprets FROM sha256:<image ID> as a registry tag. Use the
// locally audited name, verifying its content ID before and after the build.
const baseImage = process.env.BASE_IMAGE || 'ai-drawing-platform:final-29d54f2';
const auditedBase = 'sha256:5fae32d5b8e0e7db36fbb22ffca6ac5c7072e58b2231d57465eafe339a94a508';
const tag = process.env.RELEASE_IMAGE || `ai-drawing-platform:offline-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;

function step(name, action) {
  process.stdout.write(`- ${name} ... `);
  const result = action();
  process.stdout.write('ok\n');
  return result;
}
function sh(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, stdio: 'pipe', encoding: 'utf8', ...options });
}

const revision = sh('git', ['rev-parse', 'HEAD']).trim();
if (sh('git', ['status', '--porcelain']).trim()) throw Error('Refusing a dirty source release');
const checkBase = () => { if (sh('docker',['image','inspect','--format','{{.Id}}',baseImage]).trim() !== auditedBase) throw Error('Unaudited dependency image'); };
checkBase();
const pkg = JSON.parse(sh('docker', ['run','--rm','--network','none','--entrypoint','cat',baseImage,'/app/backend/package.json']));
const dependencies = JSON.parse(readFileSync(join(backend,'package.json'),'utf8')).dependencies;
for (const name of new Set([...Object.keys(pkg.dependencies),...Object.keys(dependencies)])) {
  if (pkg.dependencies[name] !== dependencies[name]) throw Error('Base dependency mismatch: '+name);
}
step('clean compiled output', () => { rmSync(join(backend,'dist'),{recursive:true,force:true}); rmSync(join(frontend,'dist'),{recursive:true,force:true}); });
step('clean staging directory', () => rmSync(release, { recursive: true, force: true }));
mkdirSync(join(release, 'backend', 'node_modules', '@prisma'), { recursive: true });
mkdirSync(join(release, 'frontend'), { recursive: true });

step('generate Prisma client for the migrated schema', () => sh(
  join(backend, 'node_modules/.bin/prisma'), ['generate'],
  { cwd: backend, env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL || 'postgresql://unused@127.0.0.1:1/unused' } },
));

step('build backend', () => sh(join(backend, 'node_modules/.bin/tsc'), [], { cwd: backend }));
step('build frontend', () => sh('npm', ['run', 'build'], { cwd: frontend, env: { ...process.env, NODE_ENV: 'production' } }));

step('stage compiled backend, migrations and Prisma client', () => {
  cpSync(join(backend, 'dist'), join(release, 'backend', 'dist'), { recursive: true });
  cpSync(join(backend, 'prisma'), join(release, 'backend', 'prisma'), { recursive: true });
  cpSync(join(backend, 'python'), join(release, 'backend', 'python'), { recursive: true });
  cpSync(join(root, 'maintenance'), join(release, 'maintenance'), { recursive: true });
  cpSync(join(backend, 'node_modules/.prisma'), join(release, 'backend', 'node_modules/.prisma'), { recursive: true });
  cpSync(join(backend, 'node_modules/@prisma/client'), join(release, 'backend', 'node_modules/@prisma/client'), { recursive: true });
  cpSync(join(frontend, 'dist'), join(release, 'frontend', 'dist'), { recursive: true });
});

const metadata = step('write release metadata', () => {
  const output = join(release, 'release.json');
  sh('node', [join(root, 'scripts/release-metadata.cjs'),
    '--version', readFileSync(join(root, 'VERSION'), 'utf8').trim(),
    '--revision', revision,
    '--built-at', new Date().toISOString(),
    '--build-type', 'source',
    '--output', output]);
  return JSON.parse(readFileSync(output, 'utf8'));
});
writeFileSync(join(release, 'SOURCE-REVISION'), `${revision}\n`);

step('build image from the pinned dependency layer', () => sh(
  'docker', ['build', '--network=none', '--pull=false', '--build-arg', `BASE_IMAGE=${baseImage}`, '-f', 'docker/Dockerfile.offline', '-t', tag, '.'],
  { cwd: root, env: { ...process.env, DOCKER_BUILDKIT: '1' } },
));

// The image must carry exactly the staged revision, otherwise an operator may
// deploy a stale artifact.
checkBase();
const inImage = sh('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'cat', tag, '/app/release.json']);
const imageMeta = JSON.parse(inImage);
if (imageMeta.revision !== revision) throw new Error(`Image revision ${imageMeta.revision} does not match source ${revision}`);
if (!existsSync(join(release, 'frontend', 'dist', 'index.html'))) throw new Error('Frontend bundle missing');

const digest = sh('docker', ['image', 'inspect', '--format', '{{.Id}}', tag]).trim();
const manifest = {
  tag, imageId: digest, baseImage, baseId: auditedBase, revision,
  sourceTree: sh('git',['rev-parse','HEAD^{tree}']).trim(),
  retentionSha256: require('node:crypto').createHash('sha256').update(readFileSync(join(release,'maintenance/image-retention.cjs'))).digest('hex'),
  version: metadata.version, builtAt: metadata.builtAt,
  schemaFingerprint: metadata.schemaFingerprint,
  migrations: metadata.migrations.map(m => m.name),
};
writeFileSync(join(release, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
