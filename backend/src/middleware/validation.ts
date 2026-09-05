import { NextFunction, Request, Response } from 'express';
import { validationResult } from 'express-validator';

export function handleValidationErrors(req: Request, res: Response, next: NextFunction): void {
  const result = validationResult(req);
  if (result.isEmpty()) {
    next();
    return;
  }

  const details = result.array({ onlyFirstError: true }).map(error => ({
      field: error.type === 'field' ? error.path : 'request',
      message: error.msg,
  }));
  const first = details[0];

  res.status(400).json({
    error: first ? `Invalid request: ${first.field} ${first.message}` : 'Invalid request',
    details,
  });
}
