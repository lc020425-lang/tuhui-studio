'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const workerPath = require('node:path').resolve(__dirname, '../../deploy/updater/cli.cjs');
const { runCli } = require(workerPath);

const TOKEN = '0123456789abcdef'.repeat(4);
const PRIVATE = 'PRIVATE_PROVIDER_OUTPUT\u001b[31m\nsecret=do-not-print';
const ID = 'c'.repeat(32);
const TIME = '2026-09-08T00:00:00.000Z';
function build(version) {
  return {
    format: 1, version, revision: 'a'.repeat(40), builtAt: TIME,
    schemaFingerprint: 'b'.repeat(64), dataEpoch: 1,
    image: 'ghcr.io/lc020425-lang/ai-drawing-platform@sha256:' + 'd'.repeat(64),
  };
}
function operation(overrides = {}) {
  return {
    id: ID, kind: 'upgrade', phase: 'queued', active: true,
    startedAt: TIME, updatedAt: TIME, targetVersion: '1.2.0',
    recoveryRequired: false, logs: [], ...overrides,
  };
}
function status(overrides = {}) {
  return {
    current: build('1.1.0'), updater: { configured: true, available: true },
    rollback: { available: false, reason: PRIVATE }, ...overrides,
  };
}
function release(version = '1.2.0') {
  return { ...build(version), notes: PRIVATE, url: 'https://example.invalid/' + PRIVATE, publishedAt: TIME };
}
function reply(value = status(), overrides = {}) {
  return { value, statusCode: 200, ...overrides };
}
function clock() {
  let now = 0;
  const jobs = new Map();
  const scheduled = [];
  return {
    scheduled, jobs, now: () => now, elapse(ms) { now += ms; },
    setTimeout(fn, ms) {
      const job = { fn, at: now + ms, unref() {} };
      jobs.set(job, job);
      scheduled.push(ms);
      return job;
    },
    clearTimeout(job) { jobs.delete(job); },
    tick() {
      const next = [...jobs.values()].sort((a, b) => a.at - b.at)[0];
      assert.ok(next, 'CLI stalled without a request or polling deadline');
      jobs.delete(next);
      now = next.at;
      next.fn();
    },
  };
}
// Fake only filesystem, wire IO and time. The real CLI parser, HTTP collector,
// projection and polling all run; no sockets, servers, Docker or model calls.
function harness(responses = [], extra = {}) {
  const time = clock();
  const calls = [];
  const reads = [];
  let stdout = '', stderr = '';
  const deps = {
    now: time.now, setTimeout: time.setTimeout, clearTimeout: time.clearTimeout,
    stdout: { write(value) { stdout += value; return true; } },
    stderr: { write(value) { stderr += value; return true; } },
    async readFile(path, encoding) { reads.push({ path, encoding }); return TOKEN + '\n'; },
    request(url, options, callback) {
      let scripted = responses[calls.length];
      const req = new EventEmitter();
      const call = { url: String(url), options, body: undefined, req };
      calls.push(call);
      req.destroy = () => { req.destroyed = true; };
      req.end = body => {
        call.body = body;
        queueMicrotask(async () => {
          if (req.destroyed) return;
          if (typeof responses === 'function') {
            try { scripted = await responses(call); } catch (error) { req.emit('error', error); return; }
            if (req.destroyed) return;
          }
          if (scripted instanceof Error) { req.emit('error', scripted); return; }
          if (!scripted) { req.emit('error', new Error(PRIVATE)); return; }
          const res = new EventEmitter();
          call.res = res;
          res.statusCode = scripted.statusCode;
          res.headers = { 'content-type': 'application/json; charset=utf-8', ...scripted.headers };
          res.destroy = () => { res.destroyed = true; };
          callback(res);
          if (scripted.stream) { scripted.stream({ req, res, time }); return; }
          const chunks = scripted.chunks || [Buffer.from(scripted.raw ?? JSON.stringify(scripted.value))];
          for (const chunk of chunks) if (!res.destroyed && !req.destroyed) res.emit('data', chunk);
          if (!res.destroyed && !req.destroyed) { res.complete = true; res.emit('end'); res.emit('close'); }
        });
      };
      return req;
    },
    ...extra,
  };
  return {
    calls, reads, time,
    async run(args) {
      assert.equal(typeof runCli, 'function', 'CLI worker runCli is not implemented');
      let finished = false, result, error;
      runCli(args, deps).then(code => { finished = true; result = code; }, reason => { finished = true; error = reason; });
      for (let turns = 0; !finished && turns < 2500; turns++) {
        await new Promise(resolve => setImmediate(resolve));
        if (!finished) time.tick();
      }
      assert.ok(finished, 'CLI exceeded offline test turn bound');
      if (error) throw error;
      assert.equal(time.jobs.size, 0, 'request/polling timers must be cleaned up');
      return { code: result, stdout, stderr };
    },
  };
}
function assertSafe(result) {
  for (const value of [TOKEN, PRIVATE, 'do-not-print', '\u001b']) {
    assert.ok(!result.stdout.includes(value) && !result.stderr.includes(value), 'output leaked untrusted or credential data');
  }
}

