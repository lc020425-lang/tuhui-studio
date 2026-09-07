'use strict';

// These tests never start a server. Even accidental real transports cannot open a
// socket: use the repository fixture guard plus a stricter in-process TCP deny.
require('./offline-network.cjs');
const {
  test,
  mock,
  after
} = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const {
  EventEmitter
} = require('node:events');
const {
  PassThrough
} = require('node:stream');
const {
  createHash
} = require('node:crypto');
const {
  inflateSync
} = require('node:zlib');
let socketAttempts = 0;
mock.method(net.Socket.prototype, 'connect', () => {
  socketAttempts++;
  throw new Error('OFFLINE_HTTP_ACCEPTANCE: all sockets disabled');
});
after(() => {
  assert.equal(socketAttempts, 0, 'acceptance unit tests must use injected transport only');
  mock.restoreAll();
});
const modulePath = '../docker-acceptance/http-checks.cjs';
const BASE = 'http://127.0.0.1:45871';
const USER = '11111111-1111-4111-8111-111111111111';
const ASSET = '22222222-2222-4222-8222-222222222222';
const VERSION = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const TOKEN = 'offline.fixture.token';
const CREDENTIALS = {
  username: 'fixture-admin',
  password: 'fixture-password-not-a-real-secret'
};
const SESSION = {
  token: TOKEN,
  userId: USER
};
const SHA = '4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const PROOF = {
  format: 1,
  assetId: ASSET,
  versionId: VERSION,
  ownerId: USER,
  checksum: SHA,
  bytes: 70
};
const PAGES = ['/login', '/workspace', '/projects', '/asset-library', '/admin/dashboard'];
const HTML = '<!doctype html><html><head><script type="module" crossorigin src="/assets/index-fixture.js"></script></head><body><div id="root"></div></body></html>';
const CONTENT = `/api/assets/${ASSET}/versions/${VERSION}/content`;
const PRIVATE_HEADERS = {
  'content-type': 'image/png',
  'cache-control': 'private, no-store',
  vary: 'Authorization',
  'x-content-type-options': 'nosniff'
};
function driver(options) {
  return require(modulePath).createHttpChecks(options);
}
function reply(body, statusCode = 200, headers = {}) {
  const json = !Buffer.isBuffer(body) && typeof body !== 'string';
  return {
    statusCode,
    headers: {
      'content-type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
      ...headers
    },
    body: Buffer.isBuffer(body) ? body : Buffer.from(json ? JSON.stringify(body) : body)
  };
}
function record() {
  return {
    id: ASSET,
    name: 'Docker acceptance persistence proof',
    description: 'Fixture-only 1x1 PNG; retained for container replacement checks.',
    visibility: 'private',
    ownerId: USER,
    createdById: USER,
    projectId: null,
    schemeId: null,
    createdAt: '2026-09-07T00:00:00.000Z',
    updatedAt: '2026-09-07T00:00:00.000Z',
    versions: [{
      id: VERSION,
      assetId: ASSET,
      number: 1,
      name: 'Docker acceptance persistence proof',
      description: 'Fixture-only 1x1 PNG; retained for container replacement checks.',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: 70,
      checksum: SHA,
      createdById: USER,
      createdAt: '2026-09-07T00:00:00.000Z',
      contentPath: CONTENT,
      previewPath: `/api/assets/${ASSET}/versions/${VERSION}/preview`
    }]
  };
}
function parseUpload(request) {
  assert.ok(Buffer.isBuffer(request.body));
  const match = /^multipart\/form-data; boundary=([A-Za-z0-9-]+)$/.exec(request.headers['content-type']);
  assert.ok(match, 'multipart must have an explicit safe boundary');
  const chunks = request.body.toString('latin1').split('--' + match[1]);
  assert.equal(chunks.shift(), '');
  assert.equal(chunks.pop(), '--\r\n');
  const fields = {};
  let file;
  for (const chunk of chunks) {
    assert.ok(chunk.startsWith('\r\n') && chunk.endsWith('\r\n'));
    const divider = chunk.indexOf('\r\n\r\n');
    const head = chunk.slice(2, divider);
    const value = Buffer.from(chunk.slice(divider + 4, -2), 'latin1');
    const name = /name="([^"]+)"/.exec(head)[1];
    if (name === 'file') {
      assert.equal(file, undefined, 'exactly one file');
      assert.match(head, /filename="[A-Za-z0-9.-]+\.png"/);
      assert.match(head, /Content-Type: image\/png/i);
      file = value;
    } else {
      assert.equal(fields[name], undefined, 'no duplicate fields');
      fields[name] = value.toString('utf8');
    }
  }
  assert.deepEqual(fields, {
    name: 'Docker acceptance persistence proof',
    description: 'Fixture-only 1x1 PNG; retained for container replacement checks.',
    visibility: 'private'
  });
  assert.deepEqual(file, PNG);
  return file;
}
function fixture(state = {}) {
  state.current ??= {
    version: '0.0.1',
    revision: '0'.repeat(40),
    builtAt: '2026-09-07T00:00:00.000Z',
    schemaFingerprint: 'a'.repeat(64),
    dataEpoch: 1
  };
  state.account ??= {
    id: USER,
    username: CREDENTIALS.username,
    roles: ['user', 'admin'],
    isAdmin: true,
    dailyGenerationQuota: 50,
    createdAt: '2026-09-07T00:00:00.000Z',
    permissions: {},
    quota: {
      used: 0,
      limit: 50,
      remaining: 50
    }
  };
  const calls = [];
  async function transport(request) {
    calls.push(request);
    const url = new URL(request.url);
    const path = url.pathname;
    assert.ok(['127.0.0.1', '[::1]'].includes(url.hostname));
    assert.equal(url.search, '');
    assert.ok(request.signal instanceof AbortSignal);
    if (state.override) {
      const result = await state.override(request, calls);
      if (result !== undefined) return result;
    }
    if (request.method === 'GET' && PAGES.includes(path)) {
      assert.equal(request.headers.authorization, undefined, 'public HTML must not carry the session');
      return reply(HTML);
    }
    if (path === '/api/user-auth/login' && request.method === 'POST') {
      assert.deepEqual(JSON.parse(request.body.toString()), CREDENTIALS);
      return reply({
        ...SESSION,
        username: CREDENTIALS.username,
        adminToken: TOKEN,
        roles: ['user', 'admin'],
        isAdmin: true
      });
    }
    if (!request.headers.authorization) return reply({
      error: 'Sign in'
    }, state.anonymousStatus ?? 401);
    assert.equal(request.headers.authorization, 'Bearer ' + TOKEN);
    if (path === '/api/user-auth/me' && request.method === 'GET') return reply(state.account);
    if (path === '/api/admin/updates' && request.method === 'GET') return reply({
      current: state.current,
      updater: {
        configured: true,
        available: true
      },
      rollback: {
        available: false
      },
      release: {
        notes: TOKEN
      }
    });
    if (path === '/api/assets' && request.method === 'POST') {
      assert.equal(new URL(calls.at(-2).url).pathname, '/api/admin/updates', 'fixture attestation must immediately precede the write');
      state.source = parseUpload(request);
      state.record = record();
      return reply(state.record, 201);
    }
    if (path === '/api/assets/' + ASSET && request.method === 'GET') return state.record ? reply(state.record) : reply({
      error: 'Missing record'
    }, 404);
    if (path === CONTENT && request.method === 'GET') return state.source ? reply(state.source, 200, PRIVATE_HEADERS) : reply({
      error: 'Missing source'
    }, 404);
    assert.fail('Unexpected acceptance route/method');
  }
  return {
    state,
    calls,
    transport
  };
}
function persisted(overrides = {}) {
  return fixture({
    record: record(),
    source: Buffer.from(PNG),
    ...overrides
  });
}
function paths(calls) {
  return calls.map(call => `${call.method} ${new URL(call.url).pathname}`);
}
async function rejectsSafely(action, code) {
  await assert.rejects(action, error => {
    assert.equal(error.name, 'HttpAcceptanceError');
    if (code) assert.equal(error.code, code);
    assert.equal(error.cause, undefined);
    const exposed = [error.message, error.stack, JSON.stringify(error)].join('\n');
    for (const value of [TOKEN, CREDENTIALS.password, 'SECRET_SERVER_BODY', 'SECRET_TRANSPORT_FAILURE']) assert.ok(!exposed.includes(value), 'no secrets/raw exceptions in errors');
    return true;
  });
}
test('exports the controller interface without executing transport', () => {
  const fs = require('node:fs');
  assert.ok(fs.existsSync(require('node:path').resolve(__dirname, modulePath)), 'HTTP acceptance driver implementation is missing');
  const api = require(modulePath);
  for (const method of ['login', 'createProof', 'verifyProof', 'createHttpChecks', 'validateBaseUrl']) assert.equal(typeof api[method], 'function');
});
test('all entry points reject unsafe origins before even calling injected transport', async () => {
  const calls = [];
  const api = driver({
    transport: request => {
      calls.push(request);
      throw new Error('must not run');
    }
  });
  for (const base of ['https://127.0.0.1:45871', 'http://example.com:45871', 'http://0.0.0.0:45871', 'http://192.168.1.2:45871', 'http://127.0.0.1:3001', 'http://127.0.0.1:5173', 'http://localhost:3001', 'http://[::1]:5173', 'http://127.0.0.1', 'http://localhost', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://user:password@127.0.0.1:45871', BASE + '/api', BASE + '/..', BASE + '?token=' + TOKEN, BASE + '#fragment', BASE + '/?x=1', BASE + '/#', BASE + '\\@example.com', ' ' + BASE, BASE + '\n', 'http://localhost.evil:45871', 'http://127.1:45871', 'http://2130706433:45871', 'http://0x7f000001:45871', 'http://127.0.0.01:45871', 'http://[::ffff:127.0.0.1]:45871', 'http://localhost.:45871', null, {}]) {
    await rejectsSafely(() => api.login(base, CREDENTIALS), 'UNSAFE_BASE_URL');
    await rejectsSafely(() => api.createProof(base, SESSION), 'UNSAFE_BASE_URL');
    await rejectsSafely(() => api.verifyProof(base, SESSION, PROOF), 'UNSAFE_BASE_URL');
  }
  assert.equal(calls.length, 0);
});
test('loopback aliases are pinned to numeric addresses and login returns only token/userId', async () => {
  for (const base of [BASE, BASE + '/', 'http://localhost:45871', 'http://[::1]:45871', 'http://127.0.0.1:80']) {
    const f = fixture();
    const session = await driver({
      transport: f.transport
    }).login(base, CREDENTIALS);
    assert.deepEqual(session, SESSION);
    assert.deepEqual(paths(f.calls), ['GET /login', 'POST /api/user-auth/login', 'GET /api/user-auth/me', 'GET /api/admin/updates']);
    assert.ok(f.calls.every(call => !call.url.includes('localhost')));
    assert.equal(f.calls[1].headers['content-type'], 'application/json');
  }
});
test('invalid credentials and session data cannot reach transport', async () => {
  const f = fixture();
  const api = driver({
    transport: f.transport
  });
  for (const credentials of [null, {}, {
    username: 'x',
    password: 'ok'
  }, {
    username: 'a/b',
    password: 'ok'
  }, {
    username: 'fixture-admin',
    password: ''
  }, {
    username: 'fixture-admin',
    password: '\u4e00'.repeat(25)
  }]) {
    await rejectsSafely(() => api.login(BASE, credentials), 'INVALID_CREDENTIALS');
  }
  for (const session of [null, {}, {
    token: TOKEN,
    userId: 'not-an-id'
  }, {
    token: TOKEN + '\r\nHost: evil',
    userId: USER
  }]) {
    await rejectsSafely(() => api.createProof(BASE, session), 'INVALID_SESSION');
    await rejectsSafely(() => api.verifyProof(BASE, session, PROOF), 'INVALID_SESSION');
  }
  assert.equal(f.calls.length, 0);
});
test('authoritative account must be the same current administrator', async () => {
  for (const change of [{
    isAdmin: false
  }, {
    roles: ['user']
  }, {
    id: OTHER
  }, {
    roles: 'admin'
  }]) {
    const f = fixture();
    Object.assign(f.state.account, change);
    await rejectsSafely(() => driver({
      transport: f.transport
    }).login(BASE, CREDENTIALS), 'ADMIN_REQUIRED');
    await rejectsSafely(() => driver({
      transport: f.transport
    }).createProof(BASE, SESSION), 'ADMIN_REQUIRED');
    assert.ok(!paths(f.calls).includes('POST /api/assets'));
  }
});
test('only exact zero-revision stable fixture versions attest writes, not release metadata', async () => {
  for (const current of [null, {}, {
    version: '0.0.1',
    revision: 'a'.repeat(40)
  }, {
    version: '0.0.1',
    revision: '0'.repeat(39)
  }, ...['0.0.0', '0.0.5', '1.0.0', 'v0.0.1', '0.0.1-dev', '0.0.1+fixture', '0.0.01', '0.0.1\n'].map(version => ({
    version,
    revision: '0'.repeat(40)
  }))]) {
    const f = fixture();
    f.state.current = current;
    await rejectsSafely(() => driver({
      transport: f.transport
    }).createProof(BASE, SESSION), 'NOT_FIXTURE');
    assert.ok(!paths(f.calls).some(path => path.startsWith('POST')));
  }
  for (const version of ['0.0.1', '0.0.2', '0.0.3', '0.0.4']) {
    const f = persisted();
    f.state.current.version = version;
    assert.equal((await driver({
      transport: f.transport
    }).verifyProof(BASE, SESSION, PROOF)).current.version, version);
  }
});
test('login attestation is not cached as permission for a later write', async () => {
  const f = fixture();
  const api = driver({
    transport: f.transport
  });
  const session = await api.login(BASE, CREDENTIALS);
  f.state.current.revision = 'a'.repeat(40);
  await rejectsSafely(() => api.createProof(BASE, session), 'NOT_FIXTURE');
  assert.ok(!paths(f.calls).includes('POST /api/assets'));
});
test('createProof uploads a valid real PNG and checks independent record and source reads', async () => {
  const f = fixture();
  const proof = await driver({
    transport: f.transport
  }).createProof(BASE, SESSION);
  assert.deepEqual(proof, PROOF);
  assert.equal(createHash('sha256').update(f.state.source).digest('hex'), SHA);
  // Verify PNG framing, every CRC and decoded pixel independently of the driver.
  assert.equal(f.state.source.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  const types = [];
  for (let offset = 8; offset < f.state.source.length;) {
    const size = f.state.source.readUInt32BE(offset);
    const type = f.state.source.toString('ascii', offset + 4, offset + 8);
    types.push(type);
    const data = f.state.source.subarray(offset + 8, offset + 8 + size);
    let crc = 0xffffffff;
    for (const byte of f.state.source.subarray(offset + 4, offset + 8 + size)) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0);
    }
    assert.equal((crc ^ 0xffffffff) >>> 0, f.state.source.readUInt32BE(offset + size + 8));
    if (type === 'IHDR') assert.equal(data.toString('hex'), '00000001000000010806000000');
    if (type === 'IDAT') assert.deepEqual([...inflateSync(data)], [0, 255, 0, 0, 255]);
    offset += size + 12;
  }
  assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND']);
  assert.equal(paths(f.calls).filter(path => path.startsWith('POST')).length, 1);
  assert.ok(f.calls.some(call => call.url.endsWith('/api/assets/' + ASSET) && call.headers.authorization));
  assert.ok(f.calls.some(call => call.url.endsWith(CONTENT) && call.headers.authorization));
  assert.ok(f.calls.some(call => call.url.endsWith(CONTENT) && !call.headers.authorization));
  assert.ok(!JSON.stringify(proof).includes(TOKEN));
});
test('a new driver verifies serialized proof against fresh post-replacement reads without writes', async () => {
  const f = fixture();
  const proof = await driver({
    transport: f.transport
  }).createProof(BASE, SESSION);
  const replacement = fixture({
    record: structuredClone(f.state.record),
    source: Buffer.from(f.state.source)
  });
  replacement.state.current.version = '0.0.2';
  const evidence = await driver({
    transport: replacement.transport
  }).verifyProof(BASE, {
    ...SESSION
  }, JSON.parse(JSON.stringify(proof)));
  assert.equal(evidence.verified, true);
  assert.deepEqual(evidence.current, {
    version: '0.0.2',
    revision: '0'.repeat(40)
  });
  assert.deepEqual(evidence.account, {
    userId: USER,
    isAdmin: true
  });
  assert.deepEqual(evidence.pages.map(page => page.path), PAGES);
  for (const page of evidence.pages) {
    assert.equal(page.statusCode, 200);
    assert.equal(page.checksum, createHash('sha256').update(HTML).digest('hex'));
  }
  assert.deepEqual(evidence.asset, {
    ...PROOF,
    recordVerified: true,
    sourceVerified: true,
    privateVerified: true
  });
  assert.ok(replacement.calls.every(call => call.method === 'GET'));
  assert.ok(!JSON.stringify(evidence).includes(TOKEN));
});
test('proof cannot smuggle arbitrary identifiers, checksums, URLs or secrets into reads/receipts', async () => {
  for (const change of [{
    assetId: '../user-auth/me'
  }, {
    versionId: 'https://example.com'
  }, {
    ownerId: OTHER
  }, {
    checksum: 'a'.repeat(64)
  }, {
    bytes: 71
  }, {
    format: 2
  }, {
    token: TOKEN
  }]) {
    const f = persisted();
    await rejectsSafely(() => driver({
      transport: f.transport
    }).verifyProof(BASE, SESSION, {
      ...PROOF,
      ...change
    }), 'INVALID_PROOF');
    assert.equal(f.calls.length, 0);
  }
});
test('missing or changed DB asset/version records fail even when original bytes remain', async () => {
  const changes = [row => {
    row.ownerId = OTHER;
  }, row => {
    row.createdById = OTHER;
  }, row => {
    row.visibility = 'internal';
  }, row => {
    row.projectId = OTHER;
  }, row => {
    row.name = 'changed';
  }, row => {
    row.versions = [];
  }, row => {
    row.versions[0].assetId = OTHER;
  }, row => {
    row.versions[0].number = 2;
  }, row => {
    row.versions[0].checksum = 'a'.repeat(64);
  }, row => {
    row.versions[0].bytes = 71;
  }, row => {
    row.versions[0].width = 2;
  }, row => {
    row.versions[0].mime = 'image/jpeg';
  }, row => {
    row.versions[0].contentPath = 'https://example.com/' + TOKEN;
  }, row => {
    row.versions[0].previewPath = '/api/generate';
  }];
  for (const change of changes) {
    const f = persisted();
    change(f.state.record);
    await rejectsSafely(() => driver({
      transport: f.transport
    }).verifyProof(BASE, SESSION, PROOF), 'ASSET_RECORD_MISMATCH');
    assert.ok(!paths(f.calls).includes('GET ' + CONTENT));
  }
  const missing = persisted({
    record: null
  });
  await rejectsSafely(() => driver({
    transport: missing.transport
  }).verifyProof(BASE, SESSION, PROOF), 'HTTP_STATUS');
});
test('missing, corrupted or incorrectly served source bytes do not pass persistence', async () => {
  for (const source of [null, Buffer.alloc(70), PNG.subarray(0, 69)]) {
    const f = persisted({
      source
    });
    await rejectsSafely(() => driver({
      transport: f.transport
    }).verifyProof(BASE, SESSION, PROOF), source ? 'ASSET_SOURCE_MISMATCH' : 'HTTP_STATUS');
  }
  for (const header of [{
    'content-type': 'text/html'
  }, {
    'cache-control': 'public'
  }, {
    vary: 'Accept'
  }, {
    'x-content-type-options': ''
  }]) {
    const f = persisted({
      override: request => request.url.endsWith(CONTENT) && request.headers.authorization ? reply(PNG, 200, {
        ...PRIVATE_HEADERS,
        ...header
      }) : undefined
    });
    await rejectsSafely(() => driver({
      transport: f.transport
    }).verifyProof(BASE, SESSION, PROOF), 'ASSET_SOURCE_MISMATCH');
  }
});
test('private record and source must not become anonymously accessible', async () => {
  for (const path of ['/api/assets/' + ASSET, CONTENT]) {
    const f = persisted({
      override: request => new URL(request.url).pathname === path && !request.headers.authorization ? reply('SECRET_SERVER_BODY') : undefined
    });
    await rejectsSafely(() => driver({
      transport: f.transport
    }).verifyProof(BASE, SESSION, PROOF), 'HTTP_STATUS');
  }
});
test('only real built frontend HTML is accepted, without executing scripts or visiting links', async () => {
  for (const response of [reply({
    ok: true
  }), reply('<!doctype html><html>error</html>'), reply(HTML.replace('/assets/index-fixture.js', '/src/main.tsx')), reply(HTML.replace('id="root"', 'id="other"')), reply(HTML.replace('</head>', '<script src="/@vite/client"></script></head>'))]) {
    const f = fixture({
      override: request => request.url.endsWith('/login') ? response : undefined
    });
    await rejectsSafely(() => driver({
      transport: f.transport
    }).login(BASE, CREDENTIALS), 'FRONTEND_HTML_INVALID');
    assert.equal(f.calls.length, 1, 'do not submit credentials after a failed login page check');
  }
  for (const page of PAGES.slice(1)) {
    const f = fixture({
      override: request => request.url.endsWith(page) ? reply('not the frontend') : undefined
    });
    await rejectsSafely(() => driver({
      transport: f.transport
    }).createProof(BASE, SESSION), 'FRONTEND_HTML_INVALID');
    assert.ok(!paths(f.calls).includes('POST /api/assets'));
  }
});
test('redirects, HTTP errors, malformed JSON and raw transport errors are sanitized, not retried', async () => {
  for (const [response, code] of [[reply('SECRET_SERVER_BODY', 302, {
    location: 'https://example.com/' + TOKEN
  }), 'REDIRECT_REFUSED'], [reply('SECRET_SERVER_BODY', 500), 'HTTP_STATUS'], [reply('SECRET_SERVER_BODY', 429), 'HTTP_STATUS']]) {
    const calls = [];
    await rejectsSafely(() => driver({
      transport: async request => {
        calls.push(request);
        return response;
      }
    }).login(BASE, CREDENTIALS), code);
    assert.equal(calls.length, 1);
  }
  await rejectsSafely(() => driver({
    transport: () => {
      throw new Error('SECRET_TRANSPORT_FAILURE ' + CREDENTIALS.password);
    }
  }).login(BASE, CREDENTIALS), 'REQUEST_FAILED');
  const f = fixture({
    override: request => request.url.endsWith('/api/user-auth/login') ? reply('SECRET_SERVER_BODY ' + TOKEN, 200, {
      'content-type': 'application/json'
    }) : undefined
  });
  await rejectsSafely(() => driver({
    transport: f.transport
  }).login(BASE, CREDENTIALS), 'INVALID_RESPONSE');
});
test('malformed login responses cannot manufacture an admin session', async () => {
  for (const body of [{
    ...SESSION,
    token: TOKEN + '\r\n'
  }, {
    ...SESSION,
    userId: 'invalid'
  }, {
    user: SESSION
  }, {
    ...SESSION,
    isAdmin: false,
    roles: ['user']
  }]) {
    const f = fixture({
      override: request => request.url.endsWith('/api/user-auth/login') ? reply(body) : undefined
    });
    await rejectsSafely(() => driver({
      transport: f.transport
    }).login(BASE, CREDENTIALS));
    assert.ok(!paths(f.calls).includes('POST /api/assets'));
  }
});
test('response sizes and declared lengths are bounded even with an injected transport', async () => {
  for (const response of [reply(Buffer.alloc(257)), reply(HTML, 200, {
    'content-length': '257'
  })]) {
    await rejectsSafely(() => driver({
      maxResponseBytes: 256,
      transport: async () => response
    }).login(BASE, CREDENTIALS), 'RESPONSE_TOO_LARGE');
  }
  for (const options of [{
    timeoutMs: 0
  }, {
    timeoutMs: Infinity
  }, {
    timeoutMs: 30001
  }, {
    maxResponseBytes: 1024 * 1024 + 1
  }]) {
    assert.throws(() => driver(options), error => error.code === 'INVALID_OPTIONS');
  }
});
test('a transport that never settles is aborted at the total deadline', {
  timeout: 2000
}, async () => {
  let signal;
  let count = 0;
  await rejectsSafely(() => driver({
    timeoutMs: 20,
    transport: request => {
      signal = request.signal;
      count++;
      return new Promise(() => {});
    }
  }).login(BASE, CREDENTIALS), 'REQUEST_TIMEOUT');
  assert.equal(count, 1);
  assert.equal(signal.aborted, true);
});
function fakeNative(t, respond) {
  const calls = [];
  t.mock.method(http, 'request', (url, options, callback) => {
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.equal(options.agent, false, 'no proxy/global agent or connection reuse');
    assert.ok(options.maxHeaderSize <= 16384);
    const request = new EventEmitter();
    request.destroy = () => {};
    request.end = () => queueMicrotask(() => respond(callback, options));
    calls.push({
      url,
      options
    });
    return request;
  });
  return calls;
}
test('native transport bounds streamed bytes before buffering the entire response', async t => {
  let incoming;
  const calls = fakeNative(t, callback => {
    incoming = new PassThrough();
    incoming.statusCode = 200;
    incoming.headers = {
      'content-type': 'text/html'
    };
    callback(incoming);
    incoming.write(Buffer.alloc(200));
    incoming.write(Buffer.alloc(200));
  });
  await rejectsSafely(() => driver({
    maxResponseBytes: 256
  }).login(BASE, CREDENTIALS), 'RESPONSE_TOO_LARGE');
  assert.equal(incoming.destroyed, true);
  assert.equal(calls.length, 1);
});
test('native transport never follows redirects or buffers their potentially secret bodies', async t => {
  let incoming;
  const calls = fakeNative(t, callback => {
    incoming = new PassThrough();
    incoming.statusCode = 307;
    incoming.headers = {
      location: 'https://example.com/' + TOKEN
    };
    callback(incoming);
  });
  await rejectsSafely(() => driver().login(BASE, CREDENTIALS), 'REDIRECT_REFUSED');
  assert.equal(incoming.destroyed, true);
  assert.equal(calls.length, 1);
});
test('driver never prints sessions, response bodies or exceptions', async t => {
  const output = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) t.mock.method(console, method, (...args) => output.push(args));
  const f = fixture();
  const api = driver({
    transport: f.transport
  });
  const session = await api.login(BASE, CREDENTIALS);
  const proof = await api.createProof(BASE, session);
  await api.verifyProof(BASE, session, proof);
  await rejectsSafely(() => driver({
    transport: async () => {
      throw new Error(TOKEN);
    }
  }).login(BASE, CREDENTIALS));
  assert.deepEqual(output, []);
});
test('UUID spellings with trailing line breaks are rejected before any HTTP exchange', async () => {
  for (const suffix of ['\n', '\r\n']) {
    const f = persisted();
    const api = driver({
      transport: f.transport
    });
    await rejectsSafely(() => api.createProof(BASE, {
      ...SESSION,
      userId: USER + suffix
    }), 'INVALID_SESSION');
    await rejectsSafely(() => api.verifyProof(BASE, SESSION, {
      ...PROOF,
      assetId: ASSET + suffix
    }), 'INVALID_PROOF');
    await rejectsSafely(() => api.verifyProof(BASE, SESSION, {
      ...PROOF,
      versionId: VERSION + suffix
    }), 'INVALID_PROOF');
    assert.equal(f.calls.length, 0);
  }
});
test('default exported functions use the native adapter for the full contract without sockets', async t => {
  const f = fixture();
  t.mock.method(http, 'request', (url, options, callback) => {
    assert.equal(options.agent, false);
    assert.equal(options.headers['accept-encoding'], 'identity');
    const request = new EventEmitter();
    request.end = body => queueMicrotask(async () => {
      try {
        if (body) assert.equal(Number(options.headers['content-length']), body.length);
        const result = await f.transport({
          url,
          method: options.method,
          headers: options.headers,
          body,
          signal: options.signal
        });
        const incoming = new PassThrough();
        incoming.statusCode = result.statusCode;
        incoming.headers = result.headers;
        callback(incoming);
        if (!incoming.destroyed) {
          const mid = Math.floor(result.body.length / 2);
          incoming.write(result.body.subarray(0, mid));
          incoming.end(result.body.subarray(mid));
        }
      } catch (error) {
        request.emit('error', error);
      }
    });
    return request;
  });
  const api = require(modulePath);
  const session = await api.login(BASE, CREDENTIALS);
  const proof = await api.createProof(BASE, session);
  f.state.current.version = '0.0.4';
  const evidence = await api.verifyProof(BASE, session, proof);
  assert.deepEqual(proof, PROOF);
  assert.equal(evidence.verified, true);
  assert.equal(evidence.current.version, '0.0.4');
  assert.equal(f.calls.length, 27, 'finite request count; no retries or unrelated endpoints');
});
test('native response body stalls obey the same total deadline as connection stalls', {
  timeout: 2000
}, async t => {
  let signal;
  let incoming;
  fakeNative(t, (callback, options) => {
    signal = options.signal;
    incoming = new PassThrough();
    incoming.statusCode = 200;
    incoming.headers = {
      'content-type': 'text/html'
    };
    signal.addEventListener('abort', () => incoming.destroy(), {
      once: true
    });
    callback(incoming);
    incoming.write('<!doctype html>'); // Never end the body.
  });
  await rejectsSafely(() => driver({
    timeoutMs: 20
  }).login(BASE, CREDENTIALS), 'REQUEST_TIMEOUT');
  assert.equal(signal.aborted, true);
  assert.equal(incoming.destroyed, true);
});
test('failed authenticated account or metadata requests never authorize a business write', async () => {
  for (const path of ['/api/user-auth/me', '/api/admin/updates']) {
    for (const status of [401, 403, 500, 503]) {
      const f = fixture({
        override: request => new URL(request.url).pathname === path ? reply('SECRET_SERVER_BODY', status) : undefined
      });
      await rejectsSafely(() => driver({
        transport: f.transport
      }).createProof(BASE, SESSION), 'HTTP_STATUS');
      assert.ok(!paths(f.calls).some(call => call.startsWith('POST')));
    }
  }
});
