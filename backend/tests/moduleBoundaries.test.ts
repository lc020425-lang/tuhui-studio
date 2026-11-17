import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { Router } from 'express';
import request from 'supertest';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { createBackendModuleRegistry, type BackendModule } from '../src/core/modules/registry';

const srcRoot = fileURLToPath(new URL('../src/', import.meta.url));

function collectTsFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? collectTsFiles(target) : /\.ts$/.test(entry.name) ? [target] : [];
  });
}

function collectSpecifiers(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return specifiers;
}

const migratedRouteFacades = new Set(['routes/admin', 'routes/config', 'routes/video', 'routes/gallery']);

describe('backend module architecture boundaries & extensibility', () => {
  it('keeps core independent of business modules, database clients and legacy routes', () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(path.join(srcRoot, 'core'))) {
      const from = path.relative(srcRoot, file).replaceAll('\\', '/');
      for (const spec of collectSpecifiers(file)) {
        if (spec.startsWith('@prisma/')) {
          violations.push(`${from} -> ${spec}: core must not import Prisma`);
          continue;
        }
        if (!spec.startsWith('.')) continue;
        const resolved = path.relative(srcRoot, path.resolve(path.dirname(file), spec)).replaceAll('\\', '/').replace(/\.ts$/, '');
        if (!resolved.startsWith('core/')) {
          violations.push(`${from} -> ${spec}: core must not depend on ${resolved}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('prevents migrated domain modules from importing their compatibility route facades', () => {
    const violations: string[] = [];
    for (const file of collectTsFiles(path.join(srcRoot, 'modules'))) {
      const from = path.relative(srcRoot, file).replaceAll('\\', '/');
      for (const spec of collectSpecifiers(file)) {
        if (!spec.startsWith('.')) continue;
        const resolved = path.relative(srcRoot, path.resolve(path.dirname(file), spec)).replaceAll('\\', '/').replace(/\.ts$/, '');
        if (migratedRouteFacades.has(resolved)) {
          violations.push(`${from} -> ${spec}: import the canonical module instead of compatibility facade ${resolved}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('supports plugging in and removing an isolated business module without modifying core', async () => {
    const sampleModule: BackendModule = {
      id: 'sample-extension',
      mounts: [{
        path: '/api/sample-extension',
        security: 'router-owned',
        createRouter: () => {
          const router = Router();
          router.post('/echo', (req, res) => { res.json({ size: String(req.body?.data || '').length }); });
          return router;
        },
      }],
      bodyPolicies: [{ path: '/api/sample-extension/echo', session: 'user', jsonLimit: '4mb' }],
    };

    const buildTestApp = (declarations: readonly BackendModule[]) => {
      const registry = createBackendModuleRegistry(declarations, { reservedPaths: ['/api/health'] });
      const app = express();
      registry.installBodyPolicies(app, {
        user: (req, res, next) => (req.headers.authorization === 'Bearer ok' ? next() : void res.sendStatus(401)),
        admin: (_req, res) => void res.sendStatus(403),
      });
      app.use(express.json({ limit: '64kb', strict: true }));
      registry.mountRoutes(app);
      app.use('/api', (_req, res) => void res.status(404).json({ error: 'Not found' }));
      return app;
    };

    const withExtension = buildTestApp([sampleModule]);
    expect((await request(withExtension).post('/api/sample-extension/echo').send({ data: 'x' })).status).toBe(401);
    const large = 'a'.repeat(80 * 1024);
    const ok = await request(withExtension).post('/api/sample-extension/echo').set('Authorization', 'Bearer ok').send({ data: large });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ size: large.length });

    const withoutExtension = buildTestApp([]);
    expect((await request(withoutExtension).post('/api/sample-extension/echo').set('Authorization', 'Bearer ok').send({ data: 'x' })).status).toBe(404);
  });
});
