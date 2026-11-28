import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logInfo = vi.hoisted(() => vi.fn());
vi.mock('../src/utils/logger', () => ({
  logger: { info: logInfo, warn: vi.fn(), error: vi.fn() },
}));

import { formatRequestRoute, requestLogger } from '../src/middleware/requestLogger';
import { errorHandler } from '../src/middleware/errorHandler';
import { HttpError } from '../src/utils/httpError';

describe('requestLogger route preservation', () => {
  beforeEach(() => {
    logInfo.mockReset();
  });

  it('preserves full mounted sub-router paths on both success and error responses', async () => {
    const app = express();
    app.use(requestLogger);
    app.use('/api/videos/images', (_req, res) => {
      res.status(401).json({ error: 'Unauthorized' });
    });

    const videoRouter = express.Router();
    videoRouter.post('/', (_req, res) => res.status(202).json({ ok: true }));
    videoRouter.post('/fail', (_req, _res, next) => next(new HttpError(422, 'Rejected')));
    videoRouter.get('/:id', (_req, _res, next) => next(new Error('Boom')));
    app.use('/api/videos', videoRouter);
    app.use(errorHandler);

    const okRes = await request(app).post('/api/videos');
    expect(okRes.status).toBe(202);
    expect(okRes.headers['x-request-id']).toBeTruthy();

    const errRes = await request(app).post('/api/videos/fail');
    expect(errRes.status).toBe(422);

    const paramErrRes = await request(app).get('/api/videos/abc-123?foo=bar');
    expect(paramErrRes.status).toBe(500);

    const authRes = await request(app).post('/api/videos/images');
    expect(authRes.status).toBe(401);
    expect(authRes.headers['x-request-id']).toBeTruthy();

    const routes = logInfo.mock.calls
      .filter(([msg]) => msg === 'http_request_finished')
      .map(([, meta]) => ({ method: meta.method, route: meta.route, status: meta.status }));

    expect(routes).toEqual([
      { method: 'POST', route: '/api/videos', status: 202 },
      { method: 'POST', route: '/api/videos/fail', status: 422 },
      { method: 'GET', route: '/api/videos/:id', status: 500 },
      { method: 'POST', route: '/api/videos/images', status: 401 },
    ]);
  });

  it('reconstructs root sub-router mount path when Express clears baseUrl on error', () => {
    const route = formatRequestRoute({
      baseUrl: '',
      path: '/api/videos',
      originalUrl: '/api/videos?retry=1',
      route: { path: '/' },
    } as unknown as Parameters<typeof formatRequestRoute>[0]);
    expect(route).toBe('/api/videos');
  });
});
