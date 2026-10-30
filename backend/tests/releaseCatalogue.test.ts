import { createHash } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const repository = 'lc020425-lang/ai-drawing-platform';
const migrations = [{ name: '20261001_init', sha256: 'a'.repeat(64) }];
const current = { format: 1 as const, version: '1.1.0', revision: 'a'.repeat(40), builtAt: '2026-10-26T12:00:00Z',
  schemaFingerprint: createHash('sha256').update(JSON.stringify(migrations)).digest('hex'),
  dataEpoch: 'postgres-v1', buildType: 'release' as const, migrations };
function manifest(version = '1.2.0') { return { ...current, version, image: `ghcr.io/${repository}@sha256:${'b'.repeat(64)}` }; }
function release(version = '1.2.0', assets = true) { return { draft: false, prerelease: false, tag_name: `v${version}`,
  name: `Release ${version}`, body: '<script>notes</script>', published_at: current.builtAt,
  assets: assets ? [{ name: 'tuhui-release.json', id: 10, size: 2048 }] : [] }; }
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status }); }
let fetcher: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules(); vi.stubEnv('UPDATE_GITHUB_REPOSITORY', repository);
  vi.stubEnv('APP_EDITION', 'team');
  vi.stubEnv('UPDATE_GITHUB_TOKEN', 'test-private-catalogue-token'); vi.stubEnv('UPDATE_GITHUB_TOKEN_FILE', '');
  fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('release identity and compatibility', () => {
  it('accepts legacy manifests for team use and validates optional capability inventories', async () => {
    const c = await import('../src/services/releaseCatalogue');
    expect(c.validateReleaseManifest(manifest(), '1.2.0').capabilities).toBeUndefined();
    expect(c.validateReleaseManifest({ ...manifest(), capabilities: ['personal-edition-v1'] }, '1.2.0').capabilities).toEqual(['personal-edition-v1']);
    for (const capabilities of [null, 'personal-edition-v1', [1], ['personal-edition-v1', 'personal-edition-v1'], ['z', 'a'], ['bad capability'], Array.from({ length: 33 }, (_, i) => `feature-${i}`)]) {
      expect(() => c.validateReleaseManifest({ ...manifest(), capabilities }, '1.2.0')).toThrow();
    }
    expect(() => c.validateReleaseManifest({ ...manifest(), arbitrary: [] }, '1.2.0')).toThrow();
  });
  it('requires personal-edition support for personal updates while leaving the team legacy baseline compatible', async () => {
    const c = await import('../src/services/releaseCatalogue');
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(json(manifest()));
    expect((await c.getReleaseCatalogue(current)).latest?.compatible).toBe(true);
    vi.stubEnv('APP_EDITION', 'personal');
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(json(manifest()));
    const personal = await c.getReleaseCatalogue(current);
    expect(personal.latest?.compatible).toBe(false);
    expect(personal.latest?.reason).toContain('不支持个人版');
    // A team catalogue must never be reused after the access-policy changes.
    expect(fetcher).toHaveBeenCalledTimes(4);
    fetcher.mockResolvedValueOnce(json(release())).mockResolvedValueOnce(json(manifest()));
    await expect(c.freshRelease('1.2.0', current)).rejects.toThrow('不支持个人版');
    fetcher.mockResolvedValueOnce(json(release())).mockResolvedValueOnce(json({ ...manifest(), capabilities: ['personal-edition-v1'] }));
    expect((await c.freshRelease('1.2.0', current)).compatible).toBe(true);
  });
  it('compares stable versions numerically and rejects partial/prerelease/injected versions', async () => {
    const c = await import('../src/services/releaseCatalogue');
    expect(c.compareVersions('1.10.0', '1.9.9')).toBe(1);
    for (const v of ['1.0', '01.1.0', '1.2.3-beta', '1.2.3;id', '1.2.3\n']) expect(() => c.compareVersions(v, '1.0.0')).toThrow();
  });
  it('requires own immutable digest, coherent migration inventory, matching version and release build', async () => {
    const c = await import('../src/services/releaseCatalogue');
    expect(c.validateReleaseManifest(manifest(), '1.2.0').version).toBe('1.2.0');
    for (const patch of [{ image: 'ghcr.io/other/repo@sha256:' + 'b'.repeat(64) }, { image: 'ghcr.io/' + repository + ':latest' },
      { schemaFingerprint: 'c'.repeat(64) }, { dataEpoch: 'sqlite-v1' }, { version: '1.3.0' }, { buildType: 'source' }, { revision: 'unknown' }]) {
      expect(() => c.validateReleaseManifest({ ...manifest(), ...patch }, '1.2.0')).toThrow();
    }
  });
  it('never treats old unmanifested SQLite releases as installable', async () => {
    fetcher.mockResolvedValueOnce(json([release('1.0.0', false)]));
    const c = await import('../src/services/releaseCatalogue'); const status = await c.getReleaseCatalogue(current);
    expect(status).toMatchObject({ state: 'ready', latest: { compatible: false, version: '1.0.0' } });
    expect(status.latest?.reason).toContain('SQLite'); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('selects numerical latest, filters draft/prerelease, and caches a successful check', async () => {
    fetcher.mockResolvedValueOnce(json([release('1.9.0', false), { ...release('99.0.0'), draft: true },
      { ...release('88.0.0'), prerelease: true }, release('1.10.0', false)]));
    const c = await import('../src/services/releaseCatalogue');
    expect((await c.getReleaseCatalogue(current)).latest?.version).toBe('1.10.0');
    expect((await c.getReleaseCatalogue(current)).cached).toBe(true); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('reports no releases separately from an unavailable private repository', async () => {
    fetcher.mockResolvedValueOnce(json([])); const c = await import('../src/services/releaseCatalogue');
    expect(await c.getReleaseCatalogue(current)).toMatchObject({ state: 'ready', latest: null, releases: [] });
    fetcher.mockResolvedValueOnce(json({}, 404));
    expect(await c.getReleaseCatalogue(current, true)).toMatchObject({ state: 'error', stale: true });
  });
  it('does not misreport authentication/network errors as up-to-date', async () => {
    fetcher.mockResolvedValueOnce(json({}, 401)); const c = await import('../src/services/releaseCatalogue');
    const result = await c.getReleaseCatalogue(current); expect(result.state).toBe('error');
    expect(result.error).toContain('Token'); expect(result.latest).toBeNull(); expect(JSON.stringify(result)).not.toContain('test-private');
  });
  it('sends private auth only to api.github.com, never to the asset redirect host', async () => {
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(new Response(null, { status: 302,
      headers: { location: 'https://release-assets.githubusercontent.com/path?signature=redacted' } })).mockResolvedValueOnce(json(manifest()));
    const c = await import('../src/services/releaseCatalogue'); const status = await c.getReleaseCatalogue(current);
    expect(status.latest?.compatible).toBe(true);
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer test-private-catalogue-token');
    expect(fetcher.mock.calls[2][1].headers.Authorization).toBeUndefined();
    expect(JSON.stringify(status)).not.toContain('signature=');
  });
  it('rejects untrusted redirects and oversized asset payloads', async () => {
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(new Response(null, { status: 302,
      headers: { location: 'http://127.0.0.1/secrets' } }));
    const c = await import('../src/services/releaseCatalogue'); expect((await c.getReleaseCatalogue(current)).state).toBe('error');
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(json({ padding: 'x'.repeat(140_000) }));
    expect((await c.getReleaseCatalogue(current, true)).state).toBe('error');
  });
  it('blocks schema changes and source builds while still showing the release', async () => {
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(json(manifest()));
    const c = await import('../src/services/releaseCatalogue');
    const result = await c.getReleaseCatalogue({ ...current, schemaFingerprint: 'c'.repeat(64) });
    expect(result.latest).toMatchObject({ compatible: false }); expect(result.latest?.reason).toContain('迁移');
    fetcher.mockResolvedValueOnce(json([release()])).mockResolvedValueOnce(json(manifest()));
    expect((await c.getReleaseCatalogue({ ...current, revision: 'unknown', buildType: 'source' })).latest?.reason).toContain('源码构建');
  });
  it('revalidates exact selected release and rejects a disappearing or renamed target', async () => {
    fetcher.mockResolvedValueOnce(json(release('1.3.0'))).mockResolvedValueOnce(json(manifest('1.3.0')));
    const c = await import('../src/services/releaseCatalogue');
    await expect(c.freshRelease('1.2.0', current)).rejects.toThrow();
    expect(String(fetcher.mock.calls[0][0])).toContain('/releases/tags/v1.2.0');
  });
  it('retries a failed check after one minute rather than retaining its error for twenty minutes', async () => {
    vi.useFakeTimers();
    try {
      const c = await import('../src/services/releaseCatalogue');
      fetcher.mockRejectedValueOnce(new Error('offline'));
      expect((await c.getReleaseCatalogue(current)).state).toBe('error');
      fetcher.mockResolvedValueOnce(json([]));
      await vi.advanceTimersByTimeAsync(60_001);
      expect((await c.getReleaseCatalogue(current)).state).toBe('ready');
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });
  it('keeps local status immediate while GitHub refresh is pending and shares that refresh', async () => {
    let complete!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>(resolve => { complete = resolve; }));
    const c = await import('../src/services/releaseCatalogue');
    expect(c.readReleaseCatalogue(current).state).toBe('unchecked');
    expect(c.readReleaseCatalogue(current).state).toBe('unchecked');
    expect(fetcher).toHaveBeenCalledTimes(1);
    complete(json([]));
    await vi.waitFor(() => expect(c.readReleaseCatalogue(current).state).toBe('ready'));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
