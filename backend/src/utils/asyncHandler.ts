import { trackMaintenanceHandler } from '../services/maintenance';
import { NextFunction, Request, RequestHandler, Response } from 'express';

type AsyncRequestHandler<TRequest extends Request> = (
  req: TRequest,
  res: Response,
  next: NextFunction,
) => Promise<unknown>;

export function asyncHandler<TRequest extends Request = Request>(
  handler: AsyncRequestHandler<TRequest>,
): RequestHandler {
  return (req, res, next) => {
    void trackMaintenanceHandler(res, () => handler(req as TRequest, res, next)).catch(next);
  };
}
