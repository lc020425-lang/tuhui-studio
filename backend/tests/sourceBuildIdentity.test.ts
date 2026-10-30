import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const { sourceIdentity } = require('../../scripts/build-local-image.cjs');
describe('source image provenance', () => {
  it('binds builds to input content, includes new sources, and ignores credentials and documentation', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tuhui-build-id-'));
    const git = (args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe', windowsHide: true });
    try {
      git(['init']); mkdirSync(path.join(root, 'backend/src'), { recursive: true });
      writeFileSync(path.join(root, 'VERSION'), '1.1.0');
      writeFileSync(path.join(root, 'backend/src/main.ts'), 'export const x = 1;');
      git(['add', '.']); git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture']);
      const clean = sourceIdentity(root);
      expect(clean.revision).toMatch(/^[a-f0-9]{40}$/); expect(clean.dirty).toBe(false);
      writeFileSync(path.join(root, '.env'), 'SAMPLE=private');
      writeFileSync(path.join(root, 'notes.md'), 'documentation');
      expect(sourceIdentity(root)).toEqual(clean);
      writeFileSync(path.join(root, 'backend/src/new.ts'), 'export const y = 2;');
      const changed = sourceIdentity(root);
      expect(changed.dirty).toBe(true); expect(changed.revision).toMatch(/-dirty\.[a-f0-9]{12}$/);
      expect(changed.fingerprint).not.toBe(clean.fingerprint);
      writeFileSync(path.join(root, 'backend/src/new.ts'), 'export const y = 3;');
      expect(sourceIdentity(root).fingerprint).not.toBe(changed.fingerprint);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
