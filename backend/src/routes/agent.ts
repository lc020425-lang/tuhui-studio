import { openAgentSessionEvents } from '../services/agent/session-events';
import { detachMaintenanceTransport, trackMaintenanceWork } from '../services/maintenance';
import { acceptAgentTurn } from '../services/agent/turn-repository';
import { Router, type Response } from 'express';
import { body, param, query } from 'express-validator';
import { asyncHandler } from '../utils/asyncHandler';
import { logger } from '../utils/logger';
import { requireUserPermission, userAuthMiddleware, type UserAuthRequest } from '../middleware/auth';
import { handleValidationErrors } from '../middleware/validation';
import { agentChatRateLimit } from '../middleware/rateLimits';
import {
  AGENT_MAX_TITLE_LENGTH,
  AGENT_MAX_TEXT_LENGTH,
  cancelAgentMessage,
  createAgentSession,
  createAgentBranch,
  deleteAgentSession,
  getAgentSession,
  agentSessionVersions,
  listAgentModels,
  listAgentSessions,
  prepareAgentTurn,
  runAgentTurn,
  updateAgentSession,
} from '../services/agentChat';

/**
 * 作图 Agent：会话 CRUD + SSE 流式对话。
 *
 * 传的是纯文本，body 上限用全局 64kb 即可，不像 image-chat 需要大 body。
 * 契约见 docs/AGENT_MODULE_DESIGN.md；本文件的字段名与前端 `src/api/agent.ts` 严格一致。
 */
export const agentRouter = Router();

const signedIn = [userAuthMiddleware, requireUserPermission('canUseWorkspace')];

const sessionId = param('id').isUUID().withMessage('id 必须是 UUID');
const messageId = param('messageId').isUUID().withMessage('messageId 必须是 UUID');
const titleRule = body('title').optional().isString().trim().isLength({ max: AGENT_MAX_TITLE_LENGTH })
  .withMessage(`标题最多 ${AGENT_MAX_TITLE_LENGTH} 个字符`);
const modelRule = body('model').optional({ values: 'falsy' }).isString().trim().isLength({ min: 1, max: 300 })
  .withMessage('model 不合法');
const imageProviderRule = body('imageProvider').optional().isString().trim().isLength({ min: 1, max: 128 }).withMessage('imageProvider 不合法');
const imageModelRule = body('imageModel').optional().isString().trim().isLength({ min: 1, max: 300 }).withMessage('imageModel 不合法');
const webSearchRule = body('webSearch').optional().isIn(['off', 'auto', 'required']).withMessage('webSearch 不合法');
const providerRule = body('provider').optional({ values: 'falsy' }).isString().trim().isLength({ min: 1, max: 128 })
  .withMessage('provider 不合法');

agentRouter.get(
  '/models',
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (_req, res: Response) => {
    const catalog = await listAgentModels();
    res.set('Cache-Control', 'no-store').json(catalog);
  }),
);

agentRouter.get(
  '/sessions',
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const limit = Number.parseInt(String(req.query.limit ?? ''), 10);
    const items = await listAgentSessions(req.userId!, Number.isFinite(limit) ? limit : 50);
    res.set('Cache-Control', 'no-store').json({ items });
  }),
);

agentRouter.post(
  '/sessions',
  providerRule, modelRule, titleRule,
  handleValidationErrors,
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const session = await createAgentSession(req.userId!, {
      provider: req.body.provider,
      model: req.body.model,
      title: req.body.title,
    });
    res.status(201).json(session);
  }),
);

agentRouter.get(
  '/sessions/:id',
  sessionId, query('before').optional().isInt({min:0,max:2147483647}),
  handleValidationErrors,
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    res.set('Cache-Control', 'no-store').json(await getAgentSession(req.userId!, req.params.id, req.query.before === undefined ? undefined : Number(req.query.before)));
  }),
);

agentRouter.get('/sessions/:id/versions', sessionId, handleValidationErrors, ...signedIn, asyncHandler<UserAuthRequest>(async(req,res)=>{
  res.set('Cache-Control','no-store').json(await agentSessionVersions(req.userId!,req.params.id));
}));

