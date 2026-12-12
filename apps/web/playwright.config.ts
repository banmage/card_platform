import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// Playwright's Linux browser needs system libraries such as libnspr4/libnss3.
// Prefer the system installation, but fall back to a per-user dependency bundle
// for machines without root access (see scripts/setup-playwright-deps.sh).
const playwrightDepsDir =
  process.env.PLAYWRIGHT_DEPS_DIR ??
  join(homedir(), '.local/share/card-platform/playwright-deps');
const playwrightLibDir = join(playwrightDepsDir, 'usr/lib/x86_64-linux-gnu');
if (process.platform === 'linux' && existsSync(join(playwrightLibDir, 'libnspr4.so'))) {
  process.env.LD_LIBRARY_PATH = [
    playwrightLibDir,
    join(playwrightLibDir, 'nss'),
    process.env.LD_LIBRARY_PATH,
  ]
    .filter(Boolean)
    .join(':');
}

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    browserName: 'chromium',
    viewport: { width: 1440, height: 1100 },
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
  },
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.02,
    },
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4173',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
