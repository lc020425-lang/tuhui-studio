import express from 'express';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), staged: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  $queryRaw: mocks.queryRaw,
  workspaceReference: { findMany: mocks.staged },
  generatedImage: { findUnique: mocks.findUnique, updateMany: mocks.updateMany },
} }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/services/generation', () => ({ generateImage: vi.fn() }));
vi.mock('../src/services/imageLifecycle', () => ({ setImagesKept: vi.fn() }));
vi.mock('../src/middleware/rateLimits', () => ({ videoImageUploadRateLimit: (_req: unknown,_res:unknown,next:()=>void)=>next(), generateRateLimit: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/middleware/auth', () => ({
  userAuthMiddleware: (req: { userId?: string }, _res: unknown, next: () => void) => { req.userId = 'owner-1'; next(); },
  requireAnyUserPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { expectedGenerationMs, refreshGenerationEstimates } from '../src/services/generationEstimates';
import { generateImage } from '../src/services/generation';
import { generateRouter } from '../src/routes/generate';

const id = '6f1b6d0e-8c1f-4a52-9c55-2f4a7a3c9e10';
const shape = { provider: 'custom-images', model: 'gpt-image-2', width: 2048, height: 2048 };

function dispatch(method: string, url: string, body: Record<string, unknown> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, body, query: {}, params: {}, headers: {}, ip: '127.0.0.1', get: () => undefined };
    const res = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: value as Record<string, unknown> }); return this; },
    };
    (generateRouter as unknown as { handle: (r: unknown, s: unknown, next: (err?: Error & { statusCode?: number }) => void) => void }).handle(req, res, (error) => {
      if (error) res.status(error.statusCode || 500).json({ error: error.message });
      else reject(new Error(`${method} ${url} was not handled`));
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateMany.mockResolvedValue({ count: 1 });
});

describe('expected generation time', () => {
  it('prefers the same execution mode, falls back to all modes and ignores thin samples', async () => {
    mocks.queryRaw.mockResolvedValue([
      { ...shape, execution: 'server', p50: 34_000, samples: 40 },
      { ...shape, execution: 'browser', p50: 43_000, samples: 3 },
      { ...shape, execution: null, p50: 38_000, samples: 43 },
    ]);
    await refreshGenerationEstimates();
    expect(expectedGenerationMs({ ...shape, execution: 'server' })).toBe(36_000);
    expect(expectedGenerationMs({ ...shape, execution: 'browser' })).toBe(40_000);
    expect(expectedGenerationMs({ ...shape, width: 1024, height: 1024, execution: 'server' })).toBeUndefined();
  });
});

