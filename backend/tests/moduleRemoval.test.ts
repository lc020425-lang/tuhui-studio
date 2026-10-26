import type * as ActualAuth from '../src/middleware/auth';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/middleware/auth', async original => ({ ...await original<typeof ActualAuth>(), userAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next() }));
import { promptRouter } from '../src/routes/prompt';
const app = express(); app.use(express.json()); app.use('/api/prompt', promptRouter);
describe('retired multi-scene prompt endpoint', () => {
  it.each(['post', 'get'] as const)('returns 404 for %s without calling a language model', async method => {
    const response = await request(app)[method]('/api/prompt/multi-scene').send({ productPrompt: '杯子', count: 4 });
    expect(response.status).toBe(404);
    expect(response.body.error).toContain('已移除');
  });
});
