import { Router } from 'express';
import { query } from 'express-validator';
import { userAuthMiddleware, type UserAuthRequest } from '../../middleware/auth';
import { handleValidationErrors } from '../../middleware/validation';
import { asyncHandler } from '../../utils/asyncHandler';
import { TASK_KINDS, TASK_STATUSES, type TaskKind, type TaskStatus } from './task.dto';
import { decodeTaskCursor, getTask, listTasks } from './task.service';

export const taskRouter = Router();
taskRouter.use(userAuthMiddleware);
taskRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
function scope(req: UserAuthRequest) {
  return { workspace: req.userPermissions?.canUseWorkspace === true, suite: req.userPermissions?.canUseProductSuite === true };
}
taskRouter.get('/',
  query('kind').optional().isIn(TASK_KINDS),
  query('status').optional().isIn(TASK_STATUSES),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  query('cursor').optional().isString().isLength({ max: 1024 }),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await listTasks(req.userId!, {
      ...scope(req), limit: typeof req.query.limit === 'number' ? req.query.limit : 30,
      kind: req.query.kind as TaskKind | undefined, status: req.query.status as TaskStatus | undefined,
      cursor: decodeTaskCursor(typeof req.query.cursor === 'string' ? req.query.cursor : undefined),
    }));
  }),
);
taskRouter.get('/:kind/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
  res.json(await getTask(req.userId!, req.params.kind, req.params.id, { ...scope(req), limit: 1 }));
}));
