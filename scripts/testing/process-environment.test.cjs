'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createTestContext } = require('./process-environment.cjs');
const root = path.resolve(__dirname, '../..');

test('test environment excludes inherited credentials, proxy and dotenv overrides', () => {
  const context = createTestContext(root, { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, OPENAI_API_KEY: 'fixture-do-not-inherit', HTTP_PROXY: 'http://fixture.invalid', DATABASE_URL: 'postgresql://fixture.invalid/db', NODE_OPTIONS: '--require=untrusted.js', DOTENV_CONFIG_PATH: 'untrusted.env' });
  assert.equal(context.env.OPENAI_API_KEY, undefined);
  assert.equal(context.env.HTTP_PROXY, undefined);
  assert.equal(context.env.NODE_ENV, 'test');
  assert.equal(context.env.LOG_TO_FILES, 'false');
  assert.ok(context.env.DATABASE_URL.startsWith('file:' + context.fixture.replace(/\\/g, '/')));
  assert.equal(fs.readFileSync(context.env.DOTENV_CONFIG_PATH, 'utf8'), '');
  assert.ok(context.env.NODE_OPTIONS.includes('offline-network.cjs'));
  assert.ok(!context.env.NODE_OPTIONS.includes('untrusted'));
});

test('each invocation allocates a different fresh local fixture without deleting anything', () => {
  const first = createTestContext(root); const second = createTestContext(root);
  assert.notEqual(first.fixture, second.fixture);
  const marker = path.join(first.fixture, 'keep-me.txt'); fs.writeFileSync(marker, 'retain');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'retain');
  assert.ok(!fs.existsSync(first.env.DATABASE_URL.slice(5)));
});

test('isolated secrets are generated independently and have no development defaults', () => {
  const a = createTestContext(root); const b = createTestContext(root);
  for (const key of ['JWT_SECRET', 'API_CONFIG_ENCRYPTION_KEY', 'ADMIN_PASSWORD']) {
    assert.ok(a.env[key].length >= 32);
    assert.ok(a.env[key] !== b.env[key]);
  }
});
