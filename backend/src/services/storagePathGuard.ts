import path from 'node:path';
import { promises as fs } from 'node:fs';
/** Resolve parents, never the leaf: remove a leaf symlink without following its target. */
export async function removeStoredFile(root: string, target: string): Promise<boolean> {
  const lexical = path.relative(path.resolve(root), path.resolve(target));
  if (!lexical || lexical === '..' || lexical.startsWith('..' + path.sep) || path.isAbsolute(lexical)) return false;
  try {
    const [actualRoot, actualParent] = await Promise.all([fs.realpath(root), fs.realpath(path.dirname(target))]);
    const relative = path.relative(actualRoot, actualParent);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return false;
    await fs.rm(path.join(actualParent, path.basename(target)), { force: true, maxRetries: 3, retryDelay: 100 });
    return true;
  } catch (error) {
    // Deletion remains idempotent when a file or its parent has already been removed.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}
