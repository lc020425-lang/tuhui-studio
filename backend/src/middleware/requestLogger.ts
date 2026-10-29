import { randomUUID } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

export function requestLogger(req: Request, _res: Response, next: NextFunction) {
  const startedAt = Date.now();
  const supplied = req.get('x-request-id');
  const requestId = supplied && /^[A-Za-z0-9._-]{1,100}$/.test(supplied) ? supplied : randomUUID();
  _res.locals.requestId = requestId;
  _res.setHeader('X-Request-Id', requestId);
  _res.on('finish', () => {
    logger.info('http_request_finished', { requestId, traceId: requestId, phase: 'http', method: req.method, route: req.route?.path || req.path, status: _res.statusCode, errorCode: _res.statusCode >= 400 ? `HTTP_${_res.statusCode}` : null, durationMs: Date.now() - startedAt });
  });
  next();
}