agentRouter.get('/sessions/:id/events', sessionId, handleValidationErrors, ...signedIn, asyncHandler<UserAuthRequest>(async (req, res) => { try { await trackMaintenanceWork(() => openAgentSessionEvents(req.userId!, req.params.id, res)); } finally { detachMaintenanceTransport(res); } }));

agentRouter.post(
  '/sessions/:id/branches',
  ...signedIn,
  agentChatRateLimit,
  sessionId,
  body('sourceMessageId').isString().bail().isUUID().withMessage('sourceMessageId 必须是 UUID'),
  body('mode').isString().bail().isIn(['continue', 'retry', 'edit']).withMessage('mode 必须是 continue、retry 或 edit'),
  body('requestId').isString().bail().isUUID().withMessage('requestId 必须是 UUID'),
  body('expectedRevision').optional().custom(value => Number.isSafeInteger(value) && value >= 0).withMessage('expectedRevision 必须是非负整数'),
  handleValidationErrors,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const detail = await createAgentBranch(req.userId!, req.params.id, {
      sourceMessageId: req.body.sourceMessageId,
      mode: req.body.mode,
      requestId: req.body.requestId,
      expectedRevision: req.body.expectedRevision,
    });
    res.set('Cache-Control', 'no-store').status(201).json(detail);
  }),
);

agentRouter.patch(
  '/sessions/:id',
  sessionId, providerRule, modelRule, titleRule,
  handleValidationErrors,
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    res.json(await updateAgentSession(req.userId!, req.params.id, {
      title: req.body.title,
      provider: req.body.provider,
      model: req.body.model,
    }));
  }),
);

agentRouter.delete(
  '/sessions/:id',
  sessionId,
  handleValidationErrors,
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    await deleteAgentSession(req.userId!, req.params.id);
    res.json({ success: true });
  }),
);

/**
 * SSE 发送消息。
 *
 * 状态先写库再推送；客户端断开不会中止本轮（库里照常走完），
 * 只有显式 cancel 才中断上游请求。
 */
agentRouter.post(
  '/sessions/:id/messages',
  agentChatRateLimit,
  sessionId,
  body('content').isString().withMessage('content 必须是字符串').trim()
    .isLength({ min: 0, max: AGENT_MAX_TEXT_LENGTH })
    .withMessage(`content 需要 1-${AGENT_MAX_TEXT_LENGTH} 个字符`),
  providerRule, modelRule, imageProviderRule, imageModelRule, webSearchRule,
  handleValidationErrors,
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    const plan = await prepareAgentTurn(
      req.userId!,
      req.params.id,
      { content: req.body.content, attachmentIds: req.body.attachmentIds, provider: req.body.provider, model: req.body.model, imageProvider: req.body.imageProvider, imageModel: req.body.imageModel, requestId: req.body.requestId, webSearch: req.body.webSearch }, 
      req.ip || '',
    );

    plan.accepted = await acceptAgentTurn(plan);
    const controller = new AbortController();
    /*
     * 客户端断开 **不** 中止本轮（方案 B）。
     *
     * 生图任务提交时已经扣了额度，用户刷新页面/切标签页就把它丢掉是纯浪费。
     * 断开后 `sse.emit` 因 `sse.closed` 变空操作，但 `runAgentTurn` 继续
     * 提交、轮询、保活、写库到终态；用户回到页面时 `GET /sessions/:id`
     * 以 `GeneratedImage` 为唯一真相读回完整结果。
     *
     * 唯一的中止来源是显式取消：`/sessions/:id/messages/:messageId/cancel`
     * 会 abort `activeRuns` 里登记的同一个 controller。
     */
    void trackMaintenanceWork(() => runAgentTurn(plan, res, controller)).catch(() => {
      logger.error('[agent] SSE 轮次异常结束；详情以轮次状态为准');
      if (!res.writableEnded) {
        try { res.end(); } catch { /* socket already gone */ }
      }
    });
  }),
);

agentRouter.post(
  '/sessions/:id/messages/:messageId/cancel',
  sessionId, messageId,
  handleValidationErrors,
  ...signedIn,
  asyncHandler<UserAuthRequest>(async (req, res: Response) => {
    res.json(await cancelAgentMessage(req.userId!, req.params.id, req.params.messageId));
  }),
);