test('status sends authenticated GET to only the fixed updater and projects public build fields', async () => {
  const h = harness([reply(status({ extra: PRIVATE, updater: { configured: true, available: true, extra: PRIVATE } }))]);
  const result = await h.run(['status']);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout).current, {
    version: '1.1.0', revision: 'a'.repeat(40), builtAt: TIME, schemaFingerprint: 'b'.repeat(64), dataEpoch: 1,
  });
  assert.deepEqual(JSON.parse(result.stdout).updater, { configured: true, available: true });
  assert.equal(JSON.parse(result.stdout).extra, undefined);
  assert.deepEqual(h.reads, [{ path: '/run/secrets/update-token', encoding: 'utf8' }]);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'http://updater:8090/v1/status');
  assert.equal(h.calls[0].options.method, 'GET');
  assert.equal(h.calls[0].options.agent, false);
  assert.equal(h.calls[0].options.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(h.calls[0].body, undefined);
  assert.deepEqual(h.time.scheduled, [10000]);
  assertSafe(result);
});

test('check posts exactly an empty JSON object with the longer bounded deadline', async () => {
  const h = harness([reply(status({ release: release() }))]);
  const result = await h.run(['check']);
  assert.equal(result.code, 0);
  const projected = JSON.parse(result.stdout);
  assert.equal(projected.release.version, '1.2.0');
  for (const key of ['notes', 'url', 'image']) assert.equal(projected.release[key], undefined);
  assert.equal(h.calls[0].url, 'http://updater:8090/v1/check');
  assert.equal(h.calls[0].options.method, 'POST');
  assert.equal(h.calls[0].body, '{}');
  assert.equal(h.calls[0].options.headers['Content-Type'], 'application/json');
  assert.equal(h.calls[0].options.headers['Content-Length'], 2);
  assert.deepEqual(h.time.scheduled, [65000]);
  assertSafe(result);
});

for (const [current, latest, code, output] of [
  ['1.9.0', '1.10.0', 0, '1.10.0\n'], ['1.2.0', '1.2.0', 3, ''],
  ['2.0.0', '1.99.0', 3, ''], ['99999998.0.0', '99999999.0.0', 0, '99999999.0.0\n'],
]) test(`check --target compares numeric stable versions ${current} -> ${latest}`, async () => {
  const h = harness([reply(status({ current: build(current), release: release(latest) }))]);
  const result = await h.run(['check', '--target']);
  assert.equal(result.code, code);
  assert.equal(result.stdout, output);
  if (code === 3) assert.match(result.stderr, /no newer/i);
  else assert.equal(result.stderr, '');
  assert.equal(h.calls.length, 1);
  assertSafe(result);
});

test('check --target missing a release is a failure, not already-current exit 3', async () => {
  const result = await harness([reply()]).run(['check', '--target']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
});

test('target rollback prints only the available exact version, including recovery-required cases', async () => {
  const h = harness([reply(status({
    operation: operation({ phase: 'interrupted', active: false, recoveryRequired: true }),
    rollback: { available: true, version: '1.0.0', reason: PRIVATE },
  }))]);
  const result = await h.run(['target', 'rollback']);
  assert.deepEqual(result, { code: 0, stdout: '1.0.0\n', stderr: '' });
  assert.equal(h.calls[0].url, 'http://updater:8090/v1/status');
  assert.equal(h.calls[0].options.method, 'GET');
});

test('target rollback does not print unavailable historical versions', async () => {
  const result = await harness([reply(status({ rollback: { available: false, version: '1.0.0', reason: PRIVATE } }))]).run(['target', 'rollback']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assertSafe(result);
});

test('logs renders curated phases and safe legacy fallback, never log message/error text', async () => {
  const result = await harness([reply(status({ operation: operation({
    phase: 'failed', active: false, recoveryRequired: true, error: PRIVATE,
    logs: [
      { at: TIME, level: 'info', phase: 'pulling', message: PRIVATE },
      { at: TIME, level: 'info', phase: PRIVATE, message: PRIVATE },
      { at: TIME, level: 'error', message: PRIVATE },
    ],
  }) }))]).run(['logs']);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /pulling/i);
  assert.match(result.stdout, /progress/i);
  assert.match(result.stdout, /failed/i);
  assertSafe(result);
});

test('logs without an operation is safe and does not fabricate progress', async () => {
  const h = harness([reply()]);
  const result = await h.run(['logs']);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /no .*operation/i);
  assert.equal(h.calls.length, 1);
});

