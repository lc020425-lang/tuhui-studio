// @vitest-environment node
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeAll, expect, it } from 'vitest';

let featureMessages: string[];
let shellMessages: string[];
beforeAll(() => {
  const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
  const roots = [
    'AccountsTab.tsx', 'ProvidersTab.tsx', 'PromptLibraryTab.tsx', 'LogsTab.tsx',
    'SettingsTab.tsx', 'AdminPasswordForm.tsx', 'OutboundProxySection.tsx', 'ProviderEditor.tsx',
    'LegacyLanguageSection.tsx', 'Sub2ApiSection.tsx', 'providerModels.ts', 'adminRequests.tsx',
  ].map(name => path(`../src/components/admin/${name}`));
  roots.push(path('../src/pages/AdminDashboard.tsx'));
  const program = ts.createProgram(roots, {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, strict: true, noEmit: true, skipLibCheck: true,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts', 'lib.dom.iterable.d.ts'],
  });
  const messages = (paths: string[]) => paths.flatMap(root => {
    const source = program.getSourceFile(root)!;
    return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  }).map(item => {
    const position = item.file?.getLineAndCharacterOfPosition(item.start ?? 0);
    return `${item.file?.fileName}:${(position?.line ?? 0) + 1} ${ts.flattenDiagnosticMessageText(item.messageText, '\n')}`;
  });
  featureMessages = messages(roots.slice(0, -1));
  shellMessages = messages(roots.slice(-1));
}, 30_000);

it('type checks the admin feature modules without a full project build', () => {
  expect(featureMessages).toEqual([]);
});

it('type checks the dashboard shell against the shared runtime badge contract', () => {
  expect(shellMessages).toEqual([]);
});
