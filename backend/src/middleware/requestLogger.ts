import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

export function requestLogger(req: Request, _res: Response, next: NextFunction) {
  const startedAt = Date.now();
  const requestPath = req.path; // Capture the path before nested routers change req.url; never log query/body secrets.
  _res.on('finish', () => {
    logger.debug(`${req.method} ${requestPath} ${_res.statusCode} ${Date.now() - startedAt}ms`);
  });
  next();
}
