import { existsSync } from 'fs';
import { resolve } from 'path';
import type { RequestHandler } from 'express';

// The same project-relative path is used from src/services and dist/services.
const marker = resolve(__dirname, '../../../.aiproject/maintenance.lock');
let stopping = false;
let requests = 0;
let jobs = 0;
let uncertain = false;
let quietSince = Date.now();

export function isMaintenanceActive(): boolean {
  return stopping || existsSync(marker);
}
export function beginMaintenance(): void { stopping = true; quietSince = Date.now(); }
export function maintenanceStatus() {
  const enabled = isMaintenanceActive();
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
    || /^\/api\/agent\/ecommerce\/[a-f0-9-]+$/i.test(path);
}

export const maintenanceGate: RequestHandler = (req, res, next) => {
  if (!req.path.startsWith('/api/')) { next(); return; }
  if (isMaintenanceRead(req.method, req.path)) { next(); return; }
  if (isMaintenanceActive()) {
    res.setHeader('Retry-After', '30');
    res.status(503).json({ error: '平台正在维护，请稍后重试；已提交任务不会自动重新生成', code: 'MAINTENANCE' });
    return;
  }
  requests += 1;
  quietSince = Date.now();
  let finished = false;
  const release = () => {
    if (finished) return;
    finished = true;
    requests -= 1;
    quietSince = Date.now();
  };
  res.once('finish', release);
  res.once('close', () => {
    // A disconnected client does not imply its asynchronous handler has stopped.
    if (!finished) uncertain = true;
    release();
  });
  next();
};
