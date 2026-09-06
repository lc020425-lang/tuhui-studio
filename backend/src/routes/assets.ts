import { json, Router } from 'express';
import { requireAnyUserPermission, userAuthMiddleware, UserAuthRequest } from '../middleware/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { readAssetMultipart } from '../assets/multipart';
import { AssetService } from '../assets/service';
import { AssetActor } from '../assets/types';
import { assetId, fields, parsePage, parseSearch } from '../assets/validation';

function actor(req: UserAuthRequest): AssetActor {
  if (!req.userId) throw new HttpError(401, 'Please sign in to continue');
  // Exclusively set by userAuthMiddleware; never copy request body/query/headers into an actor.
  return { userId: req.userId, tokenVersion: req.sessionTokenVersion, isAdmin: Boolean(req.adminId) };
}
/** Mount at /api/assets AFTER the main integrator provisions the new database.
 * Canonical administrators use the same route and server-verified role.
 * Never expose UPLOAD_DIR/assets through express.static or a public media fallback.
 */
export function createAssetsRouter(service: AssetService): Router {
  const router = Router();
  router.use(userAuthMiddleware, requireAnyUserPermission('canUseWorkspace', 'canUseGallery'));
  router.use((req, _res, next) => {
    try {
      fields(req.query, req.path === '/' && req.method === 'GET' ? ['page', 'pageSize', 'projectId', 'schemeId', 'search'] : []);
      next();
    } catch (error) { next(error); }
  });
  const smallJson = json({ limit: '16kb', strict: true });
  router.get('/', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.list(actor(req), parsePage(req.query.page, 1, 100000), parsePage(req.query.pageSize, 20, 100),
      req.query.projectId === undefined ? undefined : assetId(req.query.projectId), req.query.schemeId === undefined ? undefined : assetId(req.query.schemeId), parseSearch(req.query.search)));
  }));
  router.post('/', asyncHandler<UserAuthRequest>(async (req, res) => {
    const upload = await readAssetMultipart(req);
    res.status(201).json(await service.create(actor(req), upload.fields, upload.file));
  }));
  router.post('/references', smallJson, asyncHandler<UserAuthRequest>(async (req, res) => {
    res.status(201).json(await service.createReference(actor(req), req.body));
  }));
  router.get('/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.get(actor(req), req.params.id));
  }));
  router.patch('/:id', smallJson, asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.update(actor(req), req.params.id, req.body));
  }));
  router.delete('/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    await service.recycle(actor(req), req.params.id); res.sendStatus(204);
  }));
  router.post('/:id/versions', asyncHandler<UserAuthRequest>(async (req, res) => {
    assetId(req.params.id);
    const upload = await readAssetMultipart(req);
    fields(upload.fields, []);
    res.status(201).json(await service.appendVersion(actor(req), req.params.id, upload.file));
  }));
  for (const kind of ['content', 'preview']) {
    router.get(`/:id/versions/:versionId/${kind}`, asyncHandler<UserAuthRequest>(async (req, res) => {
      const content = await service.content(actor(req), req.params.id, req.params.versionId, kind === 'preview');
      res.set({ 'Cache-Control': 'private, no-store', 'Vary': 'Authorization', 'X-Content-Type-Options': 'nosniff', 'Content-Type': content.mime,
        'Content-Disposition': 'inline', 'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; sandbox" });
      res.send(content.bytes);
    }));
  }
  return router;
}