for (const args of [
  [], ['upgrade', '--version', '1.2.0', '--yes'], ['status', '--yes'], ['logs', '--target'],
  ['check', '--target', '--target'], ['check', '--version', '1.2.0'], ['target', 'update'],
  ['target', 'rollback', '--yes'], ['update'], ['update', '--version', '1.2.0'],
  ['rollback', '--yes'], ['update', '--version', '1.2.0', '--yes', '--yes'],
  ['update', '--version', '1.2.0', '--version', '1.3.0', '--yes'],
  ['update', '--version=1.2.0', '--yes'], ['update', '--version', '1.2.0', '--yes', PRIVATE],
  ['status', '--url', 'http://attacker.invalid'], ['status', '--token', TOKEN],
  ['status', '--token-file', '/tmp/token'], ['status', '--shell', 'sh'], ['status', '--wait', '10'],
  ...['v1.2.0', '1.2.0-rc.1', '1.2.0+build', '01.2.0', '1.2', '1.2.0\n', '1.2.0;id', '100000000.0.0', TOKEN].map(version => ['update', '--version', version, '--yes']),
]) test(`invalid CLI arguments never read credentials or dispatch: ${JSON.stringify(args).replaceAll(TOKEN, '<token>')}`, async () => {
  const h = harness();
  const result = await h.run(args);
  assert.equal(result.code, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /usage/i);
  assert.equal(h.reads.length, 0);
  assert.equal(h.calls.length, 0);
  assertSafe(result);
});

for (const kind of ['update', 'rollback']) test(`${kind} posts the confirmed version once, then polls only its operation`, async () => {
  const apiKind = kind === 'update' ? 'upgrade' : 'rollback';
  const version = kind === 'update' ? '1.2.0' : '1.0.0';
  const op = operation({ kind: apiKind, targetVersion: version });
  const h = harness([
    reply(status({ operation: op }), { statusCode: 202 }),
    reply(status({ operation: { ...op, phase: 'health', recoveryRequired: true } })),
    reply(status({ current: build(version), operation: { ...op, phase: 'completed', active: false } })),
  ]);
  const result = await h.run([kind, '--version', version, '--yes']);
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.stdout).operation.id, ID);
  assert.equal(JSON.parse(result.stdout).current.version, version);
  assert.equal(result.stderr, '');
  assert.deepEqual(h.calls.map(call => [call.options.method, call.url, call.body]), [
    ['POST', `http://updater:8090/v1/${apiKind}`, JSON.stringify({ version })],
    ['GET', 'http://updater:8090/v1/status', undefined],
    ['GET', 'http://updater:8090/v1/status', undefined],
  ]);
  assertSafe(result);
});

test('mutation accepts flag order without adding request fields or prompting inside the worker', async () => {
  const h = harness([reply(status({ current: build('1.2.0'), operation: operation({ phase: 'completed', active: false }) }), { statusCode: 202 })]);
  const result = await h.run(['update', '--yes', '--version', '1.2.0']);
  assert.equal(result.code, 0);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body, '{"version":"1.2.0"}');
});


