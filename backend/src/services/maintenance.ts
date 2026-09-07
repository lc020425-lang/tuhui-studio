import { existsSync, lstatSync } from 'fs';
import { dirname, resolve } from 'path';
import type { RequestHandler, Response } from 'express';

// The same project-relative path is used from src/services and dist/services.
const marker = resolve(__dirname, '../../../.aiproject/maintenance.lock');
let stopping = false;
let requests = 0;
let jobs = 0;
interface RequestWorkState { pending: number; terminalKnown: boolean; closed: boolean; wireFinished: boolean }
const requestWork = new WeakMap<Response, RequestWorkState>();
const uncertainResponses = new Set<Response>();
function reconcileResponse(res: Response, state: RequestWorkState): void {
  if (state.closed && state.pending === 0 && (state.terminalKnown || state.wireFinished)) {
    if (uncertainResponses.delete(res)) quietSince = Date.now();
  }
}

/** Confirmation comes from observed handler completion, never merely a timer or socket close. */
export function confirmMaintenanceResponseComplete(res: Response): void {
  const state = requestWork.get(res);
  if (state) { state.terminalKnown = true; reconcileResponse(res, state); }
}

/** Auxiliary auth middleware is not proof that downstream business work has completed. */
export async function trackMaintenanceHandler<T>(res: Response, work: () => Promise<T>, terminal = true): Promise<T> {
  const state = requestWork.get(res);
  if (!state) return work(); // Pure allowed status polling must not reset the quiet period.
  state.pending += 1;
  try { return await trackMaintenanceWork(work); }
  finally {
    state.pending -= 1;
    if (terminal || res.writableEnded) state.terminalKnown = true;
    reconcileResponse(res, state);
  }
}
let quietSince = Date.now();

export function isMaintenanceActive(): boolean {
  if (stopping || existsSync(marker)) return true;
  const sharedMarker = process.env.UPDATE_MAINTENANCE_FILE?.trim();
  if (!sharedMarker) return false;
  try { lstatSync(sharedMarker); return true; }
  catch (error) {
    // An unreadable control mount is not evidence that a durable hold was removed.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true;
    try { return !lstatSync(dirname(sharedMarker)).isDirectory(); } catch { return true; }
  }
}
export function beginMaintenance(): void { stopping = true; quietSince = Date.now(); }
export function maintenanceStatus() {
  const enabled = isMaintenanceActive();
  const uncertain = uncertainResponses.size > 0;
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
  return ['/api/health', '/api/runtime-status', '/api/maintenance-status', '/api/user-auth/me'].includes(path)
    || /^\/api\/generate\/status\/[a-f0-9-]+$/i.test(path)
    || /^\/api\/agent\/ecommerce\/[a-f0-9-]+$/i.test(path);
}

export const maintenanceGate: RequestHandler = (req, res, next) => {
  // Express routes are case-insensitive by default; admission must not be bypassed with /API/.
  if (!req.path.toLowerCase().startsWith('/api/')) { next(); return; }
  if (isMaintenanceRead(req.method, req.path)) { next(); return; }
  if (isMaintenanceActive()) {
    res.setHeader('Retry-After', '30');
    res.status(503).json({ error: '平台正在维护，请稍后重试；已提交任务不会自动重新生成', code: 'MAINTENANCE' });
    return;
  }
  requests += 1;
  quietSince = Date.now();
  const state: RequestWorkState = { pending: 0, terminalKnown: false, closed: false, wireFinished: false };
  requestWork.set(res, state);
  let finished = false;
  const release = () => {
    if (finished) return;
    finished = true;
    requests -= 1;
    quietSince = Date.now();
  };
  res.once('finish', () => { state.wireFinished = true; release(); reconcileResponse(res, state); });
  res.once('close', () => {
    // A disconnected client does not imply its asynchronous handler has stopped.
    state.closed = true;
    if (!state.wireFinished && (!state.terminalKnown || state.pending > 0)) uncertainResponses.add(res);
    release();
    reconcileResponse(res, state);
  });
  next();
};
