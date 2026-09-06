import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('type-checks the two containment source entrypoints and their imports without emitting files', () => {
  const root = process.cwd();
  const configPath = path.join(root, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram({
    rootNames: ['src/services/imageLifecycle.ts', 'src/routes/gallery.ts'].map(file => path.join(root, file)),
    options: { ...parsed.options, noEmit: true, incremental: false },
  });
  const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
  const messages = diagnostics.map(diagnostic => {
    const location = diagnostic.file && diagnostic.start !== undefined
      ? `${path.relative(root, diagnostic.file.fileName)}:${diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1}: `
      : '';
    return location + ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
  });
  expect(messages).toEqual([]);
});
