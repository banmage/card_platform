import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@card-platform/match-engine': `${root}packages/match-engine/src/index.ts`,
      '@card-platform/pig-domain': `${root}packages/pig-domain/src/index.ts`,
      '@card-platform/pig-strategy': `${root}packages/pig-strategy/src/index.ts`,
      '@card-platform/pig-trainer': `${root}packages/pig-trainer/src/index.ts`,
      '@card-platform/strategy-runtime/node': `${root}packages/strategy-runtime/src/node.ts`,
      '@card-platform/strategy-runtime': `${root}packages/strategy-runtime/src/index.ts`,
    },
  },
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    environment: 'node',
  },
});
