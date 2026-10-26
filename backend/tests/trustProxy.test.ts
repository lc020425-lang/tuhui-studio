import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTrustProxySetting } from '../src/config/environment';

afterEach(() => vi.unstubAllEnvs());

describe('trusted reverse proxy configuration', () => {
  it.each([
    ['', 'loopback'], ['false', false], ['TRUE', 1], ['0', 0], ['2', 2], [' 1 ', 1],
    ['02', 2], ['127.0.0.1/8', '127.0.0.1/8'], ['172.18.1.2/16', '172.18.1.2/16'],
    ['::ffff:127.0.0.1/128', '::ffff:127.0.0.1/128'], ['2001:DB8::/32', '2001:DB8::/32'],
    ['loopback', 'loopback'], ['linklocal', 'linklocal'], ['uniquelocal', 'uniquelocal'],
    ['127.0.0.1', '127.0.0.1'], ['172.18.0.0/16', '172.18.0.0/16'],
    ['::1', '::1'], ['2001:db8::/32', '2001:db8::/32'],
    ['loopback, 172.18.0.0/16', 'loopback,172.18.0.0/16'],
  ])('preserves the intended meaning of %s', (configured, expected) => {
    vi.stubEnv('TRUST_PROXY', String(configured));
    expect(getTrustProxySetting()).toBe(expected);
  });

  it.each([
    '-1', '+1', '1.5', '1e2', '0x10', '9007199254740992', '2garbage',
    '172.18.0.0/33', '::1/129', '172.18.0.0/16oops', '127.1',
    '0x7f000001', '0177.0.0.1', '127.0.0.1/255.0.0.0', '::1%eth0',
    'not-a-network', 'loopback,', 'loopback,garbage', '10.0.0.0/8/16',
  ])('rejects invalid or ambiguous proxy policy %s', configured => {
    vi.stubEnv('TRUST_PROXY', configured);
    expect(() => getTrustProxySetting()).toThrow(/TRUST_PROXY/);
  });

  it('does not accept a spoofed forwarding header from outside the configured CIDR', async () => {
    vi.stubEnv('TRUST_PROXY', '172.18.0.0/16');
    const app = express();
    app.set('trust proxy', getTrustProxySetting());
    app.get('/', (req, res) => res.json({ ip: req.ip }));
    const response = await request(app).get('/').set('X-Forwarded-For', '198.51.100.23');
    expect(response.body.ip).not.toBe('198.51.100.23');
    expect(['127.0.0.1', '::ffff:127.0.0.1', '::1']).toContain(response.body.ip);
  });

  it('still accepts a forwarding header from a deliberately trusted loopback proxy', async () => {
    vi.stubEnv('TRUST_PROXY', 'loopback');
    const app = express();
    app.set('trust proxy', getTrustProxySetting());
    app.get('/', (req, res) => res.json({ ip: req.ip }));
    const response = await request(app).get('/').set('X-Forwarded-For', '198.51.100.23');
    expect(response.body.ip).toBe('198.51.100.23');
  });
});
