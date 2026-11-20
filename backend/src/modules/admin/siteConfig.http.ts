import type { Router } from 'express';
import { body } from 'express-validator';
import { handleValidationErrors } from '../../middleware/validation';
import { asyncHandler } from '../../utils/asyncHandler';
import { readSiteConfig, saveSiteConfig, validateSiteConfigPatch } from './siteConfig.service';

export function registerSiteConfigRoutes(router: Router): void {
  router.get('/site-config', asyncHandler(async (_req, res) => {
    res.setHeader?.('Cache-Control', 'no-store');
    res.json(await readSiteConfig());
  }));
  router.put('/site-config', body().custom(validateSiteConfigPatch), handleValidationErrors, asyncHandler(async (req, res) => {
    await saveSiteConfig(req.body);
    res.json({ success: true });
  }));
}
