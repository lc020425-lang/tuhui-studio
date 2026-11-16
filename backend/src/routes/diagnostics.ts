import express, { Router, type RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { authMiddleware, userAuthMiddleware } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { getBuildInfo } from '../services/buildInfo';
import { getHealthStatus } from '../services/runtimeStatus';
import { clientIpFamily, diagnosticsStore, sanitizeDiagnostic } from '../services/connectionDiagnostics';

export function currentFrontendBuild(): string {
  try { return readFileSync(path.join(process.env.FRONTEND_DIST_DIR || path.resolve(__dirname, '../../../frontend/dist'), 'index.html'), 'utf8').match(/\/assets\/(index-[A-Za-z0-9_-]+)\.js/)?.[1] || 'development'; }
  catch { return 'unknown'; }
}
const limiter = (limit: number) => rateLimit({ windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: '检测过于频繁，请稍后再试。' } });
const sameOrigin: RequestHandler = (req, res, next) => {
  const origin = req.get('origin');
  if (req.get('sec-fetch-site') === 'cross-site') { res.sendStatus(403); return; }
  if (origin) { try { if (new URL(origin).host !== req.get('host')) { res.sendStatus(403); return; } } catch { res.sendStatus(403); return; } }
  next();
};
export const diagnosticsRouter = Router();
diagnosticsRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store, no-transform'); next(); }, sameOrigin, limiter(90));
diagnosticsRouter.get('/ping', (_req, res) => {
  const build = getBuildInfo();
  res.json({ ok: true, requestId: res.locals.requestId || randomUUID(), at: new Date().toISOString(), version: build.version, revision: build.revision, frontendBuild: currentFrontendBuild(), ipFamily: clientIpFamily(_req.ip) });
});
diagnosticsRouter.get('/session', userAuthMiddleware, (_req, res) => res.json({ ok: true }));
diagnosticsRouter.post('/upload', limiter(6), express.raw({ type: 'application/octet-stream', limit: '64kb' }), (req, res) => {
  if (!Buffer.isBuffer(req.body)) { res.status(415).json({ error: 'Expected a binary test payload' }); return; }
  res.json({ ok: true, receivedBytes: req.body.length });
});
let streams = 0;
diagnosticsRouter.get('/stream', limiter(6), (_req, res) => {
  if (streams >= 20) { res.status(429).json({ error: '检测繁忙，请稍后再试。' }); return; }
  streams++;
  res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
  let sequence = 0; let closed = false;
  const write = () => { res.write(`data: ${JSON.stringify({ sequence: sequence++, sentAt: Date.now() })}\n\n`); };
  write();
  const interval = setInterval(() => { write(); if (sequence >= 4) { cleanup(); res.end(); } }, 650);
  const cleanup = () => { if (closed) return; closed = true; streams--; clearInterval(interval); };
  res.once('close', cleanup);
});
diagnosticsRouter.post('/events', limiter(20), express.json({ limit: '16kb', strict: true }), asyncHandler(async (req, res) => {
  const inputs = req.body?.events;
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 10) { res.status(400).json({ error: 'Expected 1–10 diagnostic events' }); return; }
  const events = inputs.map(value => sanitizeDiagnostic(value, req.get('user-agent') || '', clientIpFamily(req.ip)));
  if (events.some(e => !e)) { res.status(400).json({ error: 'Invalid diagnostic event' }); return; }
  const droppedBefore = diagnosticsStore.status().dropped;
  for (const event of events) if (event) diagnosticsStore.record(event);
  await diagnosticsStore.flush();
  if (diagnosticsStore.status().storageError || diagnosticsStore.status().dropped !== droppedBefore) { res.status(503).json({ error: '报告暂时无法保存，请保留本地诊断摘要。' }); return; }
  res.status(202).json({ accepted: events.length, ids: events.map(e => e!.id) });
}));
export const adminDiagnosticsRouter = Router();
adminDiagnosticsRouter.use(authMiddleware, limiter(30));
adminDiagnosticsRouter.get('/', asyncHandler(async (req, res) => {
  const hours = [24, 168, 336].includes(Number(req.query.hours)) ? Number(req.query.hours) : 24;
  const query = typeof req.query.q === 'string' && /^[a-zA-Z0-9-]{0,64}$/.test(req.query.q) ? req.query.q : '';
  res.setHeader('Cache-Control', 'no-store');
  const [report, health] = await Promise.all([diagnosticsStore.snapshot(hours, query), getHealthStatus().catch(() => null)]);
  res.json({ ...report, health: health ? { database: health.database, redis: health.redis, worker: health.worker, degraded: health.degraded } : null, frontendBuild: currentFrontendBuild() });
}));
