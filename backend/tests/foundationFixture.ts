import { lstatSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Only a direct, non-linked, disposable fixture in this OS's temporary folder. */
export function assertFoundationFixture(directory: string): string {
  const requested = path.resolve(directory);
  const root = realpathSync(requested);
  const temporary = realpathSync(os.tmpdir());
  if (
    lstatSync(requested).isSymbolicLink()
    || root !== requested
    || path.dirname(root) !== temporary
    || !/^drawing-schema-check-[A-Za-z0-9_-]+$/.test(path.basename(root))
  ) throw new Error('Refusing non-test directory');

  for (const name of ['client', 'platform-integration.db']) {
    const entry = path.join(root, name);
    if (lstatSync(entry).isSymbolicLink() || realpathSync(entry) !== entry) {
      throw new Error('Refusing linked fixture data');
    }
  }
  return root;
}
