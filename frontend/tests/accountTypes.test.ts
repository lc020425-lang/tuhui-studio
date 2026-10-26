// @vitest-environment node
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('type checks only the account change set and regression files without a project build', () => {
  const roots = [
    '../src/api/index.ts', '../src/components/layout/UserAccountPanel.tsx',
    '../src/components/layout/AdminRoute.tsx', '../src/pages/UserLoginPage.tsx',
    './accountPanel.test.tsx', './accountRoutes.test.tsx', './sessionApi.test.ts', './setup.ts',
  ].map(relative => fileURLToPath(new URL(relative, import.meta.url)));
  const program = ts.createProgram(roots, {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, noEmit: true, skipLibCheck: true,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  });
  const diagnostics = roots.flatMap(root => {
    const source = program.getSourceFile(root)!;
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  }).map(item => {
    const position = item.file?.getLineAndCharacterOfPosition(item.start ?? 0);
    return `${item.file?.fileName}:${(position?.line ?? 0) + 1} ${ts.flattenDiagnosticMessageText(item.messageText, '\n')}`;
  });
  expect(diagnostics).toEqual([]);
}, 30_000);
