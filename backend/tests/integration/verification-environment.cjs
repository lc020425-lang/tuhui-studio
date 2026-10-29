'use strict';
const { randomBytes } = require('node:crypto');
const os = require('node:os');

function verifyDatabase(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('必须显式提供隔离 DATABASE_URL'); }
  if (!['postgresql:', 'postgres:'].includes(url.protocol)
    || !/^\/tuhui_agent_verify_[A-Za-z0-9_]+$/.test(url.pathname)
    || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || !url.port || Number(url.port) < 1024 || Number(url.port) === 5432
    || url.hash || [...url.searchParams.keys()].some(key => key !== 'schema')
    || (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) {
    throw new Error('拒绝非测试前缀库、非独立回环端口或非 public schema');
  }
  return url;
}
function verifyRedis(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('必须显式提供独立 REDIS_URL'); }
  if (!['redis:', 'rediss:'].includes(url.protocol)
    || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || !url.port || Number(url.port) < 1024 || Number(url.port) === 6379
    || !['', '/', '/0'].includes(url.pathname) || url.search || url.hash) {
    throw new Error('拒绝业务 Redis 端口或非独立 db0');
  }
  return url;
}
function verificationEnvironment(source = process.env, options = {}) {
  if (source.AGENT_VERIFY_ISOLATED !== 'true') throw new Error('必须显式确认 AGENT_VERIFY_ISOLATED=true');
  const database = verifyDatabase(source.DATABASE_URL);
  if (options.redis !== false) verifyRedis(source.REDIS_URL);
  const { isolatedEnvironment } = require('../run-safe-tests.cjs');
  const env = isolatedEnvironment(source);
  Object.assign(env, {
    AGENT_VERIFY_ISOLATED: 'true', DATABASE_URL: database.href,
    DOTENV_CONFIG_PATH: os.devNull,
    JWT_SECRET: randomBytes(32).toString('hex'),
    API_CONFIG_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  });
  if (options.redis !== false) env.REDIS_URL = source.REDIS_URL;
  return env;
}
module.exports = { verifyDatabase, verifyRedis, verificationEnvironment };
