import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authMiddleware, AuthRequest } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { getBuildInfo, STABLE_VERSION } from '../services/buildInfo';
import { compareVersions, freshRelease, getReleaseCatalogue, readReleaseCatalogue, updateRepository } from '../services/releaseCatalogue';
import { callUpdater, getUpdaterStatus } from '../services/updaterClient';
import { logger } from '../utils/logger';
import { isPersonalEdition } from '../config/applicationEdition';
import { repoUpdateService } from '../modules/updates/repoUpdate.service';

export const updatesRouter = Router();
updatesRouter.use(authMiddleware);
updatesRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
const checkLimit = rateLimit({ windowMs: 60_000, limit: 4, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: '版本检查过于频繁，请稍后重试' } });
const operationLimit = rateLimit({ windowMs: 60_000, limit: 3, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: '版本操作过于频繁，请先查看当前操作状态' } });
async function editionAwareUpdaterStatus() {
  const updater = await getUpdaterStatus();
  // An older host may accept a rollback to code that ignores APP_EDITION. Keep
  // its journal readable, but never advertise or submit operations in personal
  // mode until the independent host itself enforces the target capability.
  if (isPersonalEdition() && !updater.capabilities?.includes('personal-edition-v1')
    && (updater.protocol === 1 || updater.available || updater.rollback.available)) {
    const reason = 'UPDATER_EDITION_GUARD_REQUIRED';
    return { ...updater, available: false, reason, rollback: { ...updater.rollback, available: false, reason } };
  }
  return updater;
}
async function status(force = false) {
  const current = getBuildInfo(); const name = updateRepository();
  const [catalog, updater] = await Promise.all([force ? getReleaseCatalogue(current, true) : readReleaseCatalogue(current), editionAwareUpdaterStatus()]);
  const matchingImage = updater.current?.version === current.version && updater.current.revision === current.revision
    ? updater.current.image : undefined;
  return { current: { ...current, ...(matchingImage ? { image: matchingImage } : {}) },
    repository: { name, url: `https://github.com/${name}` }, catalog, updater };
}
updatesRouter.get('/', asyncHandler(async (_req, res) => { res.json(await status()); }));
updatesRouter.post('/check', checkLimit, asyncHandler(async (req, res) => {
  if (req.body && Object.keys(req.body).length) throw new HttpError(400, '检查更新不接受额外参数');
  res.json(await status(true));
}));
for (const kind of ['upgrade', 'rollback'] as const) {
  updatesRouter.post(`/${kind}`, operationLimit, asyncHandler(async (req, res) => {
    const { version, expectedCurrentVersion, ...extra } = req.body || {};
    if (Object.keys(extra).length || typeof version !== 'string' || !STABLE_VERSION.test(version)
      || typeof expectedCurrentVersion !== 'string' || !STABLE_VERSION.test(expectedCurrentVersion)) {
      throw new HttpError(400, '请提交明确的目标版本与当前版本，不接受其他参数');
    }
    const current = getBuildInfo(); const updater = await editionAwareUpdaterStatus();
    if (current.version !== expectedCurrentVersion) throw new HttpError(409, '当前版本已改变，请刷新后重新确认');
    if (updater.operation?.active) throw new HttpError(409, '已有更新或回退正在运行，请等待完成');
    if (!updater.available) throw new HttpError(503, updater.reason || '更新服务未准备好');
    if (kind === 'upgrade') {
      if (updater.recoveryRequired) throw new HttpError(409, '需要先恢复上一次中断的操作');
      if (compareVersions(version, current.version) <= 0) throw new HttpError(409, '更新目标必须高于当前版本');
      await freshRelease(version, current);
    } else if (!updater.rollback.available || updater.rollback.version !== version) {
      throw new HttpError(409, updater.rollback.reason || '只能回退到本机已验证的上一版本');
    }
    // The GitHub check may take seconds; revoked/expired administrator sessions
    // must be checked again at the privileged acceptance boundary.
    delete (req as AuthRequest).adminId;
    let authorized = false;
    await authMiddleware(req, res, error => { if (error) throw error; authorized = true; });
    if (!authorized || res.headersSent) return;
    // Do not accept work after a proxy/browser abandoned the validation request.
    if (res.destroyed) return;
    // Daemon owns durable acceptance; browser disconnect/restart cannot cancel an accepted operation.
    // Old daemons reject the extra field, closing the status/POST race if an
    // operator replaces the host service after its capability was inspected.
    const result = await callUpdater('/operations', { kind, version, expectedCurrentVersion,
      ...(isPersonalEdition() ? { requiredCapability: 'personal-edition-v1' } : {}) });
    logger.info('Administrator requested version operation', { kind, version, adminId: (req as AuthRequest).adminId });
    res.status(202).json(result);
  }));
}

// ── chatgpt2api-style Repository Online Update Endpoints ───────────────────
updatesRouter.get('/repo-status', asyncHandler(async (req, res) => {
  const force = req.query.force === 'true' || req.query.force === '1';
  res.json(await repoUpdateService.getStatus(force));
}));

updatesRouter.get('/repo-task', asyncHandler(async (_req, res) => {
  res.json(repoUpdateService.getTask());
}));

updatesRouter.post('/repo-start', operationLimit, asyncHandler(async (req, res) => {
  const targetTag = typeof req.body?.targetTag === 'string' ? req.body.targetTag.trim() : undefined;
  const task = await repoUpdateService.startUpdate({ targetTag });
  logger.info('Administrator started chatgpt2api-style repo update pipeline', {
    taskId: task.task_id,
    targetTag: task.latest_tag,
    adminId: (req as AuthRequest).adminId,
  });
  res.status(202).json(task);
}));

updatesRouter.put('/repo-config', asyncHandler(async (req, res) => {
  try {
    const config = repoUpdateService.saveConfig(req.body || {});
    const statusView = await repoUpdateService.getStatus(true);
    res.json({ config, status: statusView });
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : '仓库配置无效');
  }
}));
