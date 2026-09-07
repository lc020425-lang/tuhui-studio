'use strict';

// VM-only tests of the actual mounted preload. No application modules, Docker,
// servers, DNS lookups or real sockets. Run the mounted preload itself against
// an in-memory socket delegate, keeping all safety regressions active.
require('./offline-network.cjs');
const {
  test,
  mock,
  after
} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const net = require('node:net');
const guardPath = path.resolve(__dirname, '../docker-acceptance/network-guard.cjs');
const guardSource = fs.readFileSync(guardPath, 'utf8');
const POLICY_ERROR = /^ACCEPTANCE_NETWORK_POLICY: non-control outbound connection denied$/;
let realSocketAttempts = 0;
mock.method(net.Socket.prototype, 'connect', () => {
  realSocketAttempts++;
  throw new Error('OFFLINE_ACCEPTANCE_NETWORK_TEST: all real sockets disabled');
});
const realConnectGuard = net.Socket.prototype.connect;
after(() => {
  assert.equal(realSocketAttempts, 0, 'the VM suite must never attempt real connections');
  mock.restoreAll();
});
function harness() {
  const delegated = [];
  const output = [];
  const required = [];
  class Socket {}
  Socket.prototype.connect = function (...args) {
    delegated.push({
      receiver: this,
      args
    });
    return this;
  };
  // Node's real argument normalizer and IP parser are pure. Only connect is
  // replaced, so positional/object/normalized-tuple handling mirrors Node.
  const fakeNet = {
    Socket,
    _normalizeArgs: net._normalizeArgs,
    isIP: net.isIP
  };
  const fakeConsole = Object.fromEntries(['log', 'info', 'warn', 'error', 'debug'].map(method => [method, (...args) => output.push({
    method,
    args
  })]));
  vm.runInNewContext(guardSource, {
    require(name) {
      required.push(name);
      assert.equal(name, 'node:net', 'the preload must not load a transport or application module');
      return fakeNet;
    },
    console: fakeConsole
  }, {
    filename: guardPath,
    timeout: 1000
  });
  return {
    socket: new Socket(),
    delegated,
    output,
    required
  };
}
function allowed(args) {
  const h = harness();
  assert.strictEqual(h.socket.connect(...args), h.socket, 'preserve the native return value');
  assert.equal(h.delegated.length, 1, 'delegate exactly once, without retries');
  assert.strictEqual(h.delegated[0].receiver, h.socket, 'preserve the native receiver');
  assert.equal(h.delegated[0].args.length, args.length);
  for (let index = 0; index < args.length; index++) {
    assert.strictEqual(h.delegated[0].args[index], args[index], 'do not rewrite arguments or callbacks');
  }
  assert.deepEqual(h.output, []);
  return h;
}
function denied(args) {
  const h = harness();
  assert.throws(() => h.socket.connect(...args), error => {
    assert.match(error.message, POLICY_ERROR);
    return true;
  });
  assert.equal(h.delegated.length, 0, 'reject before reaching the socket implementation');
  assert.deepEqual(h.output, [], 'policy errors must not log connection options');
  return h;
}
test('loading the mounted guard affects only the VM fake and does no network I/O', () => {
  const h = harness();
  assert.deepEqual(h.required, ['node:net']);
  assert.deepEqual(h.delegated, []);
  assert.deepEqual(h.output, []);
  assert.strictEqual(net.Socket.prototype.connect, realConnectGuard);
});
test('exact app/updater control connections allow numeric and string ports', () => {
  for (const [host, port] of [['app', 3001], ['app', '3001'], ['updater', 8090], ['updater', '8090']]) {
    allowed([{
      host,
      port
    }]);
  }
});
test('positional control connections preserve callbacks without invoking them', () => {
  let callbacks = 0;
  const callback = () => {
    callbacks++;
  };
  for (const [host, port] of [['app', 3001], ['updater', 8090]]) allowed([port, host, callback]);
  assert.equal(callbacks, 0);
});
test('normalized Node control tuples preserve the original tuple and callback', () => {
  const callback = () => assert.fail('the guard must not call the connection callback');
  for (const [host, port] of [['app', 3001], ['updater', 8090]]) {
    const normalized = net._normalizeArgs([{
      host,
      port
    }, callback]);
    allowed([normalized]);
  }
});
test('the baked Docker HEALTHCHECK can reach its fixed app loopback endpoint', () => {
  // Dockerfile's existing HEALTHCHECK fetches http://127.0.0.1:3001/api/health.
  // NODE_OPTIONS preloads this guard into that fresh health-check Node process.
  // Blocking the socket makes healthy versions Docker-unhealthy as well as v0.0.3.
  allowed([{
    host: '127.0.0.1',
    port: 3001
  }]);
  allowed([3001, '127.0.0.1']);
});
test('self-loopback aliases allow only app health on port 3001 in every Node call form', () => {
  const callback = () => assert.fail('the guard must not execute callbacks');
  for (const host of ['localhost', '127.0.0.1', '::1']) {
    allowed([{
      host,
      port: 3001
    }, callback]);
    allowed([{
      host,
      port: '3001'
    }, callback]);
    allowed([3001, host, callback]);
    allowed([net._normalizeArgs([{
      host,
      port: 3001
    }, callback])]);
  }
  allowed([3001, callback]); // Node's default host is localhost.
  allowed([{
    port: 3001
  }, callback]);
});
test('self-loopback aliases cannot reach other ports, including updater and development ports', () => {
  for (const host of ['localhost', '127.0.0.1', '::1']) {
    for (const port of [0, 80, 443, 3000, 3002, 5173, 8090, 8091, 65535, 65536]) {
      denied([{
        host,
        port
      }]);
      denied([String(port), host]);
    }
  }
});
test('lookalike loopback names and noncanonical IP aliases remain denied', () => {
  for (const host of ['localhost.example.invalid', 'localhost.', '127.0.0.1.example.invalid', '127.0.0.2', '127.1', '2130706433', '::ffff:127.0.0.1']) denied([{
    host,
    port: 3001
  }]);
});
test('the exact Docker Unix socket works for object, path and normalized forms', () => {
  const callback = () => assert.fail('the guard must not execute callbacks');
  allowed([{
    path: '/var/run/docker.sock'
  }, callback]);
  allowed(['/var/run/docker.sock', callback]);
  allowed([net._normalizeArgs([{
    path: '/var/run/docker.sock'
  }, callback])]);
});
test('a Docker Unix socket is selected by path, not irrelevant TCP metadata', () => {
  // Node uses a nonempty socket path instead of host/port for this invocation.
  allowed([{
    path: '/var/run/docker.sock',
    host: 'unused.invalid',
    port: 443
  }]);
});
test('null and empty socket paths retain ordinary TCP-control behavior', () => {
  // HTTP agents may clear socketPath to null; it must not become a pipe request.
  for (const pipe of [undefined, null, '']) allowed([{
    path: pipe,
    host: 'app',
    port: 3001
  }]);
});
test('external services, model/provider hosts, IPs and misleading control names are denied', () => {
  for (const [host, port] of [['github.com', 443], ['api.github.com', 443], ['ghcr.io', 443], ['api.openai.com', 443], ['api.anthropic.com', 443], ['model-provider', 8000], ['sub2api', 8080], ['host.docker.internal', 3001], ['192.0.2.10', 3001], ['0.0.0.0', 3001], ['2001:db8::1', 8090], ['app.example.invalid', 3001], ['updater.example.invalid', 8090], ['app@outside.invalid', 3001]]) denied([{
    host,
    port
  }]);
});
test('control names do not grant access to crossed or unrelated ports', () => {
  for (const [host, port] of [['app', 8090], ['updater', 3001], ['app', 443], ['updater', 80], ['app', 3002], ['updater', 8091], ['app', 0], ['updater', 65536], ['app', 'not-a-port'], ['127.0.0.1', 5173], ['127.0.0.1', 443]]) denied([{
    host,
    port
  }]);
});
test('positional and normalized forms cannot bypass outbound host checks', () => {
  const callback = () => assert.fail('denied requests must not call callbacks');
  denied([443, 'github.com', callback]);
  denied(['443', 'ghcr.io', callback]);
  denied([net._normalizeArgs([{
    host: 'model-provider',
    port: 8000
  }, callback])]);
  denied([443, callback]); // Node's implicit localhost is not a control endpoint.
});
test('other Unix sockets, Docker path suffixes and named pipes are denied', () => {
  for (const pipe of ['/run/other.sock', '/run/docker.sock', '/var/run/docker.sock.extra', '/var/run/docker.sock/../other.sock', '/tmp/agent.sock', '\\\\.\\pipe\\docker_engine']) {
    denied([{
      path: pipe
    }]);
    denied([pipe]);
  }
});
test('an allowed TCP tuple cannot disguise a forbidden Unix socket path', () => {
  // Socket.connect chooses path over host/port. This must be an exclusive branch,
  // not an OR that allows arbitrary pipes whenever TCP metadata looks permitted.
  for (const [host, port] of [['app', 3001], ['updater', 8090], ['localhost', 3001], ['127.0.0.1', 3001], ['::1', 3001]]) {
    const options = {
      path: '/run/other.sock',
      host,
      port
    };
    denied([options]);
    denied([net._normalizeArgs([options])]);
  }
});
test('rejections never echo or log credentials embedded in connection options', () => {
  const secret = 'OFFLINE_SYNTHETIC_SECRET_DO_NOT_ECHO';
  for (const args of [[{
    host: 'provider.invalid?token=' + secret,
    port: 443
  }], [{
    path: '/tmp/' + secret + '.sock'
  }]]) {
    const h = harness();
    assert.throws(() => h.socket.connect(...args), error => {
      assert.match(error.message, POLICY_ERROR);
      assert.equal(error.message.includes(secret), false);
      assert.equal(JSON.stringify(error).includes(secret), false);
      return true;
    });
    assert.equal(h.delegated.length, 0);
    assert.deepEqual(h.output, []);
  }
});
