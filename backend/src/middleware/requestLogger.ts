import { randomUUID } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

function normalizePathname(url: string): string {
  const queryIdx = url.indexOf('?');
  const pathname = queryIdx >= 0 ? url.slice(0, queryIdx) : url;
  if (!pathname || pathname === '/') return '/';
  return pathname.replace(/\/+$/, '') || '/';
}

export function formatRequestRoute(req: Request): string {
  const baseUrl = (req.baseUrl || '').replace(/\/+$/, '');
  const routePath = typeof req.route?.path === 'string' ? req.route.path : '';
  if (routePath) {
    if (baseUrl) {
      return routePath === '/' ? baseUrl : `${baseUrl}${routePath}`;
    }
    // When a mounted sub-router forwards an error via next(err) to the root errorHandler,
    // Express resets req.baseUrl to "" and restores req.path to the full pathname while
    // leaving req.route.path relative to the sub-router (e.g. "/" or "/:id").
    const fullPath = normalizePathname(req.originalUrl || req.path || '');
    if (routePath === '*') return fullPath;
    if (routePath === '/') return fullPath;
    const fullSegments = fullPath.split('/').filter(Boolean);
    const routeSegments = routePath.split('/').filter(Boolean);
    if (fullSegments.length > routeSegments.length) {
      const prefix = `/${fullSegments.slice(0, fullSegments.length - routeSegments.length).join('/')}`;
      return `${prefix}${routePath}`;
    }
    return routePath;
  }
  if (baseUrl) {
    const cleanPath = normalizePathname(req.path || '');
    return cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  }
  return normalizePathname(req.originalUrl || req.path || '');
}

export function requestLogger(req: Request, _res: Response, next: NextFunction) {
  const startedAt = Date.now();
  const supplied = req.get('x-request-id');
  const requestId = supplied && /^[A-Za-z0-9._-]{1,100}$/.test(supplied) ? supplied : randomUUID();
  _res.locals.requestId = requestId;
  _res.setHeader('X-Request-Id', requestId);
  _res.on('finish', () => {
    logger.info('http_request_finished', {
      requestId,
      traceId: requestId,
      phase: 'http',
      method: req.method,
      route: formatRequestRoute(req),
      status: _res.statusCode,
      errorCode: _res.statusCode >= 400 ? `HTTP_${_res.statusCode}` : null,
      durationMs: Date.now() - startedAt,
    });
  });
  next();
}
