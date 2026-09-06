'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

function createTestContext(projectRoot, source = process.env) {
  const root = fs.realpathSync(projectRoot);
  const fixture = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ai-drawing-tests-'));
  const dotenv = path.join(fixture, '.env');
  fs.writeFileSync(dotenv, '', { flag: 'wx', mode: 0o600 });
  const env = {};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT']) if (source[key]) env[key] = source[key];
  Object.assign(env, {
    NODE_ENV: 'test', LOG_TO_FILES: 'false', HOME: fixture, USERPROFILE: fixture,
    TEMP: os.tmpdir(), TMP: os.tmpdir(), TMPDIR: os.tmpdir(),
    DATABASE_URL: 'file:' + path.join(fixture, 'unit.db').replace(/\\/g, '/'),
    DOTENV_CONFIG_PATH: dotenv,
    UPLOAD_DIR: path.join(fixture, 'uploads'), VIDEO_UPLOAD_DIR: path.join(fixture, 'videos'), LOG_DIR: path.join(fixture, 'logs'),
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    API_CONFIG_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    ADMIN_PASSWORD: crypto.randomBytes(24).toString('base64url'), ADMIN_USERNAME: 'test-admin',
    CHECKPOINT_DISABLE: '1', PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true',
    NODE_OPTIONS: '--require=' + JSON.stringify(path.join(root, 'scripts/testing/offline-network.cjs')),
  });
  return { fixture, env };
}
module.exports = { createTestContext };
