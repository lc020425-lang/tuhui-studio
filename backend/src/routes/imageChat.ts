import { Router } from 'express';

/** Retired feature. Historical tables/media and already accepted jobs remain readable internally. */
export const imageChatRouter = Router();
imageChatRouter.use((_req, res) => { res.status(404).json({ error: '连续改图功能已移除' }); });
