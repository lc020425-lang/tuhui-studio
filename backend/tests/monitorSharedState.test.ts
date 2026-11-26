import { it, vi, expect, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const imgDb = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn() }));
const vidDb = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn() }));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    generatedImage: imgDb,
    generatedVideo: vidDb,
    apiConfig: { findMany: async () => [] },
  },
}));
vi.mock('../src/services/videoAccess', () => ({ videoUrlForAccess: () => '/videos/mock.mp4' }));

import { registerMonitoringRoutes } from '../src/modules/admin/monitoring.http';

const imageRow = (id: string, status: string, createdAt = new Date()) => ({
  id,
  provider: 'fixture',
  model: 'fixture-image',
  status,
  createdAt,
  completedAt: status === 'running' ? null : createdAt,
  diagnostics: '{}',
  imageUrl: '',
  prompt: 'draw',
  attempts: 1,
  duration: 1200,
  user: null,
});

const videoRow = (id: string, status: string, createdAt = new Date(), completedAt: Date | null = null) => ({
  id,
  userId: 'user-1',
  provider: 'custom-video',
  model: 'grok-imagine-video-1.5',
  status,
  createdAt,
  completedAt,
  prompt: '展示服装',
  error: null,
  videoUrl: status === 'completed' ? '/videos/mock.mp4' : '',
  user: { username: 'designer', displayName: '设计同事' },
});

beforeEach(() => {
  vi.resetAllMocks();
  vidDb.findMany.mockResolvedValue([]);
  vidDb.findUnique.mockResolvedValue(null);
});

it('reads running and new terminal rows across processes, including uncached detail', async () => {
  const history = Array.from({ length: 5 }, (_, i) => imageRow(String(i), 'completed'));
  const running = imageRow('active', 'running');
  imgDb.findMany.mockImplementation(async ({ where }) =>
    where.status === 'running' ? [running] : [...history],
  );
  imgDb.findUnique.mockResolvedValue(running);
  const app = express();
  const router = express.Router();
  registerMonitoringRoutes(router);
  app.use(router);
  expect((await request(app).get('/monitor/realtime/active')).status).toBe(200);
  expect((await request(app).get('/monitor/realtime')).body).toMatchObject({ activeCount: 1 });
  history.unshift(imageRow('new', 'completed'));
  expect((await request(app).get('/monitor/realtime')).body.recent).toHaveLength(6);
});

it('includes active and completed video generations in realtime monitor and call detail', async () => {
  const t1 = new Date('2026-11-26T09:25:16Z');
  const t2 = new Date('2026-11-26T09:25:42Z');
  const activeVideo = videoRow('vid-active', 'in_progress', t2, null);
  const doneVideo = videoRow('vid-done', 'completed', t1, t2);
  imgDb.findMany.mockResolvedValue([]);
  imgDb.findUnique.mockResolvedValue(null);
  vidDb.findMany.mockImplementation(async ({ where }) =>
    Array.isArray(where.status?.in) && where.status.in.includes('queued') ? [activeVideo] : [doneVideo],
  );
  vidDb.findUnique.mockResolvedValue(doneVideo);

  const app = express();
  const router = express.Router();
  registerMonitoringRoutes(router);
  app.use(router);

  const snap = await request(app).get('/monitor/realtime');
  expect(snap.status).toBe(200);
  expect(snap.body.activeCount).toBe(1);
  expect(snap.body.active[0]).toMatchObject({ call_id: 'vid-active', endpoint: '/api/videos', stage: 'generate' });
  expect(snap.body.recent[0]).toMatchObject({
    call_id: 'vid-done',
    endpoint: '/api/videos',
    status: 'completed',
    duration_ms: 26000,
    image_url: null,
  });

  const detail = await request(app).get('/monitor/realtime/vid-done');
  expect(detail.status).toBe(200);
  expect(detail.body).toMatchObject({ call_id: 'vid-done', endpoint: '/api/videos', duration_ms: 26000 });
});
