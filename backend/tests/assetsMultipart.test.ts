import { expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { spawnSync } from 'node:child_process';
import path from 'node:path';

it('a malformed rejected file part returns 400 without an unhandled stream error or a leaked upload', () => {
  // Run the real server boundary in a child so an unhandled stream error is a
  // measurable process exit, not an error accidentally absorbed by Vitest.
  const backend = path.resolve(__dirname, '..');
  const worker = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const express = require('express');
    const request = require('supertest');
    const jwt = require('jsonwebtoken');
    const sharp = require('sharp');
    const { prisma } = require('./src/utils/prisma');
    const { createAssetService } = require('./src/assets/service');
    const { createAssetsRouter } = require('./src/routes/assets');
    (async () => {
      const user = await prisma.user.create({ data: { username: 'multipart-crash-fixture', password: 'not-a-login' } });
      const token = jwt.sign({ userId: user.id, tokenType: 'user', tokenVersion: 0 }, process.env.JWT_SECRET);
      const app = express();
      app.use('/api/assets', createAssetsRouter(createAssetService(prisma, { uploadDir: process.env.UPLOAD_DIR })));
      app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ error: 'fixture error' }));
      const malformed = '--fault\\r\\nContent-Disposition: form-data; name="wrong-file-field"; filename="product.png"\\r\\nContent-Type: image/png\\r\\n\\r\\nunterminated';
      const response = await request(app).post('/api/assets').auth(token, { type: 'bearer' })
        .set('Content-Type', 'multipart/form-data; boundary=fault').send(malformed);
      assert.equal(response.status, 400);
      assert.equal(await prisma.asset.count(), 0);
      const assetRoot = path.join(process.env.UPLOAD_DIR, 'assets');
      assert.ok(!fs.existsSync(assetRoot) || fs.readdirSync(assetRoot).length === 0);
      const image = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#abc' } }).png().toBuffer();
      const next = await request(app).post('/api/assets').auth(token, { type: 'bearer' }).field('name', 'After malformed request').attach('file', image, 'ok.png');
      assert.equal(next.status, 201);
      assert.equal(await prisma.asset.count(), 1);
      await prisma.$disconnect();
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ['-r', path.join(backend, 'node_modules/ts-node/register/transpile-only.js'), '-e', worker], {
    cwd: backend, env: fixture.env, windowsHide: true, encoding: 'utf8', timeout: 20_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
}, 25_000);