for (const [command, deadline] of [['status', 10000], ['check', 65000]]) {
  test(`${command} destroys a hanging response at its absolute ${deadline}ms request deadline`, async () => {
    const h = harness([reply(undefined, { stream() {} })]);
    const result = await h.run([command]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.equal(h.time.now(), deadline);
    assert.equal(h.calls[0].req.destroyed, true);
    assert.equal(h.calls[0].res.destroyed, true);
    assert.equal(h.calls.length, 1);
  });
  test(`${command} never accepts a late response even when its timer callback is delayed`, async () => {
    const h = harness([reply(undefined, { stream({ res, time }) {
      time.elapse(deadline);
      res.emit('data', Buffer.from(JSON.stringify(status({ release: release() }))));
      res.complete = true;
      res.emit('end');
    } })]);
    const result = await h.run([command]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assert.equal(h.calls.length, 1);
    assertSafe(result);
  });
}

for (const [label, contents] of [
  ['missing', null], ['empty', ''], ['too short', 'a'.repeat(63)], ['too long', 'a'.repeat(129)],
  ['header injection', TOKEN + '\r\nX-Token: bad'], ['non-hex', 'g'.repeat(64)],
  ['oversized file', ' '.repeat(4096) + TOKEN],
]) test(`unsafe ${label} machine token never dispatches or reflects file errors`, async () => {
  const h = harness([], { readFile: async () => { if (contents === null) throw new Error(TOKEN + PRIVATE); return contents; } });
  const result = await h.run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(h.calls.length, 0);
  assertSafe(result);
});

for (const [label, value] of [
  ['extra field', status({ ignored: TOKEN })],
  ['release notes', status({ release: { ...release(), notes: TOKEN } })],
  ['log messages', status({ operation: operation({ logs: [{ at: TIME, level: 'info', phase: 'pulling', message: TOKEN }] }) })],
  ['field names', status({ [TOKEN]: true })],
  ['public hash', status({ current: { ...build('1.1.0'), schemaFingerprint: TOKEN } })],
]) test(`token reflection in ${label} is rejected before any stdout`, async () => {
  const h = harness([reply(value)]);
  const result = await h.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assertSafe(result);
});

test('JSON-escaped token reflections are rejected even in otherwise discarded fields', async () => {
  const raw = JSON.stringify(status({ ignored: TOKEN })).replace(TOKEN, '\\u0030' + TOKEN.slice(1));
  const result = await harness([reply(undefined, { raw })]).run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assertSafe(result);
});

for (const [label, patch] of [
  ['current version with trailing newline', { current: { ...build('1.1.0'), version: '1.1.0\n' } }],
  ['release prerelease', { release: release('1.2.0-rc.1') }],
  ['invalid revision', { current: { ...build('1.1.0'), revision: PRIVATE } }],
  ['invalid schema hash', { current: { ...build('1.1.0'), schemaFingerprint: PRIVATE } }],
  ['invalid build date', { current: { ...build('1.1.0'), builtAt: '2026-02-30T00:00:00.000Z' } }],
  ['non-integer epoch', { current: { ...build('1.1.0'), dataEpoch: 0.1 } }],
  ['invalid published date', { release: { ...release(), publishedAt: PRIVATE } }],
  ['non-boolean available', { updater: { configured: true, available: 'true' } }],
  ['non-boolean rollback', { rollback: { available: 'false' } }],
  ['unsafe rollback version', { rollback: { available: true, version: '1.0.0;id' } }],
  ['invalid operation ID', { operation: operation({ id: '../operation' }) }],
  ['operation ID newline', { operation: operation({ id: ID + '\n' }) }],
  ['unknown operation phase', { operation: operation({ phase: PRIVATE }) }],
  ['prototype operation phase', { operation: operation({ phase: 'constructor' }) }],
  ['unknown operation kind', { operation: operation({ kind: 'rebuild' }) }],
  ['missing recovery information', { operation: operation({ recoveryRequired: undefined }) }],
  ['non-boolean recovery flag', { operation: operation({ recoveryRequired: 'false' }) }],
  ['inactive running phase', { operation: operation({ active: false }) }],
  ['active completed phase', { operation: operation({ phase: 'completed' }) }],
  ['invalid operation target', { operation: operation({ targetVersion: 'v1.2.0' }) }],
  ['operation date reversed', { operation: operation({ updatedAt: '2026-09-07T00:00:00.000Z' }) }],
  ['invalid log timestamp', { operation: operation({ logs: [{ at: PRIVATE, level: 'info' }] }) }],
  ['invalid log level', { operation: operation({ logs: [{ at: TIME, level: PRIVATE }] }) }],
  ['oversized log list', { operation: operation({ logs: Array.from({ length: 129 }, () => ({ at: TIME, level: 'info' })) }) }],
]) test(`malformed public ${label} fails closed without leaking data`, async () => {
  const result = await harness([reply(status(patch))]).run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assertSafe(result);
});

for (const phase of ['failed', 'interrupted']) test(`status and logs retain failure exit for terminal ${phase}`, async () => {
  for (const command of ['status', 'logs', 'check']) {
    const h = harness([reply(status({ release: release(), operation: operation({ phase, active: false, error: PRIVATE }) }))]);
    const result = await h.run([command]);
    assert.equal(result.code, 1);
    assert.match(result.stdout, new RegExp(phase));
    assertSafe(result);
  }
});

test('an unavailable updater and active operations cannot produce confirmed shell targets', async () => {
  for (const patch of [
    { updater: { configured: true, available: false } },
    { updater: { configured: false, available: true } },
    { operation: operation() },
  ]) for (const args of [['check', '--target'], ['target', 'rollback']]) {
    const h = harness([reply(status({ release: release(), rollback: { available: true, version: '1.0.0' }, ...patch }))]);
    const result = await h.run(args);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '');
    assertSafe(result);
  }
});

for (const [label, response] of [
  ['redirect', reply(undefined, { statusCode: 302, headers: { location: 'http://attacker.invalid/' + TOKEN } })],
  ['unauthorized', reply({ error: TOKEN + PRIVATE }, { statusCode: 401 })],
  ['conflict', reply({ code: 'BUSY', error: PRIVATE }, { statusCode: 409 })],
  ['upstream failure', reply({ error: PRIVATE }, { statusCode: 503 })],
  ['unexpected successful status', reply(undefined, { statusCode: 204 })],
  ['incorrect media type', reply(undefined, { headers: { 'content-type': 'text/html' } })],
  ['content type suffix', reply(undefined, { headers: { 'content-type': 'application/jsonp' } })],
  ['missing media type', reply(undefined, { headers: { 'content-type': undefined } })],
  ['compressed body', reply(undefined, { headers: { 'content-encoding': 'gzip' } })],
  ['invalid JSON', reply(undefined, { raw: PRIVATE })],
  ['primitive JSON', reply(undefined, { raw: 'null' })],
  ['invalid UTF-8', reply(undefined, { chunks: [Buffer.from([0xc3, 0x28])] })],
  ['lying short content length', reply(undefined, { headers: { 'content-length': '1' } })],
  ['oversized content length', reply(undefined, { headers: { 'content-length': '262145' } })],
  ['negative content length', reply(undefined, { headers: { 'content-length': '-1' } })],
  ['socket error', new Error(TOKEN + PRIVATE)],
  ['aborted response', reply(undefined, { stream: ({ res }) => res.emit('aborted') })],
  ['response error', reply(undefined, { stream: ({ res }) => res.emit('error', new Error(TOKEN + PRIVATE)) })],
  ['premature close', reply(undefined, { stream: ({ res }) => res.emit('close') })],
  ['incomplete HTTP body', reply(undefined, { stream: ({ res }) => { res.emit('data', Buffer.from(JSON.stringify(status()))); res.complete = false; res.emit('end'); } })],
]) test(`${label} is a single failed request, never a redirect/retry or raw error`, async () => {
  const h = harness([response, reply()]);
  const result = await h.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].req.destroyed, true);
  assertSafe(result);
});

