'use strict';

const { parseArgs } = require('./cli.cjs');
const { versionFromTag } = require('./build-metadata.cjs');
const { validateRepository } = require('./release-manifest.cjs');

const API_ORIGIN = 'https://api.github.com';
const MAX_TIMEOUT_MS = 15000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const PAGE_SIZE = 100;
const MAX_INVENTORY_PAGES = 10;
const messages = Object.freeze({
  INVALID_PUBLICATION_INPUT: 'Invalid publication repository, stable tag, revision, or deadline.',
  PUBLICATION_TOKEN_MISSING: 'Publication preflight requires a valid GH_TOKEN environment variable.',
  GITHUB_LOOKUP_FAILED: 'GitHub lookup could not be verified; publication is blocked.',
  GITHUB_RESPONSE_INVALID: 'GitHub returned invalid or oversized data; publication is blocked.',
  TAG_MISMATCH: 'The release tag does not point to the tested commit; publication is blocked.',
  RELEASE_EXISTS: 'A release already exists for this tag; publication is blocked.',
  PUBLICATION_CHECK_INCOMPLETE: 'The release inventory could not be exhausted within its bound; publication is blocked.',
  PUBLICATION_CHECK_TIMEOUT: 'Publication preflight exceeded its deadline; publication is blocked.',
});
class PublicationCheckError extends Error {
  constructor(code) {
    super(messages[code]);
    this.name = 'PublicationCheckError';
    this.code = code;
  }
}
function fail(code) { throw new PublicationCheckError(code); }
function requireActive(signal) {
  if (signal.aborted) fail('PUBLICATION_CHECK_TIMEOUT');
}
async function discard(response) {
  // No provider response text (including error bodies) is logged or propagated.
  if (response.body) await response.body.cancel().catch(() => {});
}
async function readJSON(response, signal) {
  if (!response.body) fail('GITHUB_RESPONSE_INVALID');
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  let length = 0;
  const chunks = [];
  try {
    while (true) {
      requireActive(signal);
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_JSON_BYTES) {
        cancel();
        fail('GITHUB_RESPONSE_INVALID');
      }
      chunks.push(Buffer.from(value));
    }
    requireActive(signal);
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      fail('GITHUB_RESPONSE_INVALID');
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

// Read-only GET preflight. Inject env/fetch only in tests. No token argument,
// credential/config-file reads, arbitrary API origin, shell, or write effects.
async function checkPublication(input, { fetchImpl = globalThis.fetch, env = process.env, timeoutMs = MAX_TIMEOUT_MS } = {}) {
  let repository;
  try {
    if (!input || typeof input.repository !== 'string') fail('INVALID_PUBLICATION_INPUT');
    repository = input.repository.toLowerCase();
    validateRepository('ghcr.io/' + repository);
    versionFromTag(input.tag);
    if (typeof input.revision !== 'string' || input.revision.length !== 40 || !/^[a-f0-9]+$/.test(input.revision)
        || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) fail('INVALID_PUBLICATION_INPUT');
  } catch {
    fail('INVALID_PUBLICATION_INPUT');
  }
  const token = env?.GH_TOKEN;
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096 || /[\x00-\x20\x7f]/.test(token)) {
    fail('PUBLICATION_TOKEN_MISSING');
  }
  const controller = new AbortController();
  const { signal } = controller;
  const prefix = API_ORIGIN + '/repos/' + repository;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'User-Agent': 'ai-drawing-platform-release-preflight',
    'Cache-Control': 'no-cache',
  };
  let timer;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PublicationCheckError('PUBLICATION_CHECK_TIMEOUT'));
      controller.abort();
    }, timeoutMs);
  });
  async function request(suffix) {
    requireActive(signal);
    const response = await fetchImpl(prefix + suffix, {
      method: 'GET', headers, redirect: 'error', cache: 'no-store', signal,
    });
    requireActive(signal);
    if (!response || !Number.isInteger(response.status) || response.redirected) fail('GITHUB_LOOKUP_FAILED');
    return response;
  }
  async function require200(suffix) {
    const response = await request(suffix);
    if (response.status !== 200) {
      await discard(response);
      fail('GITHUB_LOOKUP_FAILED');
    }
    return response;
  }
  async function verify() {
    const commitResponse = await require200('/commits/' + encodeURIComponent('refs/tags/' + input.tag));
    const commit = await readJSON(commitResponse, signal);
    if (!commit || Array.isArray(commit) || typeof commit !== 'object' || typeof commit.sha !== 'string') {
      fail('GITHUB_RESPONSE_INVALID');
    }
    if (commit.sha !== input.revision) fail('TAG_MISMATCH');

    const release = await request('/releases/tags/' + encodeURIComponent(input.tag));
    const releaseStatus = release.status;
    await discard(release);
    if (releaseStatus === 200) fail('RELEASE_EXISTS');
    // A thrown request, 401/403/429/5xx, redirect, or other status is NOT absence.
    if (releaseStatus !== 404) fail('GITHUB_LOOKUP_FAILED');

    // A tag lookup alone is not sufficient for drafts. Exhaust the authenticated
    // inventory using bounded, generated page paths; never follow a Link URL.
    for (let page = 1; page <= MAX_INVENTORY_PAGES; page += 1) {
      const response = await require200('/releases?per_page=' + PAGE_SIZE + '&page=' + page);
      const hasNext = /\brel\s*=\s*["']?next(?:["';,\s]|$)/i.test(response.headers.get('link') || '');
      const releases = await readJSON(response, signal);
      if (!Array.isArray(releases) || releases.length > PAGE_SIZE
          || releases.some(value => !value || Array.isArray(value) || typeof value !== 'object' || typeof value.tag_name !== 'string')) {
        fail('GITHUB_RESPONSE_INVALID');
      }
      // Refuse matching releases regardless of draft/prerelease/published state.
      if (releases.some(value => value.tag_name === input.tag)) fail('RELEASE_EXISTS');
      if (releases.length < PAGE_SIZE && !hasNext) {
        return { repository, tag: input.tag, revision: input.revision, releaseAbsent: true };
      }
    }
    fail('PUBLICATION_CHECK_INCOMPLETE');
  }
  try {
    // The race also bounds a stalled injected fetch/body that ignores abort.
    return await Promise.race([verify(), deadline]);
  } catch (error) {
    if (signal.aborted) fail('PUBLICATION_CHECK_TIMEOUT');
    if (error instanceof PublicationCheckError) throw error;
    // Do not propagate fetch/JSON errors, response text, URLs, or token values.
    fail('GITHUB_LOOKUP_FAILED');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

if (require.main === module) void (async () => {
  try {
    let args;
    try {
      args = parseArgs(process.argv.slice(2), ['--repository', '--tag', '--revision'], ['--repository', '--tag', '--revision']);
    } catch {
      fail('INVALID_PUBLICATION_INPUT');
    }
    await checkPublication({ repository: args['--repository'], tag: args['--tag'], revision: args['--revision'] });
    console.log('Publication preflight passed.');
  } catch (error) {
    const code = error instanceof PublicationCheckError ? error.code : 'GITHUB_LOOKUP_FAILED';
    console.error('release: ' + code + ': ' + messages[code]);
    process.exitCode = 1;
  }
})();

module.exports = { checkPublication };
