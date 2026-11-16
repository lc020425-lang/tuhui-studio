import path from 'node:path';
import { promises as fs } from 'node:fs';
/** In production, writable paths are not necessarily shared/persistent paths. */
export async function assertPersistentMediaRoot(directory: string): Promise<void> {
  if (process.env.NODE_ENV !== 'production') return;
  const root = path.resolve(process.env.MEDIA_PERSISTENT_ROOT || '/data');
  const target = path.resolve(directory);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) throw new Error('媒体目录必须位于持久化根目录内部');
  const actualRoot = await fs.realpath(root);
  // Check existing ancestors BEFORE mkdir, including dangling symlinks (fail closed).
  let ancestor = target;
  for (;;) {
    try {
      await fs.lstat(ancestor);
      const real = await fs.realpath(ancestor);
      if (real !== actualRoot && !real.startsWith(actualRoot + path.sep)) throw new Error('媒体目录符号链接越界');
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A dangling symlink must not be treated as a missing path.
      const stat = await fs.lstat(ancestor).catch(() => null);
      if (stat?.isSymbolicLink()) throw new Error('媒体目录包含无效符号链接');
      if (ancestor === root) throw error;
      ancestor = path.dirname(ancestor);
    }
  }
}
