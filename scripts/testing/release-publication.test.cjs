'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const checker = () => require('../release/check-publication.cjs');
const root = path.resolve(__dirname, '../..');
const input = { repository: 'Owner/App', tag: 'v1.2.3', revision: '0123456789abcdef0123456789abcdef01234567' };
const token = 'fixture-only-not-a-real-credential';
const api = 'https://api.github.com/repos/owner/app';
const commitPath = api + '/commits/refs%2Ftags%2Fv1.2.3';
const releasePath = api + '/releases/tags/v1.2.3';
const inventoryPath = page => api + '/releases?per_page=100&page=' + page;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});
const matchingCommit = () => json({ sha: input.revision });
const missingRelease = () => json({ message: 'Not Found' }, 404);

function scenario(responses, overrides = {}) {
  const calls = [];
  let writes = 0;
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const next = responses[calls.length - 1];
    if (!next) throw new Error('Unexpected fixture request');
    return next(url, options);
  };
  return {
    calls,
    get writes() { return writes; },
    async check(values = input) {
      const result = await checker().checkPublication(values, {
        env: { GH_TOKEN: token }, fetchImpl, ...overrides,
      });
      // Represents the downstream permission boundary, not an actual write.
      writes += 1;
      return result;
    },
  };
}
async function denied(s, code, values = input) {
  await assert.rejects(s.check(values), error => {
    assert.equal(error.code, code);
    assert.equal(String(error.stack).includes(token), false);
    assert.equal(String(error.stack).includes('RAW_PROVIDER_SECRET'), false);
    return true;
  });
  assert.equal(s.writes, 0, 'a failed preflight must never reach a downstream write');
}

test('only matched source, an explicit release HTTP404 and a completed empty inventory permit publication', async () => {
  const s = scenario([matchingCommit, missingRelease, () => json([])]);
  assert.deepEqual(await s.check(), { repository: 'owner/app', tag: input.tag, revision: input.revision, releaseAbsent: true });
  assert.equal(s.writes, 1);
  assert.deepEqual(s.calls.map(call => call.url), [commitPath, releasePath, inventoryPath(1)]);
  for (const { options } of s.calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert.equal(options.headers.Accept, 'application/vnd.github+json');
    assert.ok(options.signal instanceof AbortSignal);
  }
});
for (const draft of [false, true]) {
  test(`release HTTP200 always blocks publication (draft=${draft})`, async () => {
    const s = scenario([matchingCommit, () => json({ id: 1, tag_name: input.tag, draft }, 200)]);
    await denied(s, 'RELEASE_EXISTS');
    assert.equal(s.calls.length, 2);
  });
}
for (const status of [204, 301, 302, 307, 401, 403, 429, 500, 503]) {
  test(`release lookup HTTP${status} is not proof of absence and blocks all writes`, async () => {
    const s = scenario([matchingCommit, () => status === 204 ? new Response(null, { status }) : json({ message: token }, status)]);
    await denied(s, 'GITHUB_LOOKUP_FAILED');
    assert.equal(s.calls.length, 2);
  });
}
for (const status of [302, 401, 403, 404, 429, 500]) {
  test(`tag lookup HTTP${status} fails before a release lookup or write`, async () => {
    const s = scenario([() => json({ message: token }, status)]);
    await denied(s, 'GITHUB_LOOKUP_FAILED');
    assert.equal(s.calls.length, 1);
  });
}
test('a moved tag SHA blocks before any release lookup or write', async () => {
  const s = scenario([() => json({ sha: 'f'.repeat(40) })]);
  await denied(s, 'TAG_MISMATCH');
  assert.equal(s.calls.length, 1);
});
for (const request of [0, 1, 2]) {
  test(`network exception at request ${request + 1} is sanitized and never treated as absence`, async () => {
    const replies = [matchingCommit, missingRelease, () => json([])];
    replies[request] = () => { throw new Error('RAW_PROVIDER_SECRET ' + token); };
    const s = scenario(replies);
    await denied(s, 'GITHUB_LOOKUP_FAILED');
    assert.equal(s.calls.length, request + 1);
  });
}
test('an existing draft found in the inventory blocks even when the tag endpoint returned 404', async () => {
  const s = scenario([matchingCommit, missingRelease, () => json([{ id: 2, tag_name: input.tag, draft: true }])]);
  await denied(s, 'RELEASE_EXISTS');
});
test('a matching release on a later inventory page blocks without following supplied URLs', async () => {
  const s = scenario([
    matchingCommit, missingRelease,
    () => json(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, tag_name: 'older-' + i, draft: false })), 200,
      { link: '<https://untrusted.invalid/steal>; rel="next"' }),
    () => json([{ id: 101, tag_name: input.tag, draft: true }]),
  ]);
  await denied(s, 'RELEASE_EXISTS');
  assert.deepEqual(s.calls.map(call => call.url), [commitPath, releasePath, inventoryPath(1), inventoryPath(2)]);
});
test('unrelated releases permit publication only after the inventory is exhausted', async () => {
  const s = scenario([matchingCommit, missingRelease, () => json([{ id: 1, tag_name: 'v1.2.2', draft: true }])]);
  await s.check();
  assert.equal(s.writes, 1);
});
for (const status of [301, 401, 403, 404, 429, 500]) {
  test(`inventory lookup HTTP${status} after a positive404 still fails closed`, async () => {
    const s = scenario([matchingCommit, missingRelease, () => json({ message: token }, status)]);
    await denied(s, 'GITHUB_LOOKUP_FAILED');
  });
}
test('a truncated bounded inventory is not evidence that a release is absent', async () => {
  const page = () => json(Array.from({ length: 100 }, (_, i) => ({ id: i + 1, tag_name: 'old-' + i, draft: false })));
  const s = scenario([matchingCommit, missingRelease, ...Array.from({ length: 10 }, () => page)]);
  await denied(s, 'PUBLICATION_CHECK_INCOMPLETE');
  assert.equal(s.calls.length, 12);
});
for (const reply of [() => new Response('{RAW_PROVIDER_SECRET ' + token), () => json(null), () => json([]), () => json({ sha: 123 })]) {
  test('malformed commit data is sanitized and cannot authorize publication', async () => {
    const s = scenario([reply]);
    await denied(s, 'GITHUB_RESPONSE_INVALID');
  });
}
for (const body of [null, { message: token }, [null], [{ id: 1 }]]) {
  test('malformed release inventory is not accepted as complete absence', async () => {
    const s = scenario([matchingCommit, missingRelease, () => json(body)]);
    await denied(s, 'GITHUB_RESPONSE_INVALID');
  });
}
test('bounded response bodies reject oversized but otherwise valid commit JSON', async () => {
  const s = scenario([() => json({ sha: input.revision, padding: 'x'.repeat(2 * 1024 * 1024) })]);
  await denied(s, 'GITHUB_RESPONSE_INVALID');
});
test('the deadline bounds a stalled fetch even when the injected transport ignores abort', { timeout: 2000 }, async () => {
  const s = scenario([() => new Promise(() => {})], { timeoutMs: 20 });
  await denied(s, 'PUBLICATION_CHECK_TIMEOUT');
  assert.equal(s.calls[0].options.signal.aborted, true);
});
test('the deadline also bounds response-body reads', { timeout: 2000 }, async () => {
  const s = scenario([() => new Response(new ReadableStream({ pull() { return new Promise(() => {}); } }))], { timeoutMs: 20 });
  await denied(s, 'PUBLICATION_CHECK_TIMEOUT');
  assert.equal(s.calls[0].options.signal.aborted, true);
});
for (const changes of [
  { tag: '1.2.3' }, { tag: 'v1.2.3-rc.1' }, { tag: 'v01.2.3' }, { tag: 'v1.2.3\n' },
  { revision: 'unknown' }, { revision: 'A'.repeat(40) }, { revision: input.revision + '\n' },
  { repository: 'https://untrusted.invalid/app' }, { repository: 'owner/app/../../other' },
  { repository: 'owner/app?access_token=secret' },
]) {
  test(`invalid publication input is rejected before fetch: ${JSON.stringify(changes)}`, async () => {
    const s = scenario([]);
    await denied(s, 'INVALID_PUBLICATION_INPUT', { ...input, ...changes });
    assert.equal(s.calls.length, 0);
  });
}
test('the token comes only from GH_TOKEN in the supplied environment', async () => {
  for (const env of [{}, { GH_TOKEN: '' }, { GH_TOKEN: 'has\r\nnewline' }, { GITHUB_TOKEN: token }]) {
    const s = scenario([], { env });
    await denied(s, 'PUBLICATION_TOKEN_MISSING');
    assert.equal(s.calls.length, 0);
  }
});

