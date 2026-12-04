import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchBundledPackage, packageLabel } from './strategyBrowser';

const PUBLIC_ROOT = fileURLToPath(new URL('../public', import.meta.url));

function mockPublicFetch(): void {
  vi.stubGlobal(
    'fetch',
    async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url).pathname;
      try {
        const content = await readFile(path.join(PUBLIC_ROOT, pathname));
        return new Response(content, { status: 200 });
      } catch {
        return new Response('not found', { status: 404 });
      }
    },
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('browser strategy package loader', () => {
  it('loads a bundled package through the same manifest-declared files as the CLI', async () => {
    mockPublicFetch();
    const pkg = await fetchBundledPackage(
      'http://localhost/strategies/factory/builtin.pig.mvp-bias',
    );
    expect(pkg.manifest.packageId).toBe('builtin.pig.mvp-bias');
    expect(pkg.manifest.version).toBe('1.0.0');
    expect(pkg.checksum).toBe(pkg.manifest.checksum);
    expect(pkg.files.has('policy.json')).toBe(true);
    expect(pkg.files.has('config/default.json')).toBe(true);
  });

  it('labels installs by package id and version', () => {
    expect(packageLabel({ packageId: 'user.pig.cautious', version: '1.0.0' })).toBe(
      'user.pig.cautious@1.0.0',
    );
  });
});