test('exactly 256 KiB is accepted, including multibyte chunk boundaries, but one extra byte fails', async () => {
  const base = JSON.stringify(status({ ignored: '进度' }));
  const raw = base + ' '.repeat(262144 - Buffer.byteLength(base));
  const data = Buffer.from(raw);
  const split = data.indexOf(Buffer.from('进')) + 1;
  const h = harness([reply(undefined, { chunks: [data.subarray(0, split), data.subarray(split)] })]);
  assert.equal((await h.run(['status'])).code, 0);
  const large = harness([reply(undefined, { chunks: [data, Buffer.from(' ')] })]);
  const result = await large.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(large.calls[0].req.destroyed, true);
  assertSafe(result);
});

test('request close does not cancel the response deadline while a partial body stalls', async () => {
  const h = harness([reply(undefined, { stream({ req, res }) { req.emit('close'); res.emit('data', Buffer.from('{')); } })]);
  const result = await h.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(h.time.now(), 10000);
  assert.equal(h.calls[0].req.destroyed, true);
});

test('trickled body data cannot reset the absolute request deadline', async () => {
  const h = harness([reply(undefined, { stream({ res, time }) {
    for (const delay of [1000, 3000, 6000, 9000]) time.setTimeout(() => res.emit('data', Buffer.from(' ')), delay);
  } })]);
  const result = await h.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(h.time.now(), 10000);
  assert.equal(h.calls[0].req.destroyed, true);
});

for (const [label, ack] of [
  ['lost socket response', new Error(TOKEN + PRIVATE)],
  ['acknowledgement timeout', reply(undefined, { statusCode: 202, stream() {} })],
  ['malformed response', reply(undefined, { statusCode: 202, raw: '{' })],
  ['redirect', reply(undefined, { statusCode: 307 })],
  ['conflict', reply({ code: 'BUSY', error: PRIVATE }, { statusCode: 409 })],
  ['missing operation', reply(status(), { statusCode: 202 })],
  ['wrong version', reply(status({ operation: operation({ targetVersion: '1.3.0' }) }), { statusCode: 202 })],
  ['wrong kind', reply(status({ operation: operation({ kind: 'rollback' }) }), { statusCode: 202 })],
  ['unexpected HTTP status', reply(status({ operation: operation() }))],
  ['token reflection', reply(status({ operation: operation(), ignored: TOKEN }), { statusCode: 202 })],
]) test(`mutation ${label} is uncertainty with no replay and no adopted operation`, async () => {
  const h = harness([ack, reply(status({ operation: operation() }))]);
  const result = await h.run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /uncertain/i);
  assert.match(result.stderr, /no mutation .*replayed/i);
  assert.equal(h.calls.length, 1);
  assertSafe(result);
});

