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
      '@card-platform/pig-trainer': fileURLToPath(
        new URL('../../packages/pig-trainer/src/index.ts', import.meta.url),
      ),
      '@card-platform/strategy-runtime': fileURLToPath(
        new URL('../../packages/strategy-runtime/src/index.ts', import.meta.url),
      ),
    },
  },
  server: {
    // '::' 在 Linux 上是双栈通配（net.ipv6.bindv6only=0），同时接受 IPv4 与 IPv6，
    // 避免浏览器把 localhost 解析成 ::1 时连接被拒；局域网也可直接访问 http://<本机IP>:5173/。
    host: '::',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
