import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth';
import { registerAnalyticsRoutes } from './analytics.http';
import { registerAccountRoutes } from './accounts.http';
import { registerMonitoringRoutes } from './monitoring.http';
import { registerSiteConfigRoutes } from './siteConfig.http';
import { registerOperationsRoutes } from './operations.http';
import { registerPresetRoutes } from './presets.http';
import { registerMediaRoutes } from './media.http';

export const adminRouter = Router();
// One authentication boundary; installers cannot mount before this guard.
adminRouter.use(authMiddleware);
registerAnalyticsRoutes(adminRouter);
registerAccountRoutes(adminRouter);
registerMonitoringRoutes(adminRouter);
registerSiteConfigRoutes(adminRouter);
registerOperationsRoutes(adminRouter);
registerPresetRoutes(adminRouter);
registerMediaRoutes(adminRouter);
