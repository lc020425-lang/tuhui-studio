import { defineConfig } from 'vitest/config';

// Deliberately separate from application startup: never load repository .env files.
export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    include: ['tests/imageLifecycle*.test.ts', 'tests/imageVisibility*.test.ts', 'tests/galleryPrivacy*.test.ts'],
    fileParallelism: false,
    maxConcurrency: 1,
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
