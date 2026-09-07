'use strict';

// Workflows use JSON syntax, a YAML subset. Parse the actual Actions job graph,
// not comments/text, so trust-boundary assertions require no new YAML dependency.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const workflow = name => JSON.parse(fs.readFileSync(path.join(root, '.github/workflows', name + '.yml'), 'utf8'));
const step = (job, id) => {
  const found = job.steps.find(value => value.id === id);
  assert.ok(found, `missing ${id} step`);
  return found;
};

test('CI validates every push and pull request, and is callable at the caller commit', () => {
  const ci = workflow('checks');
  assert.deepEqual(ci.on, { push: {}, pull_request: {}, workflow_call: {} });
  assert.deepEqual(ci.permissions, { contents: 'read' });
  assert.equal(ci.jobs.checks['runs-on'], 'ubuntu-24.04');
  assert.equal(step(ci.jobs.checks, 'checkout').with.ref, '${{ github.sha }}');
});
test('CI uses Linux Node22 and preserves the reviewed per-package lifecycle policy', () => {
  const job = workflow('checks').jobs.checks;
  assert.equal(step(job, 'node').with['node-version'], '22');
  assert.equal(step(job, 'node').with['package-manager-cache'], false);
  assert.equal(job.env.npm_config_ignore_scripts, 'true');
  for (const scope of ['backend', 'frontend']) {
    const install = step(job, scope + '-dependencies');
    assert.equal(install['working-directory'], scope);
    assert.deepEqual(install.run.trim().split('\n'), [
      'npm ci --ignore-scripts --include=dev --include=optional',
      'node ../docker/build-dependency-policy.cjs ' + scope,
    ]);
  }
  assert.equal(step(job, 'tests').run, 'node scripts/test-local.cjs');
  assert.equal(step(job, 'build').run, 'node scripts/build-local.cjs');
});
test('ordinary checks have no publication steps, write permissions, secret inheritance, or registry login', () => {
  const ci = workflow('checks');
  assert.deepEqual(Object.keys(ci.jobs), ['checks']);
  const job = ci.jobs.checks;
  assert.equal(job.permissions, undefined);
  assert.equal(job.secrets, undefined);
  for (const value of job.steps) {
    if (value.uses) assert.match(value.uses, /^actions\/(checkout|setup-node)@[a-f0-9]{40}$/);
    if (value.with) assert.notEqual(value.with.push, true);
    assert.equal(value.env?.GH_TOKEN, undefined);
  }
});
test('stable release tests gate BOTH image builds using a same-source reusable workflow', () => {
  const release = workflow('release');
  assert.deepEqual(release.on, { push: { tags: ['v*'] } });
  assert.equal(release.jobs.checks.uses, './.github/workflows/checks.yml');
  assert.equal(release.jobs.checks.secrets, undefined);
  assert.deepEqual(release.jobs.publish.needs, ['checks']);
  assert.equal(step(release.jobs.publish, 'checkout').with.ref, '${{ github.sha }}');
  const job = release.jobs.publish;
  const metadata = step(job, 'metadata');
  assert.ok(job.steps.indexOf(metadata) < job.steps.indexOf(step(job, 'login')));
  assert.equal(metadata.env.RELEASE_TAG, '${{ github.ref_name }}');
  assert.equal(metadata.env.SOURCE_REVISION, '${{ github.sha }}');
  assert.ok(metadata.run.includes('node scripts/release/prepare-release.cjs'));
  assert.ok(metadata.run.includes('git rev-parse HEAD'));
  assert.equal(job.concurrency['cancel-in-progress'], false);
});
test('release images use separate GHCR repositories, root contexts, exact stable build identity, and no latest alias', () => {
  const job = workflow('release').jobs.publish;
  const app = step(job, 'app');
  const updater = step(job, 'updater');
  for (const image of [app, updater]) {
    assert.equal(image.with.context, '.');
    assert.equal(image.with.push, true);
    assert.match(image.uses, /^docker\/build-push-action@[a-f0-9]{40}$/);
    assert.equal(image.with.platforms, 'linux/amd64');
    assert.equal(image.with.tags.includes('latest'), false);
  }
  assert.equal(app.with.file, './Dockerfile');
  assert.equal(updater.with.file, './deploy/updater/Dockerfile');
  assert.equal(app.with.tags, '${{ steps.metadata.outputs.repository }}:${{ steps.metadata.outputs.tag }}');
  assert.equal(updater.with.tags, '${{ steps.metadata.outputs.updaterRepository }}:${{ steps.metadata.outputs.tag }}');
  assert.deepEqual(app.with['build-args'].split('\n'), [
    'RELEASE_TAG=${{ steps.metadata.outputs.tag }}',
    'RELEASE_REVISION=${{ steps.metadata.outputs.revision }}',
    'RELEASE_BUILT_AT=${{ steps.metadata.outputs.builtAt }}',
  ]);
});
test('release asset uses both action digests and is validated before GitHub release creation', () => {
  const job = workflow('release').jobs.publish;
  const manifest = step(job, 'manifest');
  assert.equal(manifest.env.APP_DIGEST, '${{ steps.app.outputs.digest }}');
  assert.equal(manifest.env.UPDATER_DIGEST, '${{ steps.updater.outputs.digest }}');
  assert.ok(manifest.run.includes('release-manifest.cjs create'));
  assert.ok(manifest.run.includes('--updater-digest "$UPDATER_DIGEST"'));
  const validate = step(job, 'validate-manifest');
  assert.ok(validate.run.includes('release-manifest.cjs validate'));
  const publish = step(job, 'github-release');
  assert.ok(job.steps.indexOf(step(job, 'updater')) < job.steps.indexOf(manifest));
  assert.ok(job.steps.indexOf(manifest) < job.steps.indexOf(validate));
  assert.ok(job.steps.indexOf(validate) < job.steps.indexOf(publish));
  assert.ok(publish.run.includes('gh release create "$RELEASE_TAG" .local/release/release-manifest.json'));
  assert.ok(publish.run.includes('--verify-tag'));
  assert.ok(publish.run.includes('--generate-notes'));
  assert.ok(publish.run.includes('node scripts/release/check-publication.cjs'));
  assert.ok(publish.run.includes('"$SOURCE_REVISION"'));
});
test('external actions are immutable commit pins and checkout never persists credentials', () => {
  for (const name of ['checks', 'release']) {
    for (const job of Object.values(workflow(name).jobs)) {
      for (const value of job.steps || []) {
        if (value.uses) assert.match(value.uses, /^[\w-]+\/[\w-]+@[a-f0-9]{40}$/);
        if (value.uses?.startsWith('actions/checkout@')) assert.equal(value.with['persist-credentials'], false);
      }
    }
  }
});

