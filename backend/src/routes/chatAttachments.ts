import express, { Router } from 'express';
import { userAuthMiddleware, requireUserPermission, type UserAuthRequest } from '../middleware/auth';
import { agentChatRateLimit } from '../middleware/rateLimits';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { attachmentPath, ownedChatAttachments, parseAttachmentIds, saveChatAttachment } from '../services/chatAttachments';
import { ATTACHMENT_MAX_BYTES } from '../services/chatAttachmentParser';
import { detachMaintenanceTransport } from '../services/maintenance';

export const chatAttachmentsRouter = Router();
chatAttachmentsRouter.use(userAuthMiddleware, requireUserPermission('canUseWorkspace'));
const uploads = new Set<string>();
chatAttachmentsRouter.post('/', agentChatRateLimit, (req: UserAuthRequest, res, next) => {
  if (uploads.has(req.userId!) || uploads.size >= 8) return next(new HttpError(429, '正在处理附件，请稍后再试'));
  uploads.add(req.userId!);
  const release = () => uploads.delete(req.userId!);
  res.locals.releaseAttachmentUpload = release;
  const releaseBodySlot = () => { if (!res.locals.processingAttachment) release(); };
  res.once('finish', releaseBodySlot);
  res.once('close', releaseBodySlot);
  next();
}, express.raw({ type: 'application/octet-stream', limit: ATTACHMENT_MAX_BYTES, inflate: false }), asyncHandler<UserAuthRequest>(async (req, res) => {
  res.locals.processingAttachment = true;
  try {
    let name: string;
    try { name = decodeURIComponent(req.get('X-File-Name') || ''); } catch { throw new HttpError(400, '文件名无效'); }
    const attachment = await saveChatAttachment(req.userId!, req.body, name);
    if (!res.destroyed) res.status(201).set('Cache-Control', 'no-store').json(attachment);
  } finally {
    res.locals.releaseAttachmentUpload();
    if (res.destroyed) detachMaintenanceTransport(res);
  }
}));
chatAttachmentsRouter.get('/:id/:variant', asyncHandler<UserAuthRequest>(async (req, res) => {
  const ids = parseAttachmentIds([req.params.id]);
  const [record] = await ownedChatAttachments(req.userId!, ids);
  const preview = req.params.variant === 'preview';
  if ((!preview && req.params.variant !== 'content') || (preview && record.kind !== 'image')) throw new HttpError(404, '附件不存在');
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Content-Type': preview ? 'image/jpeg' : record.mimeType });
  if (!preview) res.attachment(record.name);
  res.sendFile(attachmentPath(record, preview), error => {
    if (error && !res.headersSent) res.status(404).json({ error: '附件文件已不可用，请重新上传' });
    else if (error) detachMaintenanceTransport(res);
  });
}));
