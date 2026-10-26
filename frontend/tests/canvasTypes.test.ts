import { expect, it } from 'vitest';
import ts from 'typescript';
import { dirname, resolve } from 'node:path';

it('type-checks the assigned canvas sources without a project build', () => {
  const root = process.cwd();
  const configFile = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
  const files = config.fileNames.filter(file => file.replaceAll('\\', '/').includes('/src/infinite-canvas/'));
  const program = ts.createProgram(files, { ...config.options, incremental: false, noEmit: true });
  const errors = ts.getPreEmitDiagnostics(program).filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error && diagnostic.file?.fileName.replaceAll('\\', '/').includes('/src/infinite-canvas/'));
  expect(ts.formatDiagnosticsWithColorAndContext(errors, { getCanonicalFileName: file => file, getCurrentDirectory: () => root, getNewLine: () => '\n' })).toBe('');
}, 30000);

it('keeps optional editors, Agent, plugins and media providers outside the initial project import graph', () => {
  const root = process.cwd();
  const visited = new Set<string>();
  function visit(file: string) {
    if (visited.has(file)) return;
    visited.add(file);
    const text = ts.sys.readFile(file);
    if (!text) return;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    for (const node of source.statements) {
      if (!ts.isImportDeclaration(node) || node.importClause?.isTypeOnly || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      const specifier = node.moduleSpecifier.text;
      const base = specifier.startsWith('@ic/') ? resolve(root, 'src/infinite-canvas', specifier.slice(4)) : specifier.startsWith('.') ? resolve(dirname(file), specifier) : null;
      if (!base) continue;
      const target = [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts'), resolve(base, 'index.tsx')].find(candidate => ts.sys.fileExists(candidate));
      if (target) visit(target);
    }
  }
  visit(resolve(root, 'src/infinite-canvas/pages/canvas/project.tsx'));
  const graph = [...visited].map(file => file.replaceAll('\\', '/')).join('\n');
  for (const optional of ['/components/agent/agent-panel.tsx', '/canvas-node-mask-edit-dialog.tsx', '/canvas-node-crop-dialog.tsx', '/canvas-node-split-dialog.tsx', '/lib/canvas/plugin-loader.ts', '/services/api/video.ts', '/services/api/image.ts', '/services/api/audio.ts', '/canvas-video-settings-popover.tsx']) {
    expect(graph).not.toContain(optional);
  }
});
