import express, { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { authMiddleware, identityActor, type AuthRequest } from '../middleware/auth';
import { requireCurrentAccount } from '../identity/transaction';
import { HttpError } from '../utils/httpError';
import { prisma } from '../utils/prisma';
import { callUpdater } from '../updates/client';
import { UpdateError } from '../updates/errors';
import { internalUpdateStatus } from '../updates/internalStatus';
import { isUpdateMachineToken } from '../updates/token';
import { isRecord, isStableVersion, type UpdateCommand } from '../updates/types';

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store'); res.vary('Authorization'); next();
};
const safeErrors: ErrorRequestHandler = (error, _req, res, _next) => {
  const safe = error instanceof UpdateError ? error : new UpdateError(
    error instanceof HttpError && error.statusCode === 401 ? 'UPDATE_SESSION_INVALID'
      : error instanceof HttpError && error.statusCode === 403 ? 'UPDATE_ADMIN_REQUIRED' : 'UPDATE_AUTH_UNAVAILABLE');
  res.status(safe.statusCode).json({ error: safe.message, code: safe.code });
};
function exactRequest(path: string, method: string): RequestHandler {
  return (req, _res, next) => {
    if (req.path !== path || req.method !== method) { next(new UpdateError('UPDATE_ROUTE_NOT_FOUND')); return; }
    if (Object.keys(req.query).length) { next(new UpdateError('INVALID_UPDATE_REQUEST')); return; }
    next();
  };
}
const bodyParser = express.json({
  limit: '4kb', strict: true, inflate: false,
  verify: (_req, res, bytes) => { (res as express.Response).locals.updateBodyBytes = bytes.length; },
});
const parseBody: RequestHandler = (req, res, next) => {
  if (!req.is('application/json')) { next(new UpdateError('INVALID_UPDATE_REQUEST')); return; }
  bodyParser(req, res, error => {
    if (error) { next(new UpdateError(error.status === 413 ? 'UPDATE_BODY_TOO_LARGE' : 'INVALID_UPDATE_REQUEST')); return; }
    if (!res.locals.updateBodyBytes) { next(new UpdateError('INVALID_UPDATE_REQUEST')); return; }
    next();
  });
};

/** Mounted before maintenance and all large/general body parsers. No other admin route bypasses the gate. */
export function createUpdatesRouter() {
  const router = Router({ caseSensitive: true, strict: true });
  router.use(noStore);
  router.use(authMiddleware);
  function handle(command: UpdateCommand): RequestHandler {
    return (req, res, next) => {
      let body: { version: string } | Record<string, never> | undefined;
      if (command !== 'status') {
        if (!isRecord(req.body) || (command === 'check' ? Object.keys(req.body).length !== 0
          : Object.keys(req.body).length !== 1 || !Object.prototype.hasOwnProperty.call(req.body, 'version') || !isStableVersion(req.body.version))) {
          next(new UpdateError('INVALID_UPDATE_REQUEST')); return;
        }
        body = command === 'check' ? {} : { version: req.body.version as string };
      }
      void (async () => {
        // Authentication precedes the bounded parser; recheck after it to close slow-body
        // revocation windows. This is read-only and must not acquire a business write lock.
        if (command !== 'status') await requireCurrentAccount(prisma, identityActor(req as AuthRequest), true);
        const result = await callUpdater(command, body);
        res.status(result.statusCode).json(result.status);
      })().catch(next);
    };
  }
  router.get('/', exactRequest('/', 'GET'), handle('status'));
  for (const command of ['check', 'upgrade', 'rollback'] as const) router.post('/' + command, exactRequest('/' + command, 'POST'), parseBody, handle(command));
  router.use((_req, _res, next) => next(new UpdateError('UPDATE_ROUTE_NOT_FOUND')));
  router.use(safeErrors);
  return router;
}

export function createInternalUpdatesRouter() {
  const router = Router({ caseSensitive: true, strict: true });
  router.use(noStore);
  router.use((req, _res, next) => next(isUpdateMachineToken(req.headers.authorization) ? undefined : new UpdateError('UPDATE_MACHINE_UNAUTHORIZED')));
  router.get('/status', exactRequest('/status', 'GET'), (_req, res, next) => {
    void internalUpdateStatus(prisma).then(status => res.json(status)).catch(() => next(new UpdateError('UPDATE_STATUS_UNAVAILABLE')));
  });
  router.use((_req, _res, next) => next(new UpdateError('UPDATE_ROUTE_NOT_FOUND')));
  router.use(safeErrors);
  return router;
}