describe('generation status and view timing', () => {
  it('returns a thumbnail and an estimate for an in-flight task without leaking its shape fields', async () => {
    mocks.queryRaw.mockResolvedValue([{ ...shape, execution: 'server', p50: 30_000, samples: 9 }]);
    await refreshGenerationEstimates();
    mocks.findUnique.mockResolvedValue({
      id, status: 'running', imageUrl: '', error: null, diagnostics: '{}', attempts: 1, duration: 0,
      execution: 'server', isPublic: false, accessToken: 'token', thumbnailUrl: '', ...shape,
    });
    const pending = await dispatch('GET', `/status/${id}`);
    expect(pending.body).toMatchObject({
      status: 'running',
      expectedMs: 32_000,
      width: 2048,
      height: 2048,
      requestedWidth: 2048,
      requestedHeight: 2048,
      originalWidth: null,
      originalHeight: null,
      upscaled: false,
      cropped: false,
      padded: false,
    });
    expect(pending.body.provider).toBeUndefined();
    expect(pending.body.model).toBeUndefined();

    mocks.findUnique.mockResolvedValue({
      id, status: 'completed', imageUrl: '/uploads/a.png', error: null,
      diagnostics: JSON.stringify({
        requested_width: 1536,
        requested_height: 2048,
        requested_aspect_ratio: '3:4',
        original_width: 1024,
        original_height: 1536,
        output_width: 1536,
        output_height: 2048,
        upscaled: true,
        cropped: true,
        padded: false,
      }),
      attempts: 1, duration: 30_000,
      execution: 'server', isPublic: false, accessToken: 'token', thumbnailUrl: '/uploads/thumbnails/a.webp',
      ...shape, width: 1536, height: 2048,
    });
    const done = await dispatch('GET', `/status/${id}`);
    expect(done.body).toMatchObject({
      imageUrl: '/uploads/a.png?access_token=token',
      thumbnailUrl: '/uploads/thumbnails/a.webp?access_token=token',
      width: 1536,
      height: 2048,
      requestedWidth: 1536,
      requestedHeight: 2048,
      originalWidth: 1024,
      originalHeight: 1536,
      upscaled: true,
      cropped: true,
      padded: false,
    });
    expect(done.body.provider).toBeUndefined();
    expect(done.body.expectedMs).toBeUndefined();
  });

  it('accepts a real boolean to retain the master and leaves older requests unchanged', async () => {
    const payload = { provider: 'openai', model: 'gpt-image-2', prompt: 'Fixture' };
    vi.mocked(generateImage).mockResolvedValue({ id, imageUrl: '', duration: 0, pending: true, status: 'pending', execution: 'server' });
    expect((await dispatch('POST', '/', { ...payload, keepMaster: 'true' })).status).toBe(400);
    expect(generateImage).not.toHaveBeenCalled();
    expect((await dispatch('POST', '/', { ...payload, keepMaster: true })).status).toBe(200);
    expect(vi.mocked(generateImage).mock.calls[0][0]).toMatchObject({ keepMaster: true });
    await dispatch('POST', '/', payload);
    expect(vi.mocked(generateImage).mock.calls[1][0]).not.toHaveProperty('keepMaster');
  });

  it('allows the owner to restore only unexpired staged references without extending retention', async () => {
    const bytes = Buffer.from([137, 80, 78, 71]);
    mocks.staged.mockResolvedValueOnce([{ id, mime: 'image/png', bytes }]).mockResolvedValueOnce([]);
    const app = express().use(generateRouter);
    app.use((error: { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.sendStatus(error.statusCode || 500);
    });
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback address');
      const url = 'http://127.0.0.1:' + address.port + '/references/' + id;
      const result = await fetch(url);
      expect(result.status).toBe(200);
      expect(result.headers.get('cache-control')).toContain('no-store');
      expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
      expect(mocks.staged).toHaveBeenCalledWith(expect.objectContaining({
        where: { userId: 'owner-1', id: { in: [id] }, expiresAt: { gt: expect.any(Date) } },
      }));
      expect((await fetch(url)).status).toBe(404);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });

  it('exposes the HD download only for an owned completed image, even when the rendition is public', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'tuhui-master-'));
    const server = express().use(generateRouter).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback address');
      const url = 'http://127.0.0.1:' + address.port + '/' + id + '/master';
      const stored = {
        id, storageDir: root, imageUrl: '/uploads/' + id + '-attempt-hd-jpg.webp',
        status: 'completed', lifecycle: 'kept', isPublic: true, userId: 'owner-1',
      };
      const bytes = Buffer.from([255, 216, 255, 217]);
      await writeFile(path.join(root, '.' + id + '-attempt.master.jpg'), bytes);
      mocks.findUnique.mockResolvedValue(stored);
      const status = await dispatch('GET', '/status/' + id);
      expect(status.body.masterAvailable).toBe(true);
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(response.headers.get('content-disposition')).toContain('master.jpg');
      expect(response.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      expect(mocks.findUnique).toHaveBeenLastCalledWith(expect.objectContaining({
        where: expect.objectContaining({ id, userId: 'owner-1', status: 'completed', lifecycle: { not: 'discarded' } }),
      }));
      mocks.findUnique.mockResolvedValue(null);
      expect((await fetch(url + '?access_token=public')).status).toBe(404);
      for (const imageUrl of ['/uploads/legacy.png', '/uploads/other-attempt-hd-jpg.webp',
        '/uploads/' + id + '-missing-hd-png.png', '/uploads/' + id + '-../bad-hd-jpg.webp']) {
        mocks.findUnique.mockResolvedValue({ ...stored, imageUrl });
        expect((await fetch(url)).status).toBe(404);
      }
    } finally {
      server.close();
      server.closeAllConnections();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('records only the first view report of the owner', async () => {
    expect((await dispatch('POST', `/${id}/viewed`, { firstViewMs: 41_250 })).body).toEqual({ success: true });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id, userId: 'owner-1', firstViewMs: null },
      data: { firstViewMs: 41_250 },
    });
    expect((await dispatch('POST', `/${id}/viewed`, { firstViewMs: -1 })).status).toBe(400);
  });
});