test('the executable CLI uses injected transport, exits nonzero on uncertainty, and never prints secrets', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'release-publication-cli-'));
  const preload = path.join(directory, 'fetch-fixture.cjs');
  // This fixture intercepts global fetch before the CLI loads. No remote calls.
  fs.writeFileSync(preload, `let calls = 0; globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return new Response(JSON.stringify({sha: process.env.FIXTURE_REVISION}));
    if (calls === 2) {
      if (process.env.FIXTURE_STATUS === 'throw') throw new Error('RAW_PROVIDER_SECRET ' + process.env.GH_TOKEN);
      return new Response(JSON.stringify({message: process.env.GH_TOKEN}), {status: Number(process.env.FIXTURE_STATUS)});
    }
    if (calls === 3) return new Response('[]');
    throw new Error('Unexpected fixture request');
  };`);
  const script = path.join(root, 'scripts/release/check-publication.cjs');
  for (const status of ['404', '200', '401', '403', '429', '500', 'throw']) {
    const result = spawnSync(process.execPath, ['--require', preload, script,
      '--repository', input.repository, '--tag', input.tag, '--revision', input.revision], {
      cwd: root, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, GH_TOKEN: token, FIXTURE_REVISION: input.revision, FIXTURE_STATUS: status },
    });
    if (status === '404') assert.equal(result.status, 0, result.stderr);
    else assert.equal(result.status, 1, result.stderr);
    assert.equal((result.stdout + result.stderr).includes(token), false);
    assert.equal((result.stdout + result.stderr).includes('RAW_PROVIDER_SECRET'), false);
    assert.equal(result.error, undefined);
  }
  const result = spawnSync(process.execPath, [script, '--token', token], {
    encoding: 'utf8', timeout: 15000, env: { ...process.env, GH_TOKEN: token },
  });
  assert.equal(result.status, 1);
  assert.equal((result.stdout + result.stderr).includes(token), false);
});
