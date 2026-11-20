import { existsSync } from 'fs';
import { resolve } from 'path';
import type { RequestHandler } from 'express';
import type { Response } from 'express';

// The same project-relative path is used from src/services and dist/services.
const marker = process.env.UPDATE_MAINTENANCE_FILE?.trim()
  || resolve(__dirname, '../../../.aiproject/maintenance.lock');
let stopping = false;
let lockObserved = false;
let requests = 0;
let jobs = 0;
let uncertainRequests = 0;
let quietSince = Date.now();
const trackedResponses = new WeakMap<Response, () => void>();

/** The transport no longer owns work. Detached business operations must be tracked separately. */
export function detachMaintenanceTransport(res: Response): void { trackedResponses.get(res)?.(); }

export function isMaintenanceActive(): boolean {
  const fileLocked = existsSync(marker);
  if (fileLocked && !lockObserved) {
    lockObserved = true;
    quietSince = Date.now();
  } else if (!fileLocked && lockObserved) {
    lockObserved = false;
  }
  return stopping || fileLocked;
}
export function beginMaintenance(): void { stopping = true; quietSince = Date.now(); }
export function maintenanceStatus() {
  const enabled = isMaintenanceActive();
  const uncertain = uncertainRequests > 0;
  return { enabled, requests, jobs, uncertain,
    drained: enabled && requests === 0 && jobs === 0 && !uncertain && Date.now() - quietSince >= 5000,
    scope: 'local-process-only' };
}
export async function trackMaintenanceWork<T>(work: () => Promise<T>): Promise<T> {
  jobs += 1;
  quietSince = Date.now();
  try { return await work(); }
  finally { jobs -= 1; quietSince = Date.now(); }
}

export function isMaintenanceRead(method: string, path: string): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  return ['/api/health', '/api/runtime-status', '/api/maintenance-status'].includes(path)
    || /^\/api\/generate\/status\/[a-f0-9-]+$/i.test(path)
    || /^\/api\/open-webui\/images\/[a-f0-9-]+$/i.test(path);
}

export const maintenanceGate: RequestHandler = (req, res, next) => {
  if (!req.path.startsWith('/api/')) { next(); return; }
  if (isMaintenanceRead(req.method, req.path)) { next(); return; }
  // Remote video completion is materialized by polling, not by a video worker.
  // Permit this authenticated owner route to finish existing work, and TRACK it
  // below so an in-flight download/refund cannot be mistaken for a drained API.
  const completesExistingVideo = req.method === 'GET' && /^\/api\/videos\/[a-f0-9-]{36}$/i.test(req.path);
  if (isMaintenanceActive() && !completesExistingVideo) {
    res.setHeader('Retry-After', '30');
    res.status(503).json({ error: '平台正在维护，请稍后重试；已提交任务不会自动重新生成', code: 'MAINTENANCE' });
    return;
  }
  requests += 1;
  quietSince = Date.now();
  let finished = false;
  let uncertain = false;
  const release = () => {
    if (finished) return;
    finished = true;
    requests -= 1;
    quietSince = Date.now();
  };
  const confirmCompletion = () => {
    trackedResponses.delete(res);
    if (uncertain) { uncertainRequests -= 1; uncertain = false; quietSince = Date.now(); }
    release();
  };
  trackedResponses.set(res, confirmCompletion);
  // After a socket close Node may never emit `finish`, but an async handler can
  // still complete and call end/json. This is an observed completion boundary,
  // not a timeout that silently abandons unknown in-process work.
  const originalEnd = res.end;
  res.end = function (this: typeof res, ...args: Parameters<typeof originalEnd>) {
    const result = originalEnd.apply(this, args);
    confirmCompletion();
    return result;
  } as typeof res.end;
  res.once('finish', confirmCompletion);
  res.once('close', () => {
    // A disconnected client does not imply its asynchronous handler has stopped.
    if (!finished) { uncertain = true; uncertainRequests += 1; }
    release();
  });
  next();
};
