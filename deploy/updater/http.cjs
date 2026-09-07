'use strict';

const http = require('node:http');
const {
  timingSafeEqual
} = require('node:crypto');
const {
  UpdateError,
  requireThat,
  exactBody,
  validateVersion
} = require('./contract.cjs');
function createUpdateServer({
  token,
  updater
}) {
  requireThat(typeof token === 'string' && /^[a-f0-9]{64,128}$/.test(token), 'TOKEN_REQUIRED', '服务器更新凭证未安全配置', 503);
  const credential = Buffer.from('Bearer ' + token);
  return http.createServer({
    requestTimeout: 15000,
    headersTimeout: 10000,
    maxHeaderSize: 8192
  }, async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(JSON.stringify(body));
    };
    try {
      const supplied = Buffer.from(typeof req.headers.authorization === 'string' ? req.headers.authorization : '');
      requireThat(supplied.length === credential.length && timingSafeEqual(supplied, credential), 'UNAUTHORIZED', '更新器认证失败', 401);
      if (req.method === 'GET' && req.url === '/v1/status') {
        reply(200, updater.status());
        return;
      }
      requireThat(req.method === 'POST' && ['/v1/check', '/v1/upgrade', '/v1/rollback'].includes(req.url), 'NOT_FOUND', 'Not found', 404);
      requireThat(/^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''));
      let size = 0,
        body = '';
      for await (const chunk of req) {
        size += chunk.length;
        requireThat(size <= 4096, 'BODY_TOO_LARGE', '请求过大', 413);
        body += chunk.toString('utf8');
      }
      let value;
      try {
        value = JSON.parse(body);
      } catch {
        requireThat(false);
      }
      if (req.url === '/v1/check') {
        exactBody(value, []);
        reply(200, await updater.check());
        return;
      }
      exactBody(value, ['version']);
      validateVersion(value.version);
      reply(202, await updater.start(req.url.endsWith('/upgrade') ? 'upgrade' : 'rollback', value.version));
    } catch (error) {
      if (error instanceof UpdateError) reply(error.status, {
        error: error.message,
        code: error.code
      });else reply(503, {
        error: '更新服务操作失败，请在服务器检查配置、权限和网络；未回显底层输出',
        code: 'UPDATER_UNAVAILABLE'
      });
    }
  });
}
module.exports = {
  createUpdateServer
};
