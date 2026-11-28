import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ answer: vi.fn(), config: vi.fn() }));
vi.mock('../src/middleware/auth', () => ({ userAuthMiddleware: (req: express.Request & { userId?: string }, res: express.Response, next: express.NextFunction) => { if (!req.headers.authorization) return res.status(401).json({ error: 'sign in' }); req.userId = req.headers.authorization; next(); }, requireUserPermission: () => (req: express.Request, res: express.Response, next: express.NextFunction) => req.headers['x-denied'] ? res.status(403).json({ error: 'denied' }) : next() }));
vi.mock('../src/middleware/rateLimits', () => ({ agentChatRateLimit: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn() } }));
vi.mock('../src/services/companionChat', async () => ({ ...await vi.importActual('../src/services/companionChat'), answerCompanion: mocks.answer, getCompanionConfig: mocks.config }));
import { companionRouter } from '../src/routes/companion';
const app = express();
app.use(express.json());
app.use('/api/companion', companionRouter);
app.use((error: Error & { statusCode?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.statusCode || 500).json({ error: error.message }));
const body = { messages: [{ role: 'user', content: 'hello' }] };
beforeEach(() => { vi.resetAllMocks(); mocks.config.mockResolvedValue({ mode: 'ai' }); mocks.answer.mockImplementation(async (_input, _signal, emit) => emit('回复')); });
describe('companion routes', () => {
  it('requires login and creation permission for config and chat', async () => {
    expect((await request(app).get('/api/companion/config')).status).toBe(401);
    expect((await request(app).post('/api/companion/chat').send(body)).status).toBe(401);
    expect((await request(app).get('/api/companion/config').set('Authorization', 'user').set('x-denied', '1')).status).toBe(403);
    expect(mocks.answer).not.toHaveBeenCalled();
  });
  it('rejects invalid messages before opening the stream', async () => {
    const response = await request(app).post('/api/companion/chat').set('Authorization', 'user').send({ messages: [{ role: 'system', content: 'bad' }] });
    expect(response.status).toBe(400);
    expect(mocks.answer).not.toHaveBeenCalled();
  });
  it('uses the widget SSE contract and disables proxy buffering', async () => {
    const response = await request(app).post('/api/companion/chat').set('Authorization', 'user').send(body);
    expect(response.status).toBe(200);
    expect(response.headers['x-accel-buffering']).toBe('no');
    expect(response.headers['cache-control']).toContain('no-transform');
    expect(response.text).toContain('event: delta');
    expect(response.text).toContain('"content":"回复"');
    expect(response.text).toContain('event: done');
  });
  it('does not expose raw provider failures and releases the per-user slot', async () => {
    mocks.answer.mockRejectedValueOnce(new Error('private-key-upstream-error'));
    const failed = await request(app).post('/api/companion/chat').set('Authorization', 'user').send(body);
    expect(failed.text).toContain('event: error');
    expect(failed.text).not.toContain('private-key');
    expect((await request(app).post('/api/companion/chat').set('Authorization', 'user').send(body)).text).toContain('event: done');
  });
  it('cancels the upstream reply when the browser disconnects', async () => {
    let signal: AbortSignal | undefined;
    mocks.answer.mockImplementationOnce(async (_input, activeSignal) => {
      signal = activeSignal;
      return new Promise((_resolve, reject) => activeSignal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    });
    const pending = request(app).post('/api/companion/chat').set('Authorization', 'disconnect-user').send(body);
    const settled = pending.then(() => null, error => error);
    await vi.waitFor(() => expect(signal).toBeDefined());
    pending.abort(); await settled;
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
    expect((await request(app).post('/api/companion/chat').set('Authorization', 'disconnect-user').send(body)).status).toBe(200);
  });
  it('allows only one live reply per account, independently of other accounts', async () => {
    let finish!: () => void;
    mocks.answer.mockImplementationOnce(async (_input, _signal, emit) => { await new Promise<void>(resolve => { finish = resolve; }); emit('done'); });
    const first = request(app).post('/api/companion/chat').set('Authorization', 'user-a').send(body).then(response => response);
    await vi.waitFor(() => expect(mocks.answer).toHaveBeenCalledOnce());
    expect((await request(app).post('/api/companion/chat').set('Authorization', 'user-a').send(body)).status).toBe(429);
    expect((await request(app).post('/api/companion/chat').set('Authorization', 'user-b').send(body)).status).toBe(200);
    finish();
    await first;
  });
});
