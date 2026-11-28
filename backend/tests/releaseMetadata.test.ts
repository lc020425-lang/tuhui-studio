import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const require = createRequire(import.meta.url);
const { createMetadata, main } = require('../../scripts/release-metadata.cjs');
const directories: string[] = [];
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const revision = 'a'.repeat(40);
const builtAt = '2026-10-26T10:00:00.000Z';
const image = `ghcr.io/lc020425-lang/tuhui-studio@sha256:${'b'.repeat(64)}`;

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'tuhui-release-'));
  directories.push(root);
  writeFileSync(path.join(root, 'VERSION'), '1.1.0\n');
  for (const [name, sql] of [['z_last', 'SELECT 2;\n'], ['0_init', 'SELECT 1;\r\n']]) {
    const directory = path.join(root, 'backend/prisma/migrations', name);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'migration.sql'), sql);
  }
  return root;
}

afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe('PostgreSQL release metadata', () => {
  it('hashes sorted migration names and exact Prisma SQL bytes reproducibly', () => {
    const root = fixture();
    const migrations = [
      { name: '0_init', sha256: sha('SELECT 1;\r\n') },
      { name: 'z_last', sha256: sha('SELECT 2;\n') },
    ];
    const first = createMetadata({ root, revision, builtAt });
    expect(first).toEqual({ format: 1, version: '1.1.0', revision, builtAt, schemaFingerprint: sha(JSON.stringify(migrations)), dataEpoch: 'postgres-v1', buildType: 'source', migrations, capabilities: ['personal-edition-v1'] });
    expect(createMetadata({ root, revision, builtAt })).toEqual(first);
    writeFileSync(path.join(root, 'backend/prisma/migrations/0_init/migration.sql'), 'SELECT 1;\n');
    expect(createMetadata({ root, revision, builtAt }).schemaFingerprint).not.toBe(first.schemaFingerprint);
  });

  it('requires a real commit, matching stable tag and immutable own image for install manifests', () => {
    const root = fixture();
    const options = { root, revision, builtAt, buildType: 'release', tag: 'v1.1.0', image };
    expect(createMetadata(options).image).toBe(image);
    for (const change of [
      { tag: 'v1.0.0' }, { tag: 'v1.1.0-beta.1' }, { version: '1.2.0' },
      { revision: 'unknown' }, { revision: 'abcd' }, { buildType: 'source' },
      { image: 'ghcr.io/lc020425-lang/tuhui-studio:latest' },
      { image: image.replace('lc020425-lang/', 'other-owner/') },
      { image: image.replace('@sha256:', '@sha512:') },
      { builtAt: '2026-02-31T10:00:00.000Z' }, { builtAt: '2026-10-26' },
    ]) expect(() => createMetadata({ ...options, ...change })).toThrow();
    writeFileSync(path.join(root, 'VERSION'), '999999999.1.0\n');
    expect(() => createMetadata({ root, revision, builtAt })).toThrow();
  });

  it('allows a source build with unknown commit while refusing a releaselike source manifest', () => {
    const root = fixture();
    const metadata = createMetadata({ root, builtAt });
    expect(metadata.revision).toBe('unknown');
    expect(metadata.buildType).toBe('source');
    expect(metadata.image).toBeUndefined();
    expect(() => createMetadata({ root, builtAt, buildType: 'release' })).toThrow();
    expect(() => createMetadata({ root, builtAt, image })).toThrow();
  });

  it('labels modified source inputs without letting them impersonate a release commit', () => {
    const root = fixture();
    const modified = revision + '-dirty.' + 'b'.repeat(12);
    expect(createMetadata({ root, revision: modified, builtAt }).revision).toBe(modified);
    expect(() => createMetadata({ root, revision: modified, builtAt, buildType: 'release' })).toThrow();
  });

  it('rejects missing migration SQL and symlinked files', context => {
    const root = fixture();
    const file = path.join(root, 'backend/prisma/migrations/0_init/migration.sql');
    rmSync(file);
    expect(() => createMetadata({ root, builtAt })).toThrow();
    try {
      symlinkSync(path.join(root, 'VERSION'), file);
    } catch (error) {
      // Windows may deny file symlinks when Developer Mode is disabled; Linux CI covers this branch.
      if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code || '')) {
        context.skip('Windows file symlink privilege unavailable; exercised in Linux verification');
      }
      throw error;
    }
    expect(() => createMetadata({ root, builtAt })).toThrow();
  });

  it('writes the same metadata from build arguments and rejects unknown/duplicate CLI flags', () => {
    const root = fixture();
    const output = path.join(root, 'release.json');
    const result = main(['--root', root, '--output', output], { APP_VERSION: '1.1.0', APP_REVISION: revision, APP_BUILD_TIME: builtAt, APP_BUILD_TYPE: 'source' });
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual(result);
    expect(() => main(['--root', root, '--unexpected', 'x'], {})).toThrow();
    expect(() => main(['--root', root, '--root', root], {})).toThrow();
    expect(() => main(['--root'], {})).toThrow();
  });

  it('publishes install manifests only after both image architectures and signing succeed', () => {
    const root = path.resolve(__dirname, '../..');
    const yaml = readFileSync(path.join(root, '.github/workflows/docker-image.yml'), 'utf8');
    const document = parseDocument(yaml);
    expect(document.errors).toEqual([]);
    const workflow = document.toJS();
    const jobs = workflow.jobs;
    expect(jobs.build.needs).toEqual(['quality', 'meta']);
    expect(jobs.quality.uses).toBe('./.github/workflows/quality.yml');
    expect(jobs.merge.needs).toEqual(['meta', 'build']);
    expect(jobs.attest.needs).toBe('merge');
    expect(jobs.release.needs).toEqual(['meta', 'merge', 'attest']);
    expect(jobs.release.if).toBe("github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')");
    expect(jobs.release.permissions).toEqual({ contents: 'write' });
    type ReleaseStep = { name?: string; id?: string; run?: string; with?: Record<string, unknown> };
    type ReleaseJob = { permissions?: { contents?: string }; steps: ReleaseStep[] };
    for (const [name, job] of Object.entries(jobs) as Array<[string, ReleaseJob]>) {
      if (name !== 'release') expect(job.permissions?.contents).not.toBe('write');
    }
    const publisher = (jobs.release.steps as ReleaseStep[]).find(step => step.name === 'Publish verified release')!;
    expect(publisher.run).toContain('--verify-tag');
    expect(publisher.run).toContain('CHANGELOG.md');
    expect(publisher.run).toContain('--notes-file');
    expect(publisher.run).toContain('cmp tuhui-release.json');
    expect(publisher.run).not.toContain('--clobber');
    const build = (jobs.build.steps as ReleaseStep[]).find(step => step.id === 'build')!;
    expect(build.with?.['build-args']).toContain('APP_REVISION=${{ github.sha }}');
    expect(build.with?.['build-args']).toContain('APP_BUILD_TIME=${{ needs.meta.outputs.built_at }}');
    const docker = readFileSync(path.join(root, 'Dockerfile'), 'utf8');
    expect(docker).toContain('node /src/scripts/release-metadata.cjs');
    expect(docker).toContain('--version "${APP_VERSION}"');
    expect(docker).toContain('--revision "${APP_REVISION}"');
    expect(docker).toContain('--built-at "${APP_BUILD_TIME}"');
    expect(docker).toContain('--build-type "${APP_BUILD_TYPE}"');
    expect(docker).toContain('--output /src/release.json');
    expect(docker).toContain('COPY --from=backend-build /src/release.json /app/release.json');
  });
});
