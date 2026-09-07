import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Evaluate only the actual boolean-only default literal. Do not import the router,
 * construct an app/database, call a route, or run any Sub2API/remote operation. */
function isolatedLanguageImportDefault(context: Record<string, unknown> = {}): unknown {
  const filename = path.resolve(__dirname, '../src/sub2api/service.ts');
  const source = ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.ES2020, true, ts.ScriptKind.TS);
  const initializers: ts.Expression[] = [];
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'languageCapabilities' && node.initializer) {
      initializers.push(node.initializer);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(initializers).toHaveLength(1);
  const literal = initializers[0];
  if (!ts.isObjectLiteralExpression(literal)) throw new Error('Import default must remain an isolated explicit capability declaration');
  // This whitelist makes it impossible for the fixture to execute a handler, call,
  // property lookup, getter, spread, computed name, or arbitrary source expression.
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)
        || ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(property.initializer.kind)) {
      throw new Error('Only boolean-only capability defaults may be evaluated without a new validated contract');
    }
  }
  return runInNewContext(`(${literal.getText(source)})`, context, { timeout: 100 });
}

describe('isolated language import defaults (no Sub2API operation)', () => {
  it('defaults an arbitrary imported listing to text-only, keeping existing non-language flags off', () => {
    expect(isolatedLanguageImportDefault()).toEqual({
      textToImage: false, imageToImage: false, strength: false, text: true, multimodal: false,
    });
  });

  it.each([
    { name: 'image-looking model name', context: { binding: { model: 'fixture-vision-looking-model' } } },
    { name: 'image-compatible protocol', context: { apiProtocol: 'google-gemini' } },
    { name: 'multimodal group/category', context: { group: 'language', requestedGroup: 'multimodal' } },
    { name: 'unvalidated body declaration', context: { req: { body: { multimodal: true, supportsImages: true } } } },
  ])('does not manufacture model-level vision capability from $name', ({ context }) => {
    expect(isolatedLanguageImportDefault(context)).toMatchObject({ text: true, multimodal: false });
  });
});