for (const [label, next] of [
  ['replaced operation', reply(status({ operation: operation({ id: 'e'.repeat(32) }) }))],
  ['missing operation', reply(status())],
  ['changed target', reply(status({ operation: operation({ targetVersion: '1.3.0' }) }))],
  ['changed kind', reply(status({ operation: operation({ kind: 'rollback' }) }))],
  ['changed start time', reply(status({ operation: operation({ startedAt: '2026-09-07T00:00:00.000Z' }) }))],
  ['polling timeout', reply(undefined, { stream() {} })],
  ['polling transport error', new Error(TOKEN + PRIVATE)],
  ['invalid state', reply(status({ operation: operation({ phase: 'unknown' }) }))],
  ['false completed version', reply(status({ operation: operation({ phase: 'completed', active: false }) }))],
]) test(`polling ${label} fails without following or replaying an operation`, async () => {
  const h = harness([reply(status({ operation: operation() }), { statusCode: 202 }), next, reply()]);
  const result = await h.run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /uncertain/i);
  assert.deepEqual(h.calls.map(call => call.options.method), ['POST', 'GET']);
  assertSafe(result);
});

for (const op of [
  operation({ phase: 'failed', active: false, error: PRIVATE }),
  operation({ phase: 'interrupted', active: false, recoveryRequired: true, error: PRIVATE }),
  operation({ phase: 'completed', active: false, recoveryRequired: true }),
  operation({ phase: 'completed', active: false, error: PRIVATE }),
]) test(`terminal ${op.phase}, recovery=${op.recoveryRequired}, error=${!!op.error} never returns success`, async () => {
  const h = harness([
    reply(status({ operation: operation() }), { statusCode: 202 }),
    reply(status({ current: build('1.2.0'), operation: op })),
  ]);
  const result = await h.run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).operation.phase, op.phase);
  assert.match(result.stderr, /recovery/i);
  assert.deepEqual(h.calls.map(call => call.options.method), ['POST', 'GET']);
  assertSafe(result);
});

test('default overall mutation wait is capped at 30 minutes without replay', async () => {
  const h = harness([
    reply(status({ operation: operation() }), { statusCode: 202 }),
    ...Array.from({ length: 1800 }, () => reply(status({ operation: operation() }))),
  ]);
  const result = await h.run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /uncertain/i);
  assert.equal(h.time.now(), 1800000);
  assert.equal(h.calls.length, 1800);
  assert.equal(h.calls.filter(call => call.options.method === 'POST').length, 1);
  assertSafe(result);
});

test('poll requests are shortened to the remaining overall wait budget', async () => {
  const h = harness([
    reply(status({ operation: operation() }), { statusCode: 202 }),
    reply(undefined, { stream() {} }),
  ], { waitMs: 2500 });
  const result = await h.run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(result.code, 1);
  assert.deepEqual(h.time.scheduled, [2500, 1000, 1500]);
  assert.equal(h.time.now(), 2500);
  assert.deepEqual(h.calls.map(call => call.options.method), ['POST', 'GET']);
});

test('import is inert even with mutation-looking argv and unavailable IO', () => {
  const { spawnSync } = require('node:child_process');
  const script = `
    const http = require('node:http');
    const fs = require('node:fs/promises');
    http.request = () => { throw new Error('No network on import'); };
    fs.readFile = () => { throw new Error('No filesystem on import'); };
    process.argv = ['node', 'cli.cjs', 'update', '--version', '1.2.0', '--yes'];
    const worker = require(${JSON.stringify(workerPath)});
    if (typeof worker.runCli !== 'function') process.exitCode = 9;
  `;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});

test('direct execution returns usage exit without interactive prompting or mutation', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(process.execPath, [workerPath, 'update', '--version', '1.2.0'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /--yes/);
});

for (const command of ['--help', 'help']) test(`${command} succeeds without credential IO or updater transport`, async () => {
  const h = harness([], { readFile: async () => { throw new Error('Help must not read credentials'); } });
  const result = await h.run([command]);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /Usage:/);
  assert.match(result.stdout, /check \[--target\]/);
  assert.match(result.stdout, /target rollback/);
  assert.match(result.stdout, /update --version X\.Y\.Z --yes/);
  assert.match(result.stdout, /rollback --version X\.Y\.Z --yes/);
  assert.equal(h.calls.length, 0);
  assert.equal(h.reads.length, 0);
  assert.equal(h.time.scheduled.length, 0);
  assertSafe(result);
});

test('direct help preflight succeeds with filesystem and networking unavailable', () => {
  const { spawnSync } = require('node:child_process');
  const script = `
    require('node:http').request = () => { throw new Error('Networking unavailable'); };
    require('node:fs/promises').readFile = () => { throw new Error('Credentials unavailable'); };
    process.argv = [process.execPath, ${JSON.stringify(workerPath)}, '--help'];
    require('node:module').runMain();
  `;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
  assert.equal(result.stderr, '');
});

for (const args of [['--help', 'status'], ['help', 'update'], ['status', '--help'], ['update', '--help']]) {
  test(`help is standalone, not a bypass for invalid arguments ${args.join(' ')}`, async () => {
    const h = harness();
    const result = await h.run(args);
    assert.equal(result.code, 2);
    assert.equal(result.stdout, '');
    assert.equal(h.calls.length, 0);
    assert.equal(h.reads.length, 0);
  });
}