// Docker cannot run in this environment. These checks exercise its instruction
// wiring and the metadata CLI tests exercise generation; they are NOT image smoke tests.
function instructions() {
  return fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').replace(/\r\n/g, '\n')
    .replace(/\\\n\s*/g, ' ').split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}
test('runtime Docker instructions install release JSON and only the two planned operation helpers', () => {
  const lines = instructions();
  assert.ok(lines.includes('COPY --from=release-metadata /release/release.json /app/release.json'));
  const env = lines.filter(line => line.startsWith('ENV ')).join(' ');
  assert.ok(env.includes('APP_BUILD_INFO_FILE=/app/release.json'));
  assert.ok(lines.includes('COPY docker/ops/sqlite-snapshot.py docker/ops/migration-preflight.cjs /app/ops/'));
  assert.ok(lines.includes('COPY release/compatibility.json ./release/compatibility.json'));
  assert.ok(lines.includes('COPY backend/prisma/migrations ./backend/prisma/migrations'));
  assert.ok(lines.some(line => line.startsWith('RUN node scripts/release/build-metadata.cjs ') && line.includes('--output /release/release.json')));
  assert.ok(lines.includes('ARG NODE_IMAGE=node:22-bookworm-slim'));
  assert.equal(lines.some(line => /^ARG (DATA_EPOCH|RELEASE_DATA_EPOCH)/.test(line)), false);
});
test('Git attributes pin migration and release source checkouts to LF without a blanket conversion rule', () => {
  const { spawnSync } = require('node:child_process');
  const paths = [
    'backend/prisma/migrations/fixture/migration.sql', 'Dockerfile', 'deploy/updater/Dockerfile',
    'docker/docker-entrypoint.sh', 'docker/build-dependency-policy.cjs',
    'docker/ops/migration-preflight.cjs', 'docker/ops/sqlite-snapshot.py',
    'scripts/release/build-metadata.cjs', 'release/compatibility.json',
    '.github/workflows/checks.yml', '.github/workflows/release.yml',
  ];
  const result = spawnSync('git', ['check-attr', '-z', '--stdin', 'text', 'eol'], {
    cwd: root, input: paths.join('\0') + '\0', encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  const values = result.stdout.split('\0');
  const actual = [];
  for (let i = 0; i < values.length - 1; i += 3) actual.push(values.slice(i, i + 3));
  assert.deepEqual(actual, paths.flatMap(file => [[file, 'text', 'set'], [file, 'eol', 'lf']]));
});
test('CI checks migration LF bytes before dependency installation and tests', () => {
  const job = workflow('checks').jobs.checks;
  const check = step(job, 'migration-line-endings');
  assert.equal(check.run, 'node scripts/release/schema-fingerprint.cjs --line-endings lf');
  assert.ok(job.steps.indexOf(step(job, 'node')) < job.steps.indexOf(check));
  assert.ok(job.steps.indexOf(check) < job.steps.indexOf(step(job, 'backend-dependencies')));
  assert.ok(job.steps.indexOf(check) < job.steps.indexOf(step(job, 'tests')));
});

test('the exact immutable legacy SQL overrides generic LF attributes and passes through Git byte-for-byte', () => {
  const { spawnSync } = require('node:child_process');
  const sqlPath = 'backend/prisma/migrations/20260822120000_remove_sales_analysis/migration.sql';
  const sql = fs.readFileSync(path.join(root, sqlPath));
  const attribute = spawnSync('git', ['check-attr', '-z', 'text', 'eol', '--', sqlPath], {
    cwd: root, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(attribute.status, 0, attribute.stderr);
  assert.deepEqual(attribute.stdout.split('\0').slice(0, -1), [
    sqlPath, 'text', 'unset', sqlPath, 'eol', 'lf',
  ]);
  // No -w: hash-object only computes IDs; it does not write Git objects/index.
  const hash = args => {
    const result = spawnSync('git', ['-c', 'core.autocrlf=true', 'hash-object', '--stdin', ...args], {
      cwd: root, input: sql, encoding: 'utf8', timeout: 15000,
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(hash(['--path=' + sqlPath]), hash(['--no-filters']), '-text must prevent CRLF conversion even with core.autocrlf=true');
  assert.deepEqual(fs.readFileSync(path.join(root, sqlPath)), sql);
});

test('publication uncertainty stops the job before login or either image write, and the guard repeats before release creation', () => {
  const job = workflow('release').jobs.publish;
  const verify = step(job, 'verify-tag');
  const guard = 'node scripts/release/check-publication.cjs --repository "$GITHUB_REPOSITORY" --tag "$RELEASE_TAG" --revision "$SOURCE_REVISION"';
  assert.equal(verify.run, guard);
  assert.equal(verify.env.GH_TOKEN, '${{ secrets.GITHUB_TOKEN }}');
  assert.equal(verify.env.RELEASE_TAG, '${{ steps.metadata.outputs.tag }}');
  assert.equal(verify.env.SOURCE_REVISION, '${{ steps.metadata.outputs.revision }}');
  assert.equal(job['continue-on-error'], undefined);
  for (const id of ['verify-tag', 'login', 'app', 'updater', 'github-release']) {
    const value = step(job, id);
    assert.equal(value['continue-on-error'], undefined);
    assert.equal(value.if, undefined, 'publication steps must require previous-step success');
    if (id !== 'verify-tag') assert.ok(job.steps.indexOf(verify) < job.steps.indexOf(value));
  }
  const publicationCommands = step(job, 'github-release').run.split('\n');
  assert.equal(publicationCommands[0], guard);
  assert.ok(publicationCommands[1].startsWith('gh release create '));
});
