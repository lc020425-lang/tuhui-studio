import { Router } from 'express';
import { authMiddleware } from '../../middleware/auth';
import { registerPublicConfigRoutes } from './public.http';
import { registerSub2ApiRoutes } from './sub2api.http';
import { registerLanguageConfigRoutes } from './language.http';
import { registerProviderConfigRoutes } from './providers.http';

export const configRouter = Router();
// Preserve the retired endpoint before both auth and the generic provider matcher.
configRouter.use('/admin/routing', (_req, res) => { res.status(404).json({ error: '模型路由已移除，请直接配置供应商模型' }); });
registerPublicConfigRoutes(configRouter);
configRouter.use(authMiddleware);
// Literal admin routes must precede /admin/:provider.
registerSub2ApiRoutes(configRouter);
registerLanguageConfigRoutes(configRouter);
registerProviderConfigRoutes(configRouter);
