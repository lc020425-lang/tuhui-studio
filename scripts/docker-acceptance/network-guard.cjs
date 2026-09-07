'use strict';

// Mounted only in acceptance containers. Never part of a release image.
const net = require('node:net');
const connect = net.Socket.prototype.connect;
const appHosts = new Set(['app', 'localhost', '127.0.0.1', '::1']);
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : net._normalizeArgs(args)[0];
  let allowed;
  // Node selects a nonempty Unix path instead of host/port. Never let allowed
  // TCP metadata authorize a different Unix socket.
  if (options.path) {
    allowed = options.path === '/var/run/docker.sock';
  } else {
    const host = options.host || 'localhost';
    const port = Number(options.port);
    // Loopback here is inside the container, including the baked HEALTHCHECK.
    // This does not relax the host-side HTTP driver's development-port guard.
    allowed = port === 3001 && appHosts.has(host) || host === 'updater' && port === 8090;
  }
  if (!allowed) throw Error('ACCEPTANCE_NETWORK_POLICY: non-control outbound connection denied');
  return connect.apply(this, args);
};
