'use strict';
// Test-process guard, not a system firewall. No effect on normal development services.
const net = require('node:net');
const active = new Set();
// Supertest requires synchronous listen(0). Keep it synchronous while binding its handle to loopback.
const listen2 = net.Server.prototype._listen2;
net.Server.prototype._listen2 = function (address, port, addressType, ...rest) {
  if (typeof port === 'number' && port >= 0) { address = '127.0.0.1'; addressType = 4; }
  const result = listen2.call(this, address, port, addressType, ...rest);
  const bound = this.address();
  if (bound && typeof bound === 'object') {
    active.add(bound.port);
    this.once('close', () => active.delete(bound.port));
  }
  return result;
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : net._normalizeArgs(args)[0];
  if (!options.path) {
    const host = options.host || 'localhost';
    if (!['localhost', '127.0.0.1', '::1'].includes(host) || !active.has(Number(options.port))) {
      throw new Error('OFFLINE_TEST_GUARD: non-fixture TCP connection denied');
    }
  }
  return connect.apply(this, args);
};
