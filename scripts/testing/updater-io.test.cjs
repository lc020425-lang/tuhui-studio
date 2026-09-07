'use strict';

const {
  test
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createStore
} = require('../../deploy/updater/store.cjs');
const {
  createCommands
} = require('../../deploy/updater/docker.cjs');
const {
  createReleaseClient
} = require('../../deploy/updater/releases.cjs');
const {
  createUpdateServer
} = require('../../deploy/updater/http.cjs');
const repo = 'ghcr.io/lc020425-lang/ai-drawing-platform',
  image = repo + '@sha256:' + 'a'.repeat(64),
  id = 'b'.repeat(32);
test('atomic state and hold reject unknown ownership; safe recovery changes only own lock', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aip-update-state-'));
  fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify({
    format: 1
  }));
  const s = createStore(dir);
  s.write({
    format: 1,
    n: 2
  });
  assert.equal(s.read().n, 2);
  s.hold(id);
  assert.throws(() => s.release('c'.repeat(32)));
  assert.throws(() => s.hold('c'.repeat(32)));
  s.hold('c'.repeat(32), {
    previousId: id
  });
  s.release('c'.repeat(32));
  assert.ok(!fs.existsSync(path.join(dir, 'maintenance.lock')));
});
test('Docker adapter uses shell-free exact project/app scope and immutable image; no down/prune/volume commands', async () => {
  const calls = [];
  const d = createCommands({
    directory: '/opt/ai-drawing',
    project: 'aip-test',
    imageRepository: repo
  }, async args => {
    calls.push(args);
    return '';
  });
  await d.pull({
    image
  });
  await d.replace({
    image
  }, id);
  await d.backup(id, {
    image
  });
  await d.preflight({
    image
  }, id, 'upgrade');
  assert.ok(calls.every(args => !args.includes('down') && !args.includes('prune') && !args.includes('volume')));
  const up = calls.find(x => x.includes('up'));
  assert.deepEqual(up.slice(up.indexOf('up')), ['up', '-d', '--no-deps', '--pull', 'never', '--force-recreate', 'app']);
  assert.ok(up.includes('aip-test'));
  assert.ok(calls.find(x => x.includes('run')).includes('none'));
  await assert.rejects(d.pull({
    image: 'ubuntu:latest'
  }));
  await assert.rejects(d.backup('../sub2api', {
    image
  }));
});
test('GitHub reader validates asset id/tag and never forwards token to release asset redirect', async () => {
  const calls = [];
  const manifest = {
    format: 1,
    dataEpoch: 1,
    version: '1.2.3',
    revision: 'b'.repeat(40),
    builtAt: '2026-09-07T00:00:00Z',
    schemaFingerprint: 'c'.repeat(64),
    image
  };
  const fake = async (url, init) => {
    calls.push({
      url,
      init
    });
    if (calls.length === 1) return new Response(JSON.stringify({
      tag_name: 'v1.2.3',
      draft: false,
      prerelease: false,
      body: 'release notes',
      published_at: '2026-09-07T00:00:00Z',
      assets: [{
        name: 'release-manifest.json',
        id: 123
      }]
    }));
    if (calls.length === 2) return new Response('', {
      status: 302,
      headers: {
        location: 'https://release-assets.githubusercontent.com/file?signature=private'
      }
    });
    return new Response(JSON.stringify(manifest));
  };
  const c = createReleaseClient({
    repository: 'lc020425-lang/ai-drawing-platform',
    imageRepository: repo,
    token: 'private-secret',
    fetch: fake
  });
  assert.equal((await c.latest()).version, '1.2.3');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer private-secret');
  assert.equal(calls[2].init.headers.Authorization, undefined);
  assert.ok(calls.every(x => x.init.redirect === 'manual'));
});
test('GitHub reader refuses redirects outside vetted asset host without following them', async () => {
  let calls = 0;
  const c = createReleaseClient({
    repository: 'lc020425-lang/ai-drawing-platform',
    imageRepository: repo,
    fetch: async () => {
      calls++;
      return new Response('', {
        status: 302,
        headers: {
          location: 'http://169.254.169.254/secret'
        }
      });
    }
  });
  await assert.rejects(c.latest());
  assert.equal(calls, 1);
});
test('updater HTTP requires machine token, exact bodies and does not expose thrown details', async () => {
  let starts = 0;
  const server = createUpdateServer({
    token: 'a'.repeat(64),
    updater: {
      status: () => ({
        updater: {
          available: true
        }
      }),
      check: async () => {
        throw Error('raw secret');
      },
      start: async () => {
        starts++;
        return {};
      }
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    assert.equal((await fetch(base + '/v1/status')).status, 401);
    const headers = {
      Authorization: 'Bearer ' + 'a'.repeat(64),
      'Content-Type': 'application/json'
    };
    assert.equal((await fetch(base + '/v1/upgrade', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        version: '1.2.3',
        command: 'evil'
      })
    })).status, 400);
    assert.equal(starts, 0);
    const failed = await fetch(base + '/v1/check', {
      method: 'POST',
      headers,
      body: '{}'
    });
    assert.equal(failed.status, 503);
    assert.ok(!(await failed.text()).includes('raw secret'));
    assert.equal((await fetch(base + '/v1/status?url=evil', {
      headers
    })).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
