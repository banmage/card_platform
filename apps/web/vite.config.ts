import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@card-platform/pig-domain': fileURLToPath(
        new URL('../../packages/pig-domain/src/index.ts', import.meta.url),
      ),
      '@card-platform/pig-strategy': fileURLToPath(
        new URL('../../packages/pig-strategy/src/index.ts', import.meta.url),
      ),
      '@card-platform/strategy-runtime': fileURLToPath(
        new URL('../../packages/strategy-runtime/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
