import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const moduleFixture = { exports: {} as { applyPreviewSessionPatch: (session: Record<string, unknown>, patch: unknown) => void } };
const script = readFileSync(path.join(__dirname, '../../scripts/chat-attachment-preview.cjs'), 'utf8');
// This preview boundary test never loads compiled parsers, the database or a model.
vm.runInNewContext(script, {
  module: moduleFixture,
  require: (name: string) => name === 'node:crypto'
    ? { randomUUID: () => 'non-login-fixture-id' }
    : { parseChatAttachment: () => { throw new Error('Parser must not run in a patch test'); } },
});
const patch = moduleFixture.exports.applyPreviewSessionPatch;

describe('local preview session patch boundary', () => {
  it('updates only supported display/model fields without changing identity or prototype', () => {
    const session = { id: 'original', title: 'Before', provider: 'old', model: 'old', messageCount: 3 };
    const prototype = Object.getPrototypeOf(session);
    patch(session, JSON.parse('{"title":"After","provider":"fixture","model":"fixture-model","id":"forged","messageCount":999,"__proto__":{"polluted":true}}'));
    expect(session).toEqual({ id: 'original', title: 'After', provider: 'fixture', model: 'fixture-model', messageCount: 3 });
    expect(Object.getPrototypeOf(session)).toBe(prototype);
  });

  it.each([null, [], 'not-an-object', { title: {} }, { model: [] }, { title: 'After', model: [] }])('rejects malformed input without accepting arbitrary objects: %j', input => {
    const session = { id: 'original', title: 'Before' };
    expect(() => patch(session, input)).toThrow();
    expect(session).toEqual({ id: 'original', title: 'Before' });
  });
});
