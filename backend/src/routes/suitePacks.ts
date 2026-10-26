import { Router } from 'express';
import { body, param } from 'express-validator';
import { asyncHandler } from '../utils/asyncHandler';
import { handleValidationErrors } from '../middleware/validation';
import { requireUserPermission, userAuthMiddleware } from '../middleware/auth';
import { expandSuitePack, getSuitePack, listSuitePacks } from '../services/suitePack';

export const suitePackRouter = Router();
suitePackRouter.use(userAuthMiddleware);

suitePackRouter.get(
  '/',
  requireUserPermission('canUseWorkspace'),
  (_req, res) => {
    res.json({ items: listSuitePacks() });
  },
);

suitePackRouter.post(
  '/expand',
  requireUserPermission('canUseWorkspace'),
  body('packId').optional().isString().trim().matches(/^[a-z0-9][a-z0-9-]{2,63}$/).withMessage('packId is invalid'),
  body('packVersion').optional().isInt({ min: 1, max: 1000 }).toInt(),
  body('stage').isIn(['samples', 'results']).withMessage('stage must be samples or results'),
  body('requirement').optional().isString().isLength({ max: 10_000 }).withMessage('requirement is too long'),
  body('directionPrompt').isString().trim().isLength({ min: 1, max: 4000 }).withMessage('directionPrompt must contain 1 to 4000 characters'),
  body('counts').optional().isObject().withMessage('counts must be an object'),
  body('skillId').optional().isString().matches(/^[a-z0-9][a-z0-9_-]{2,63}$/).withMessage('skillId is not supported'),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    res.json(expandSuitePack({
      packId: req.body.packId,
      packVersion: req.body.packVersion,
      stage: req.body.stage,
      requirement: typeof req.body.requirement === 'string' ? req.body.requirement : '',
      directionPrompt: req.body.directionPrompt,
      counts: req.body.counts,
      skillId: req.body.skillId,
    }));
  }),
);

suitePackRouter.get(
  '/:id',
  requireUserPermission('canUseWorkspace'),
  param('id').matches(/^[a-z0-9][a-z0-9-]{2,63}$/).withMessage('packId is invalid'),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    res.json(getSuitePack(req.params.id));
  }),
);

suitePackRouter.get(
  '/:id/v/:version',
  requireUserPermission('canUseWorkspace'),
  param('id').matches(/^[a-z0-9][a-z0-9-]{2,63}$/).withMessage('packId is invalid'),
  param('version').isInt({ min: 1, max: 1000 }).toInt(),
  handleValidationErrors,
  asyncHandler(async (req, res) => {
    res.json(getSuitePack(req.params.id, Number(req.params.version)));
  }),
);
