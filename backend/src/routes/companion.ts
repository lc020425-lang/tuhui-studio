import { Router } from 'express';
import { userAuthMiddleware, requireUserPermission, type UserAuthRequest } from '../middleware/auth';
import { agentChatRateLimit } from '../middleware/rateLimits';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { logger } from '../utils/logger';
import { answerCompanion, getCompanionConfig, parseCompanionInput } from '../services/companionChat';
import { getCompanionCareBrief } from '../services/companionCare';
import { detachMaintenanceTransport, trackMaintenanceWork } from '../services/maintenance';

export const companionRouter = Router();
companionRouter.use(userAuthMiddleware, requireUserPermission('canUseWorkspace'));
companionRouter.get('/config', asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await getCompanionConfig());
}));
companionRouter.get('/care', asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(await getCompanionCareBrief());
}));
const activeUsers = new Set<string>();
companionRouter.post('/chat', agentChatRateLimit, asyncHandler<UserAuthRequest>(async (req, res) => {
  const input = parseCompanionInput(req.body);
  const userId = req.userId!;
  if (activeUsers.has(userId)) throw new HttpError(429, '大肥鱼正在回复，请先停止当前回复');
  activeUsers.add(userId);
  const controller = new AbortController();
  let closed = false;
  const disconnected = () => { closed = true; controller.abort(); };
  req.once('aborted', disconnected);
  res.once('close', disconnected);
  const timer = setTimeout(() => controller.abort('timeout'), 55000);
  timer.unref();
  const emit = (event: string, data: unknown) => {
    if (!closed && !res.writableEnded) res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  };
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  detachMaintenanceTransport(res);
  const heartbeat = setInterval(() => { if (!closed && !res.writableEnded) res.write(': keep-alive\n\n'); }, 15000);
  heartbeat.unref();
  try {
    await trackMaintenanceWork(async () => {
      let modeSent = false;
      await answerCompanion(input, controller.signal, content => {
        if (!modeSent) { emit('mode', { mode: 'ai' }); modeSent = true; }
        emit('delta', { content });
      }, userId);
      emit('done', {});
    });
  } catch (error) {
    if (!closed) {
      const status = error instanceof HttpError ? error.statusCode : 500;
      logger.warn('companion_chat_failed', { userId, status });
      emit('error', { error: controller.signal.reason === 'timeout' ? '回复超时，请稍后重试' : error instanceof HttpError && [400, 404, 503].includes(status) ? error.message : '聊天服务暂不可用，请稍后重试' });
    }
  } finally {
    clearTimeout(timer);
    clearInterval(heartbeat);
    req.off('aborted', disconnected);
    res.off('close', disconnected);
    activeUsers.delete(userId);
    if (!closed && !res.writableEnded) res.end();
  }
}));