for (const headers of [
  { 'x-debug-token': TOKEN },
  { 'content-type': 'application/json; reflected=' + TOKEN },
]) test('credentials reflected in HTTP headers are rejected as well as body reflections', async () => {
  const h = harness([reply(undefined, { headers })]);
  const result = await h.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(h.calls.length, 1);
  assertSafe(result);
});

test('ambient URL, token-file and proxy settings cannot change the fixed transport or credential path', async () => {
  const values = {
    UPDATE_UPDATER_URL: 'http://attacker.invalid:9090', UPDATE_TOKEN_FILE: '/tmp/attacker-token',
    HTTP_PROXY: 'http://attacker.invalid:9091', HTTPS_PROXY: 'http://attacker.invalid:9092',
  };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, values);
    const h = harness([reply()]);
    const result = await h.run(['status']);
    assert.equal(result.code, 0);
    assert.equal(h.calls[0].url, 'http://updater:8090/v1/status');
    assert.equal(h.calls[0].options.agent, false);
    assert.equal(h.calls[0].options.maxHeaderSize, 8192);
    assert.deepEqual(h.reads, [{ path: '/run/secrets/update-token', encoding: 'utf8' }]);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('projection and polling consume real updater engine upgrade and rollback snapshots with only in-memory effects', async () => {
  const { createUpdater } = require('../../deploy/updater/engine.cjs');
  let state = { format: 1, current: build('1.1.0'), schemaFingerprint: 'b'.repeat(64), dataEpoch: 1 };
  const store = {
    read: () => structuredClone(state), write: value => { state = structuredClone(value); },
    hold() {}, release() {},
  };
  const effects = {
    latest: async () => ({ ...release(), image: 'ghcr.io/lc020425-lang/ai-drawing-platform@sha256:' + 'e'.repeat(64) }),
    ...Object.fromEntries(['pull', 'verify', 'drain', 'backup', 'preflight', 'replace', 'healthy'].map(key => [key, async () => {}])),
  };
  const updater = createUpdater({ store, effects, imageRepository: 'ghcr.io/lc020425-lang/ai-drawing-platform' });
  await updater.check();
  for (const [command, kind, version] of [['update', 'upgrade', '1.2.0'], ['rollback', 'rollback', '1.1.0']]) {
    const ack = await updater.start(kind, version);
    await updater.idle();
    const h = harness([reply(ack, { statusCode: 202 }), reply(updater.status())]);
    const result = await h.run([command, '--version', version, '--yes']);
    assert.equal(result.code, 0);
    const projected = JSON.parse(result.stdout);
    assert.equal(projected.current.version, version);
    assert.equal(projected.operation.id, ack.operation.id);
    assert.equal(projected.operation.phase, 'completed');
    assert.equal(projected.operation.recoveryRequired, false);
    assert.deepEqual(projected.operation.logs.map(log => log.phase), [
      'pulling', 'validating', 'draining', 'backup', 'preflight', 'replacing', 'health', 'resuming', 'completed',
    ]);
    assertSafe(result);
  }
});

test('a connection that never supplies response headers is still bounded and not retried', async () => {
  let calls = 0;
  const req = new EventEmitter();
  req.end = () => {};
  req.destroy = () => { req.destroyed = true; };
  const h = harness([], { request() { calls++; return req; } });
  const result = await h.run(['status']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.equal(calls, 1);
  assert.equal(h.time.now(), 10000);
  assert.equal(req.destroyed, true);
  assertSafe(result);
});

for (const failedEffect of ['pull', 'verify']) test(`real-engine ${failedEffect} failure permits a fresh target and only an explicit new dispatch`, async () => {
  const { createUpdater } = require('../../deploy/updater/engine.cjs');
  let state = { format: 1, current: build('1.1.0'), schemaFingerprint: 'b'.repeat(64), dataEpoch: 1 };
  let availableVersion = '1.2.0', fail = true, holds = 0;
  const requests = [], effectsRun = [];
  const updater = createUpdater({
    imageRepository: 'ghcr.io/lc020425-lang/ai-drawing-platform',
    store: {
      read: () => structuredClone(state), write: value => { state = structuredClone(value); },
      hold() { holds++; }, release() {},
    },
    effects: {
      latest: async () => ({
        ...release(availableVersion),
        image: 'ghcr.io/lc020425-lang/ai-drawing-platform@sha256:' + availableVersion.replaceAll('.', '').padEnd(64, '0'),
      }),
      ...Object.fromEntries(['pull', 'verify', 'drain', 'backup', 'preflight', 'replace', 'healthy'].map(key => [key, async () => {
        effectsRun.push(key);
        if (fail && key === failedEffect) throw new Error(PRIVATE);
      }])),
    },
  });
  // Real engine commands are dispatched by the injected wire adapter, not
  // pre-computed response snapshots. Every external effect stays in memory.
  const transport = async call => {
    const { url, options: { method }, body } = call;
    requests.push({ url, method, body });
    if (method === 'GET' && url === 'http://updater:8090/v1/status') return reply(updater.status());
    if (method === 'POST' && url === 'http://updater:8090/v1/check') {
      assert.equal(body, '{}');
      return reply(await updater.check());
    }
    assert.equal(method, 'POST');
    assert.equal(url, 'http://updater:8090/v1/upgrade');
    const value = JSON.parse(body);
    assert.deepEqual(Object.keys(value), ['version']);
    return reply(await updater.start('upgrade', value.version), { statusCode: 202 });
  };
  const run = args => harness(transport).run(args);
  const mutations = () => requests.filter(call => call.url === 'http://updater:8090/v1/upgrade');

  assert.deepEqual(await run(['check', '--target']), { code: 0, stdout: '1.2.0\n', stderr: '' });
  const first = await run(['update', '--version', '1.2.0', '--yes']);
  assert.equal(first.code, 1);
  assert.equal(JSON.parse(first.stdout).operation.phase, 'failed');
  const historical = updater.status();
  assert.equal(historical.operation.active, false);
  assert.equal(historical.operation.recoveryRequired, false);
  assert.equal(historical.rollback.available, false);
  assert.equal(historical.current.version, '1.1.0');
  assert.equal(holds, 0);
  assert.ok(!effectsRun.includes('drain') && !effectsRun.includes('replace'));
  assert.equal(mutations().length, 1, 'a failed attempt must not replay itself');
  assertSafe(first);

  fail = false;
  availableVersion = '1.3.0';
  const selected = await run(['check', '--target']);
  assert.equal(selected.code, 0, 'a historical pre-maintenance failure must not block fresh target selection');
  assert.equal(selected.stdout, '1.3.0\n');
  assert.equal(selected.stderr, '');
  assert.equal(mutations().length, 1, 'checking a fresh release must not dispatch a retry');
  assert.equal(updater.status().operation.id, historical.operation.id);
  for (const command of ['status', 'logs', 'check']) {
    const reported = await run([command]);
    assert.equal(reported.code, 1, `${command} must still report the historical failure`);
    assert.match(reported.stdout, /failed/);
    if (command !== 'logs') assert.equal(JSON.parse(reported.stdout).operation.id, historical.operation.id);
    assertSafe(reported);
  }
  assert.equal(mutations().length, 1, 'reporting must not replay the failed mutation');
  const checksBeforeRetry = requests.filter(call => call.url === 'http://updater:8090/v1/check').length;

  const retried = await run(['update', '--version', selected.stdout.trim(), '--yes']);
  assert.equal(retried.code, 0);
  assert.equal(JSON.parse(retried.stdout).current.version, '1.3.0');
  assert.notEqual(JSON.parse(retried.stdout).operation.id, historical.operation.id);
  assert.deepEqual(mutations().map(call => [call.method, call.body]), [
    ['POST', '{"version":"1.2.0"}'], ['POST', '{"version":"1.3.0"}'],
  ]);
  assert.equal(requests.filter(call => call.url === 'http://updater:8090/v1/check').length, checksBeforeRetry,
    'explicit dispatch must not select another release after confirmation');
  assertSafe(retried);
});

for (const [label, op] of [
  ['active', operation()],
  ['failed and recovery required', operation({ phase: 'failed', active: false, recoveryRequired: true })],
  ['interrupted and recovery required', operation({ phase: 'interrupted', active: false, recoveryRequired: true })],
  ['missing recovery safety', operation({ phase: 'failed', active: false, recoveryRequired: undefined })],
  ['null recovery safety', operation({ phase: 'failed', active: false, recoveryRequired: null })],
  ['non-boolean recovery safety', operation({ phase: 'failed', active: false, recoveryRequired: 'false' })],
]) test(`fresh target selection rejects ${label} without dispatching any upgrade`, async () => {
  const h = harness([reply(status({ release: release('1.3.0'), operation: op }))]);
  const result = await h.run(['check', '--target']);
  assert.equal(result.code, 1);
  assert.equal(result.stdout, '');
  assert.deepEqual(h.calls.map(call => [call.options.method, call.url, call.body]), [
    ['POST', 'http://updater:8090/v1/check', '{}'],
  ]);
  assertSafe(result);
});

test('safe historical failure with no newer checked release retains exit 3 and empty stdout', async () => {
  const h = harness([reply(status({
    release: release('1.1.0'), operation: operation({ phase: 'failed', active: false, error: PRIVATE }),
  }))]);
  const result = await h.run(['check', '--target']);
  assert.equal(result.code, 3);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /no newer/i);
  assert.equal(h.calls.length, 1);
  assertSafe(result);
});
