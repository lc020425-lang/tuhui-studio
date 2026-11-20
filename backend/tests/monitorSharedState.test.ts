import { it, vi, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
const db = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({
  prisma: { generatedImage: db, apiConfig: { findMany: async () => [] } },
}));
import { registerMonitoringRoutes } from '../src/modules/admin/monitoring.http';
const row = (id: string, status: string) => ({
  id,
  provider: 'fixture',
  model: 'fixture',
  status,
  createdAt: new Date(),
  completedAt: null,
  diagnostics: '{}',
  imageUrl: '',
  prompt: '',
  attempts: 1,
  duration: 1,
  user: null,
});
it('reads running and new terminal rows across processes, including uncached detail', async () => {
  const history = Array.from({ length: 5 }, (_, i) => row(String(i), 'completed'));
  const running = row('active', 'running');
  db.findMany.mockImplementation(async ({ where }) =>
    where.status === 'running' ? [running] : [...history],
  );
  db.findUnique.mockResolvedValue(running);
  const app = express();
  const router = express.Router();
  registerMonitoringRoutes(router);
  app.use(router);
  expect((await request(app).get('/monitor/realtime/active')).status).toBe(200);
  expect((await request(app).get('/monitor/realtime')).body).toMatchObject({ activeCount: 1 });
  history.unshift(row('new', 'completed'));
  expect((await request(app).get('/monitor/realtime')).body.recent).toHaveLength(6);
});
