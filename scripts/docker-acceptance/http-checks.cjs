'use strict';

/**
 * Bounded, fixture-only HTTP acceptance. Importing this module does no I/O.
 *
 * login(baseUrl, { username, password }) -> { token, userId } (SECRET; memory only)
 * createProof(baseUrl, session) -> { format: 1, assetId, versionId, ownerId, checksum, bytes }
 * verifyProof(baseUrl, session, proof) -> { verified, current, account, pages, asset }
 *
 * The controller owns Docker replacement and proof serialization. This module
 * only checks HTTP-visible persistence; it never operates Docker, reads a DB or
 * env file, executes frontend JS, or contacts model/provider/update commands.
 * HTML checks prove SPA delivery, not browser rendering. GET /api/assets/:id is
 * backed by the DB; its immutable /versions/:versionId/content is the original.
 * Contracts: backend/src/routes/{userAuth,assets,updates}.ts, assets/types.ts,
 * identity/session.ts, and frontend/src/App.tsx.
 *
 * Offline seam: createHttpChecks({ transport, timeoutMs?, maxResponseBytes? }).
 * transport({ url, method, headers, body?: Buffer, signal, maxResponseBytes })
 *   -> Promise<{ statusCode, headers: Record<string, string>, body: Buffer }>.
 * An injected transport must not redirect, log secrets or ignore cancellation;
 * the driver also bounds its deadline and checks its returned response size.
 * Defaults: 10s/request (max 30s), 1 MiB/response, no retries. The native adapter
 * bounds headers and streaming bodies and bypasses global/proxy agents. Errors
 * expose only fixed HttpAcceptanceError codes/messages, never server content.
 */
