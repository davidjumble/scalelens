import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Only the pure-TS core is unit-tested with vitest. test/e2e runs inside VS Code via @vscode/test-cli.
    include: ['test/core/**/*.test.ts'],
  },
});
