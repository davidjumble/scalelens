import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/test/e2e/**/*.test.js',
  workspaceFolder: './test/fixtures',
  mocha: { ui: 'bdd', timeout: 30000 },
});
