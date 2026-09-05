import { Router } from 'express';
import { body, param } from 'express-validator';
import { authMiddleware, userAuthMiddleware } from '../middleware/auth';
import { handleValidationErrors } from '../middleware/validation';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';

export interface PlatformRecord {
  id: string;
  name: string;
  description: string;
  rules: string;
  rulesVersion: number;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}
export interface PlatformData {
  name: string;
  description: string;
  rules: string;
  sortOrder: number;
  isActive: boolean;
}

// The persistence adapter must implement update with an atomic version predicate.
// Keeping it injected makes route tests independent of the production database.
export interface PlatformRepository {
  list(activeOnly: boolean): Promise<PlatformRecord[]>;
  create(data: PlatformData): Promise<PlatformRecord>;
  update(id: string, expectedVersion: number, data: PlatformData): Promise<PlatformRecord | null>;
}

function validation() {
  return [
    body('name').isString().bail().trim().isLength({ min: 1, max: 80 }),
    body('description').optional().isString().bail().trim().isLength({ max: 2000 }),
    body('rules').optional().isObject({ strict: true }).bail().custom(value => {
      if (JSON.stringify(value).length > 20000) throw new Error('Platform rules are too large');
      return true;
    }),
    body('sortOrder').optional().custom(value => Number.isSafeInteger(value) && value >= 0 && value <= 10000),
    body('isActive').optional().custom(value => typeof value === 'boolean'),
  ];
}

function platformData(value: Record<string, unknown>): PlatformData {
  return {
    name: value.name as string,
    description: (value.description as string | undefined) || '',
    rules: JSON.stringify(value.rules || {}),
    sortOrder: (value.sortOrder as number | undefined) ?? 0,
    isActive: (value.isActive as boolean | undefined) ?? true,
  };
}

function publicRecord(record: PlatformRecord) {
  return { ...record, rules: JSON.parse(record.rules) };
}

async function handleConflict<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      throw new HttpError(409, 'A platform with this name already exists');
    }
    throw error;
  }
}

export function createCommercePlatformsRouter(repository: PlatformRepository): Router {
  const router = Router();
  // Use existing independently verified admin/user sessions until identity
  // migration is complete. Request body roles never grant administrator access.
  router.get('/', userAuthMiddleware, asyncHandler(async (_req, res) => {
    res.json({ items: (await repository.list(true)).map(publicRecord) });
  }));
  router.get('/admin', authMiddleware, asyncHandler(async (_req, res) => {
    res.json({ items: (await repository.list(false)).map(publicRecord) });
  }));
  router.post('/admin', authMiddleware, ...validation(), handleValidationErrors, asyncHandler(async (req, res) => {
    const item = await handleConflict(() => repository.create(platformData(req.body)));
    res.status(201).json(publicRecord(item));
  }));
  // PUT replaces editable fields. The UI must submit the complete edited form.
  // No DELETE endpoint: platforms remain attached to historical schemes.
  router.put('/admin/:id', authMiddleware,
    param('id').isUUID(),
    body('rulesVersion').custom(value => Number.isSafeInteger(value) && value > 0),
    ...validation(), handleValidationErrors, asyncHandler(async (req, res) => {
      const item = await handleConflict(() => repository.update(req.params.id, req.body.rulesVersion, platformData(req.body)));
      if (!item) throw new HttpError(409, 'Platform is missing or has changed; reload before saving');
      res.json(publicRecord(item));
    }));
  return router;
}