const http = require('node:http');
const {
  createHash,
  randomUUID
} = require('node:crypto');
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_REQUEST_BYTES = 16 * 1024;
const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UUID = new RegExp('^' + UUID_SOURCE + '$', 'i');
const ASSET_READ_PATH = new RegExp('^/api/assets/' + UUID_SOURCE + '(?:/versions/' + UUID_SOURCE + '/content)?$', 'i');
const PAGE_PATHS = ['/login', '/workspace', '/projects', '/asset-library', '/admin/dashboard'];
const FIXTURE_VERSIONS = new Set(['0.0.1', '0.0.2', '0.0.3', '0.0.4']);
const FIXTURE_REVISION = '0'.repeat(40);
// CRC-valid, decoded 1x1 RGBA red pixel. Original bytes, not a generated preview.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const CHECKSUM = sha256(PNG);
const ASSET_NAME = 'Docker acceptance persistence proof';
const ASSET_DESCRIPTION = 'Fixture-only 1x1 PNG; retained for container replacement checks.';
const PROOF_KEYS = ['format', 'assetId', 'versionId', 'ownerId', 'checksum', 'bytes'];
const MESSAGES = Object.freeze({
  UNSAFE_BASE_URL: 'Use an explicit non-development port on HTTP loopback without credentials, path, query or fragment.',
  INVALID_OPTIONS: 'HTTP acceptance options exceed the supported bounds.',
  INVALID_CREDENTIALS: 'Fixture login credentials are invalid.',
  INVALID_SESSION: 'A valid in-memory fixture session is required.',
  ADMIN_REQUIRED: 'The authenticated account must be the expected current administrator.',
  NOT_FIXTURE: 'Authenticated current metadata does not identify an allowed zero-revision fixture.',
  INVALID_PROOF: 'The persistence proof is not a supported non-secret fixture proof.',
  REQUEST_FAILED: 'The bounded fixture HTTP request failed.',
  REQUEST_TIMEOUT: 'The fixture HTTP request exceeded its total deadline.',
  RESPONSE_TOO_LARGE: 'The fixture HTTP response exceeded its byte limit.',
  REDIRECT_REFUSED: 'HTTP acceptance does not follow redirects.',
  HTTP_STATUS: 'The fixture returned an unexpected HTTP status.',
  INVALID_RESPONSE: 'The fixture returned an invalid HTTP response.',
  FRONTEND_HTML_INVALID: 'The route did not deliver the built frontend HTML shell.',
  ASSET_RECORD_MISMATCH: 'The persisted private asset record does not match the proof.',
  ASSET_SOURCE_MISMATCH: 'The private original asset bytes or response headers do not match the proof.'
});
class HttpAcceptanceError extends Error {
  constructor(code) {
    const safeCode = Object.hasOwn(MESSAGES, code) ? code : 'REQUEST_FAILED';
    super(MESSAGES[safeCode]);
    this.name = 'HttpAcceptanceError';
    this.code = safeCode;
  }
}
function fail(code) {
  throw new HttpAcceptanceError(code);
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isId(value) {
  return typeof value === 'string' && UUID.test(value);
}
// All public async boundaries discard raw exceptions, including causes and any
// caller-modified properties on an otherwise recognizable acceptance error.
async function safely(run) {
  try {
    return await run();
  } catch (error) {
    throw new HttpAcceptanceError(error instanceof HttpAcceptanceError ? error.code : 'REQUEST_FAILED');
  }
}
function validateBaseUrl(baseUrl) {
  // Validate the spelling BEFORE URL's normalization of numeric IP aliases,
  // dot paths, whitespace and default ports. localhost is pinned without DNS.
  if (typeof baseUrl !== 'string' || baseUrl.length > 128 || /\s/.test(baseUrl)) fail('UNSAFE_BASE_URL');
  const match = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})\/?$/.exec(baseUrl);
  if (!match) fail('UNSAFE_BASE_URL');
  const port = Number(match[2]);
  if (port > 65535 || port === 3001 || port === 5173) fail('UNSAFE_BASE_URL');
  return `http://${match[1] === 'localhost' ? '127.0.0.1' : match[1]}:${port}`;
}
function sessionFrom(value) {
  if (!isRecord(value) || !isId(value.userId) || typeof value.token !== 'string' || value.token.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.token) || /\s/.test(value.token)) fail('INVALID_SESSION');
  return {
    token: value.token,
    userId: value.userId
  };
}
function credentialsFrom(value) {
  if (!isRecord(value) || typeof value.username !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(value.username) || /\s/.test(value.username) || typeof value.password !== 'string' || !value.password.length || Buffer.byteLength(value.password, 'utf8') > 72) fail('INVALID_CREDENTIALS');
  return {
    username: value.username,
    password: value.password
  };
}
function proofFrom(value, session) {
  if (!isRecord(value) || Object.keys(value).length !== PROOF_KEYS.length || Object.keys(value).some(key => !PROOF_KEYS.includes(key)) || value.format !== 1 || !isId(value.assetId) || !isId(value.versionId) || value.ownerId !== session.userId || value.checksum !== CHECKSUM || value.bytes !== PNG.length) fail('INVALID_PROOF');
  return {
    format: 1,
    assetId: value.assetId,
    versionId: value.versionId,
    ownerId: value.ownerId,
    checksum: value.checksum,
    bytes: value.bytes
  };
}
function normalizedHeaders(headers) {
  if (!isRecord(headers)) fail('INVALID_RESPONSE');
  const result = Object.create(null);
  for (const [key, value] of Object.entries(headers)) {
    // Unrelated headers (including Set-Cookie arrays) are never surfaced.
    if (!['content-type', 'content-length', 'content-encoding', 'cache-control', 'vary', 'x-content-type-options'].includes(key.toLowerCase())) continue;
    if (typeof value !== 'string') fail('INVALID_RESPONSE');
    result[key.toLowerCase()] = value;
  }
  return result;
}
function checkLength(headers, maxBytes) {
  const length = headers['content-length'];
  if (length !== undefined) {
    if (!/^\d+$/.test(length)) fail('INVALID_RESPONSE');
    if (Number(length) > maxBytes) fail('RESPONSE_TOO_LARGE');
  }
}
function nativeTransport({
  url,
  method,
  headers,
  body,
  signal,
  maxResponseBytes
}) {
  return new Promise((resolve, reject) => {
    // URL and route are already guarded. A numeric hostname and agent:false
    // avoid DNS/proxy configuration and keep this independent of local services.
    const request = http.request(url, {
      method,
      headers,
      signal,
      agent: false,
      maxHeaderSize: 16384
    }, response => {
      let ended = false;
      const stop = code => {
        if (ended) return;
        ended = true;
        response.destroy();
        reject(new HttpAcceptanceError(code));
      };
      response.on('error', () => stop('REQUEST_FAILED'));
      response.on('aborted', () => stop('REQUEST_FAILED'));
      // Do not buffer error/redirect bodies: they can contain sensitive details.
      if (response.statusCode !== 200 && response.statusCode !== 201) {
        ended = true;
        resolve({
          statusCode: response.statusCode,
          headers: {},
          body: Buffer.alloc(0)
        });
        response.destroy();
        return;
      }
      try {
        checkLength(normalizedHeaders(response.headers), maxResponseBytes);
      } catch (error) {
        stop(error instanceof HttpAcceptanceError ? error.code : 'INVALID_RESPONSE');
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        if (ended) return;
        size += chunk.length;
        if (size > maxResponseBytes) {
          stop('RESPONSE_TOO_LARGE');
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        if (ended) return;
        ended = true;
        resolve({
          statusCode: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks, size)
        });
      });
    });
    request.on('error', () => reject(new HttpAcceptanceError('REQUEST_FAILED')));
    request.end(body);
  });
}
function createHttpChecks(options = {}) {
  if (!isRecord(options)) fail('INVALID_OPTIONS');
  const transport = options.transport === undefined ? nativeTransport : options.transport;
  const timeoutMs = options.timeoutMs === undefined ? 10000 : options.timeoutMs;
  const maxResponseBytes = options.maxResponseBytes === undefined ? MAX_RESPONSE_BYTES : options.maxResponseBytes;
  if (typeof transport !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > MAX_RESPONSE_BYTES) fail('INVALID_OPTIONS');
  async function request(baseUrl, path, {
    method = 'GET',
    session,
    body,
    headers = {},
    statuses = [200]
  } = {}) {
    const origin = validateBaseUrl(baseUrl);
    const permitted = method === 'GET' ? PAGE_PATHS.includes(path) || ['/api/user-auth/me', '/api/admin/updates'].includes(path) || ASSET_READ_PATH.test(path) : method === 'POST' && ['/api/user-auth/login', '/api/assets'].includes(path);
    if (!permitted || body && (!Buffer.isBuffer(body) || body.length > MAX_REQUEST_BYTES)) fail('REQUEST_FAILED');
    const abort = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new HttpAcceptanceError('REQUEST_TIMEOUT'));
        abort.abort();
      }, timeoutMs);
    });
    try {
      const response = await Promise.race([deadline, Promise.resolve().then(() => transport({
        url: origin + path,
        method,
        signal: abort.signal,
        maxResponseBytes,
        headers: {
          accept: '*/*',
          'accept-encoding': 'identity',
          ...headers,
          ...(session ? {
            authorization: 'Bearer ' + session.token
          } : {}),
          ...(body ? {
            'content-length': String(body.length)
          } : {})
        },
        body
      }))]);
      if (!isRecord(response) || !Number.isInteger(response.statusCode) || response.statusCode < 100 || response.statusCode > 599) fail('INVALID_RESPONSE');
      if (response.statusCode >= 300 && response.statusCode < 400) fail('REDIRECT_REFUSED');
      if (!statuses.includes(response.statusCode)) fail('HTTP_STATUS');
      const safeHeaders = normalizedHeaders(response.headers);
      checkLength(safeHeaders, maxResponseBytes);
      if (!Buffer.isBuffer(response.body)) fail('INVALID_RESPONSE');
      if (response.body.length > maxResponseBytes) fail('RESPONSE_TOO_LARGE');
      if (safeHeaders['content-encoding'] && safeHeaders['content-encoding'].toLowerCase() !== 'identity') fail('INVALID_RESPONSE');
      return {
        statusCode: response.statusCode,
        headers: safeHeaders,
        body: response.body
      };
    } catch (error) {
      abort.abort();
      throw new HttpAcceptanceError(error instanceof HttpAcceptanceError ? error.code : 'REQUEST_FAILED');
    } finally {
      clearTimeout(timer);
    }
  }
  async function json(baseUrl, path, config = {}) {
    const result = await request(baseUrl, path, {
      ...config,
      headers: {
        accept: 'application/json',
        ...config.headers
      }
    });
    if (!/^application\/json(?:\s*;|$)/i.test(result.headers['content-type'] || '')) fail('INVALID_RESPONSE');
    try {
      const value = JSON.parse(result.body.toString('utf8'));
      if (!isRecord(value)) fail('INVALID_RESPONSE');
      return value;
    } catch {
      fail('INVALID_RESPONSE');
    }
  }
  async function page(baseUrl, path) {
    const result = await request(baseUrl, path, {
      headers: {
        accept: 'text/html'
      }
    });
    const html = result.body.toString('utf8');
    const scripts = html.match(/<script\b[^>]*>/gi) || [];
    if (!/^text\/html(?:\s*;|$)/i.test(result.headers['content-type'] || '') || !/<!doctype\s+html\s*>/i.test(html) || !/<div\b[^>]*\bid\s*=\s*(["'])root\1[^>]*>/i.test(html) || !scripts.some(tag => /\btype\s*=\s*(["'])module\1/i.test(tag) && /\bsrc\s*=\s*(["'])\/assets\/[a-zA-Z0-9._-]+\.js\1/i.test(tag)) || /\/@vite\/client|\/src\/main\.[jt]sx?/i.test(html)) fail('FRONTEND_HTML_INVALID');
    return {
      path,
      statusCode: result.statusCode,
      checksum: sha256(result.body),
      bytes: result.body.length
    };
  }
  async function pages(baseUrl) {
    const evidence = [];
    for (const path of PAGE_PATHS) evidence.push(await page(baseUrl, path));
    return evidence;
  }
  async function attest(baseUrl, session) {
    const account = await json(baseUrl, '/api/user-auth/me', {
      session
    });
    if (account.id !== session.userId || account.isAdmin !== true || !Array.isArray(account.roles) || !account.roles.includes('admin')) fail('ADMIN_REQUIRED');
    const metadata = await json(baseUrl, '/api/admin/updates', {
      session
    });
    if (!isRecord(metadata.current) || metadata.current.revision !== FIXTURE_REVISION || !FIXTURE_VERSIONS.has(metadata.current.version)) fail('NOT_FIXTURE');
    return {
      current: {
        version: metadata.current.version,
        revision: FIXTURE_REVISION
      },
      account: {
        userId: session.userId,
        isAdmin: true
      }
    };
  }
  function checkRecord(row, proof) {
    const prefix = `/api/assets/${proof.assetId}/versions/${proof.versionId}`;
    if (!isRecord(row) || row.id !== proof.assetId || row.ownerId !== proof.ownerId || row.createdById !== proof.ownerId || row.visibility !== 'private' || row.name !== ASSET_NAME || row.description !== ASSET_DESCRIPTION || row.projectId !== null || row.schemeId !== null || !Array.isArray(row.versions) || row.versions.length !== 1) fail('ASSET_RECORD_MISMATCH');
    const version = row.versions[0];
    if (!isRecord(version) || version.id !== proof.versionId || version.assetId !== proof.assetId || version.number !== 1 || version.createdById !== proof.ownerId || version.name !== ASSET_NAME || version.description !== ASSET_DESCRIPTION || version.mime !== 'image/png' || version.width !== 1 || version.height !== 1 || version.bytes !== proof.bytes || version.checksum !== proof.checksum || version.contentPath !== prefix + '/content' || version.previewPath !== prefix + '/preview') fail('ASSET_RECORD_MISMATCH');
  }
  async function readAsset(baseUrl, session, proof) {
    const recordPath = '/api/assets/' + proof.assetId;
    const contentPath = `${recordPath}/versions/${proof.versionId}/content`;
    checkRecord(await json(baseUrl, recordPath, {
      session
    }), proof);
    // Never follow response-provided URLs, even if they resemble local content.
    const content = await request(baseUrl, contentPath, {
      session,
      headers: {
        accept: 'image/png'
      }
    });
    const directives = (content.headers['cache-control'] || '').toLowerCase().split(',').map(value => value.trim());
    const vary = (content.headers.vary || '').toLowerCase().split(',').map(value => value.trim());
    if (!/^image\/png(?:\s*;|$)/i.test(content.headers['content-type'] || '') || !directives.includes('private') || !directives.includes('no-store') || !vary.includes('authorization') || content.headers['x-content-type-options'] !== 'nosniff' || content.body.length !== proof.bytes || sha256(content.body) !== proof.checksum || !content.body.equals(PNG)) fail('ASSET_SOURCE_MISMATCH');
    // A formerly private asset becoming public must not count as persistence.
    for (const path of [recordPath, contentPath]) await request(baseUrl, path, {
      statuses: [401, 403]
    });
    return {
      ...proof,
      recordVerified: true,
      sourceVerified: true,
      privateVerified: true
    };
  }
  return {
    login(baseUrl, credentials) {
      return safely(async () => {
        const origin = validateBaseUrl(baseUrl);
        const input = credentialsFrom(credentials);
        await page(origin, '/login');
        // Authentication bootstrap is the sole POST before fixture attestation;
        // no business write can be authorized without obtaining this session.
        const result = await json(origin, '/api/user-auth/login', {
          method: 'POST',
          headers: {
            'content-type': 'application/json'
          },
          body: Buffer.from(JSON.stringify(input))
        });
        const session = sessionFrom(result);
        if (result.isAdmin !== true || !Array.isArray(result.roles) || !result.roles.includes('admin')) fail('ADMIN_REQUIRED');
        await attest(origin, session);
        return session;
      });
    },
    createProof(baseUrl, inputSession) {
      return safely(async () => {
        const origin = validateBaseUrl(baseUrl);
        const session = sessionFrom(inputSession);
        await pages(origin);
        const boundary = 'aip-accept-' + randomUUID();
        const parts = Object.entries({
          name: ASSET_NAME,
          description: ASSET_DESCRIPTION,
          visibility: 'private'
        }).map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
        const body = Buffer.concat([...parts, Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="acceptance-proof.png"\r\nContent-Type: image/png\r\n\r\n`), PNG, Buffer.from(`\r\n--${boundary}--\r\n`)]);
        // No cached attestation: the last HTTP exchange before the only business
        // write is authenticated current fixture metadata, after current /me.
        await attest(origin, session);
        const row = await json(origin, '/api/assets', {
          method: 'POST',
          session,
          body,
          headers: {
            'content-type': 'multipart/form-data; boundary=' + boundary
          },
          statuses: [201]
        });
        if (!isId(row.id) || !Array.isArray(row.versions) || row.versions.length !== 1 || !isRecord(row.versions[0]) || !isId(row.versions[0].id)) fail('ASSET_RECORD_MISMATCH');
        const proof = {
          format: 1,
          assetId: row.id,
          versionId: row.versions[0].id,
          ownerId: session.userId,
          checksum: CHECKSUM,
          bytes: PNG.length
        };
        checkRecord(row, proof);
        await readAsset(origin, session, proof);
        return proof;
      });
    },
    verifyProof(baseUrl, inputSession, inputProof) {
      return safely(async () => {
        const origin = validateBaseUrl(baseUrl);
        const session = sessionFrom(inputSession);
        const proof = proofFrom(inputProof, session);
        const html = await pages(origin);
        const attestation = await attest(origin, session);
        const asset = await readAsset(origin, session, proof);
        return {
          verified: true,
          ...attestation,
          pages: html,
          asset
        };
      });
    }
  };
}
module.exports = {
  ...createHttpChecks(),
  createHttpChecks,
  validateBaseUrl,
  HttpAcceptanceError
};
