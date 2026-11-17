// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../src/', import.meta.url));
function files(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? files(target) : /\.tsx?$/.test(entry.name) ? [target] : [];
  });
}
function dependencies(file: string) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const references: { specifier: string; dynamic: boolean }[] = [];
  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      references.push({ specifier: node.moduleSpecifier.text, dynamic: false });
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      references.push({ specifier: node.arguments[0].text, dynamic: true });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return references;
}

describe('frontend module architecture', () => {
  it('keeps core independent, forbids legacy barrel imports and protects feature internals', () => {
    const violations: string[] = [];
    for (const area of ['core', 'modules']) for (const file of files(path.join(root, area))) {
      const from = path.relative(root, file).replaceAll('\\', '/');
      for (const ref of dependencies(file)) {
        if (!ref.specifier.startsWith('.') && !ref.specifier.startsWith('@/')) continue;
        const absolute = ref.specifier.startsWith('@/') ? path.join(root, ref.specifier.slice(2)) : path.resolve(path.dirname(file), ref.specifier);
        const to = path.relative(root, absolute).replaceAll('\\', '/').replace(/\.tsx?$/, '').replace(/\/index$/, '');
        const fail = (message: string) => violations.push(from + ' -> ' + ref.specifier + ': ' + message);
        if (area === 'core' && !to.startsWith('core/')) fail('core may not depend on features or composition');
        if (to === 'api' || to === 'store' || to.startsWith('api/') || to.startsWith('store/')) fail('use the owning module, not a compatibility barrel');
        if (to.startsWith('pages/') && (!ref.dynamic || !from.endsWith('/manifest.ts'))) fail('only manifests may lazily import legacy pages');
        const owner = from.split('/')[1];
        if (area === 'modules' && to.startsWith('modules/') && to.split('/')[1] !== owner) {
          if (!/^modules\/[^/]+\/(api|contracts|manifest)$/.test(to)) fail('cross-feature dependency must use a public API or contract');
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('retains every legacy runtime API export and a single transport/session identity', async () => {
    const expected: string[] = JSON.parse(fs.readFileSync(new URL('./fixtures/legacyApiExports.json', import.meta.url), 'utf8'));
    const legacy = await import('../src/api');
    const client = await import('../src/core/http/client');
    const auth = await import('../src/modules/auth/api');
    const workspace = await import('../src/modules/workspace/api');
    const stores = await import('../src/store');
    const session = await import('../src/core/auth/session');
    const state = await import('../src/modules/workspace/state');
    expect(Object.keys(legacy).sort()).toEqual(expected);
    expect(legacy.apiClient).toBe(client.apiClient);
    expect(legacy.getCurrentUser).toBe(auth.getCurrentUser);
    expect(legacy.generate).toBe(workspace.generate);
    expect(stores.useUserStore).toBe(session.useUserStore);
    expect(stores.useGenerateStore).toBe(state.useGenerateStore);
  });
});
