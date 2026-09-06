import { defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: false,
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    maxConcurrency: 1,
    testTimeout: 15_000,
    hookTimeout: 15_000,
  },
});
