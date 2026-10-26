import { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';

export function requestLogger(req: Request, _res: Response, next: NextFunction) {
  const startedAt = Date.now();
  _res.on('finish', () => {
    logger.debug(`${req.method} ${req.path} ${_res.statusCode} ${Date.now() - startedAt}ms`);
  });
  next();
}
