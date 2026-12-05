import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'packages/extension/lib/**/*.test.ts',
      'evals/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
  },
});
