import { json, Router } from 'express';
import { identityActor, UserAuthRequest, userAuthMiddleware } from '../middleware/auth';
import { createSkillsService, SkillsService } from '../skills/service';
import { assertBodySize, fields, MAX_BODY_BYTES, skillId } from '../skills/validation';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { prisma } from '../utils/prisma';

/** Mount at /api/skills BEFORE a general-purpose JSON parser. The router uses
 * real canonical authentication by default; no caller-supplied role middleware.
 * Ownership transfers belong to the main-owned centralized identity handoff. */
export function createSkillsRouter(service: SkillsService = createSkillsService(prisma)): Router {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); res.vary('Authorization'); next(); });
  router.use(userAuthMiddleware);
  router.use((req, _res, next) => {
    try {
      if (['POST', 'PATCH', 'DELETE'].includes(req.method)) {
        if (!req.is('application/json')) throw new HttpError(415, 'Content-Type application/json is required');
        const length = req.headers['content-length'];
        if (length && Number(length) > MAX_BODY_BYTES) throw new HttpError(413, 'Skill requests must not exceed 64 KiB');
        fields(req.query, []);
      }
      next();
    } catch (error) { next(error); }
  });
  router.use(json({ limit: MAX_BODY_BYTES, strict: true, inflate: false }));
  router.use((req, _res, next) => {
    try {
      if (['POST', 'PATCH', 'DELETE'].includes(req.method)) assertBodySize(req.body);
      next();
    } catch (error) { next(error); }
  });

  // Literal paths precede /:id so preference/import names are not treated as IDs.
  router.get('/preferences', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.listPreferences(identityActor(req), req.query));
  }));
  router.post('/preferences', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.status(201).json(await service.createPreference(identityActor(req), req.body));
  }));
  router.get('/preferences/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    fields(req.query, []);
    res.json(await service.getPreference(identityActor(req), req.params.id));
  }));
  router.patch('/preferences/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.updatePreference(identityActor(req), req.params.id, req.body));
  }));
  router.delete('/preferences/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    await service.deletePreference(identityActor(req), req.params.id, req.body);
    res.sendStatus(204);
  }));
  router.post('/imports', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.status(201).json(await service.importSkill(identityActor(req), req.body));
  }));

  router.get('/', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.list(identityActor(req), req.query));
  }));
  router.post('/', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.status(201).json(await service.create(identityActor(req), req.body));
  }));
  router.get('/:id/versions', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.versions(identityActor(req), req.params.id, req.query));
  }));
  router.get('/:id/versions/:versionId', asyncHandler<UserAuthRequest>(async (req, res) => {
    fields(req.query, []);
    res.json(await service.getVersion(identityActor(req), req.params.id, req.params.versionId));
  }));
  router.get('/:id/export', asyncHandler<UserAuthRequest>(async (req, res) => {
    const query = fields(req.query, ['versionId']);
    const versionId = query.versionId === undefined ? undefined : skillId(query.versionId);
    const result = await service.exportSkill(identityActor(req), req.params.id, versionId);
    res.set('Content-Disposition', `attachment; filename="skill-${result.source.skillId}-v${result.source.versionNumber}.json"`);
    res.set('X-Content-Type-Options', 'nosniff');
    res.json(result);
  }));
  router.post('/:id/restore', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.restore(identityActor(req), req.params.id, req.body));
  }));
  router.get('/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    fields(req.query, []);
    res.json(await service.get(identityActor(req), req.params.id));
  }));
  router.patch('/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.update(identityActor(req), req.params.id, req.body));
  }));
  router.delete('/:id', asyncHandler<UserAuthRequest>(async (req, res) => {
    res.json(await service.archive(identityActor(req), req.params.id, req.body));
  }));
  return router;
}
