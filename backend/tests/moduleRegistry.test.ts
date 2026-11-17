import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createBackendModuleRegistry, type BackendModule } from '../src/core/modules/registry';

const options = { reservedPaths: ['/api/health', '/api/admin/updates'] };
const createRouter = vi.fn(() => express.Router());
const base: BackendModule = { id: 'sample', mounts: [{ path: '/api/sample', security: 'router-owned', createRouter }] };
const errors: ErrorRequestHandler = (error, _req, res, _next) => { res.status(error.status || 500).json({ error: error.message }); };
const guard: RequestHandler = (req, res, next) => {
  if (req.headers.authorization !== 'Bearer fixture') { res.sendStatus(401); return; }
  next();
};

describe('backend module registry', () => {
  it('validates everything before creating routers and snapshots declarations', () => {
    createRouter.mockClear();
    const declarations = [base];
    const registry = createBackendModuleRegistry(declarations, options);
    declarations[0] = { ...base, id: 'changed' };
    expect(registry.modules[0].id).toBe('sample');
    expect(Object.isFrozen(registry.modules[0].mounts[0])).toBe(true);
    expect(createRouter).not.toHaveBeenCalled();
    registry.mountRoutes(express());
    expect(createRouter).toHaveBeenCalledOnce();
    createRouter.mockClear();
    expect(() => createBackendModuleRegistry([base, base], options)).toThrow('duplicate id');
    expect(createRouter).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...base, id: 'Bad' }, 'invalid or duplicate id'],
    [{ ...base, mounts: [] }, 'at least one mount'],
    [{ ...base, mounts: [{ ...base.mounts[0], path: '/api/health' }] }, 'reserved mount path'],
    [{ ...base, mounts: [{ ...base.mounts[0], path: '/api/admin/updates/check' }] }, 'reserved mount path'],
    [{ ...base, mounts: [{ ...base.mounts[0], path: '/api/sample/*' }] }, 'invalid or reserved mount path'],
    [{ ...base, mounts: [{ ...base.mounts[0], security: 'public' }] }, 'security policy'],
    [{ ...base, bodyPolicies: [{ path: '/api/another', session: 'user', jsonLimit: '4mb' }] }, 'belong to a module mount'],
    [{ ...base, bodyPolicies: [{ path: '/api/sample', session: 'public', jsonLimit: '4mb' }] }, 'body authentication'],
    [{ ...base, bodyPolicies: [{ path: '/api/sample', session: 'user', jsonLimit: '99mb' }] }, 'size limit'],
  ])('rejects invalid declaration %#', (entry, message) => {
    expect(() => createBackendModuleRegistry([entry as BackendModule], options)).toThrow(message);
  });

  it('rejects duplicate mounts, unreviewed overlaps and overlapping parsers', () => {
    const child = { ...base, id: 'child', mounts: [{ ...base.mounts[0], path: '/api/sample/child' }] };
    expect(() => createBackendModuleRegistry([base, { ...base, id: 'duplicate' }], options)).toThrow('duplicate mount');
    expect(() => createBackendModuleRegistry([base, child], options)).toThrow('unreviewed prefix overlap');
    expect(() => createBackendModuleRegistry([{ ...base, bodyPolicies: [
      { path: '/api/sample', session: 'user', jsonLimit: '4mb' },
      { path: '/api/sample/child', session: 'user', jsonLimit: '8mb' },
    ] }], options)).toThrow('overlapping body policies');
    expect(() => createBackendModuleRegistry([{ id: 'admin', mounts: [{ ...base.mounts[0], path: '/api/admin' }], bodyPolicies: [
      { path: '/api/admin/updates', session: 'admin', jsonLimit: '4mb' },
    ] }], options)).toThrow('reserved body policy');
  });

  it('keeps reviewed parent/child order and does not confuse sibling name prefixes', async () => {
    const visited: string[] = [];
    const mount = (path: string, name: string) => ({ path, security: 'router-owned' as const, createRouter: () => {
      const router = express.Router();
      router.use((_req, _res, next) => { visited.push(name); next(); });
      return router;
    } });
    const registry = createBackendModuleRegistry([
      { id: 'parent', mounts: [mount('/api/admin', 'parent')] },
      { id: 'child', mounts: [mount('/api/admin/skills', 'child')] },
      { id: 'sibling', mounts: [mount('/api/admin-tools', 'sibling')] },
    ], { ...options, allowedNestedMounts: [{ parent: '/api/admin', child: '/api/admin/skills' }] });
    const app = express();
    registry.mountRoutes(app);
    app.use((_req, res) => { res.sendStatus(204); });
    expect((await request(app).get('/api/admin/skills')).status).toBe(204);
    expect(visited).toEqual(['parent', 'child']);
    visited.length = 0;
    await request(app).get('/api/admin-tools');
    expect(visited).toEqual(['sibling']);
  });

  it('authenticates before parsing, preserves strict JSON and scopes larger limits', async () => {
    const app = express();
    const router = express.Router();
    router.post('*', (req, res) => { res.json({ size: req.body.payload?.length }); });
    const registry = createBackendModuleRegistry([{
      id: 'sample', mounts: [{ path: '/api/sample', security: 'router-owned', createRouter: () => router }],
      bodyPolicies: [{ path: '/api/sample/large', session: 'user', jsonLimit: '4mb' }],
    }], options);
    registry.installBodyPolicies(app, { user: guard, admin: guard });
    app.use(express.json({ limit: '64kb', strict: true }));
    registry.mountRoutes(app);
    app.use(errors);
    const payload = 'x'.repeat(70 * 1024);
    expect((await request(app).post('/api/sample/large').type('json').send('{broken')).status).toBe(401);
    expect((await request(app).post('/api/sample/large').set('Authorization', 'Bearer fixture').send({ payload })).body).toEqual({ size: payload.length });
    expect((await request(app).post('/api/sample/small').send({ payload })).status).toBe(413);
    expect((await request(app).post('/api/sample/large-ish').send({ payload })).status).toBe(413);
    expect((await request(app).post('/api/sample/large').set('Authorization', 'Bearer fixture').type('json').send('42')).status).toBe(400);
    expect((await request(app).post('/api/sample/large').set('Authorization', 'Bearer fixture').send({ payload: 'x'.repeat(4 * 1024 * 1024) })).status).toBe(413);
  });
});
