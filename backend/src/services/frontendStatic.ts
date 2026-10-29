import path from 'path';
import type { Response } from 'express';

/** Options for serving the compiled web app; pass the environment flag so development responses stay uncached. */
export function frontendStaticOptions(root: string, isProduction: boolean) {
  return {
    index: 'index.html',
    maxAge: isProduction ? '1d' : 0,
    setHeaders: (res: Response, filePath: string) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      } else if (isProduction && path.relative(root, filePath).split(path.sep)[0] === 'assets') {
        // Vite names files under assets/ by content hash, so a changed file always gets a new URL.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  };
}
