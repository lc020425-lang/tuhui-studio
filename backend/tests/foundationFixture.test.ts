import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertFoundationFixture } from './foundationFixture';

// Only new empty fixtures; retain them rather than recursively deleting data.
function fixture(prefix = 'drawing-schema-check-') {
  const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), prefix));
  mkdirSync(path.join(root, 'client'));
  writeFileSync(path.join(root, 'platform-integration.db'), '');
  return root;
}

describe('foundation fixture safety on the current OS', () => {
  it('accepts an actual fresh direct child of the OS temporary directory', () => {
    const root = fixture();
    expect(assertFoundationFixture(root)).toBe(realpathSync(root));
  });
  it('rejects an unrelated temporary directory', () => {
    expect(() => assertFoundationFixture(fixture('unrelated-fixture-'))).toThrow();
  });
  it('rejects a nested directory even with the expected prefix', () => {
    const root = fixture();
    const nested = path.join(root, 'drawing-schema-check-nested');
    mkdirSync(nested);
    expect(() => assertFoundationFixture(nested)).toThrow();
  });
  it('rejects a directory junction/symlink pointing at an otherwise valid fixture', () => {
    const parent = fixture();
    const link = path.join(parent, 'drawing-schema-check-link');
    symlinkSync(fixture(), link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => assertFoundationFixture(link)).toThrow();
  });
  it('rejects a linked generated client', () => {
    const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'drawing-schema-check-'));
    symlinkSync(path.join(fixture(), 'client'), path.join(root, 'client'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(path.join(root, 'platform-integration.db'), '');
    expect(() => assertFoundationFixture(root)).toThrow();
  });
});
