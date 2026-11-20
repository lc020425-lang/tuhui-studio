import { Request, Response, NextFunction } from 'express';
import { environment } from '../config/environment';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';
import { detachMaintenanceTransport } from '../services/maintenance';

interface ErrorWithStatus extends Error {
  status?: number;
  statusCode?: number;
  expose?: boolean;
}

export function errorHandler(
  error: ErrorWithStatus,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    detachMaintenanceTransport(res);
    next(error);
    return;
  }

  const candidateStatus = error instanceof HttpError
    ? error.statusCode
    : error.statusCode || error.status || 500;
  const status = candidateStatus >= 400 && candidateStatus <= 599 ? candidateStatus : 500;
  const mayExpose = error instanceof HttpError
    ? error.expose
    : error.expose === true || status < 500 || !environment.isProduction;
  const message = mayExpose ? error.message : 'Internal server error';

  logger.error(error);
  res.status(status).json({ error: message || 'Internal server error' });
}
