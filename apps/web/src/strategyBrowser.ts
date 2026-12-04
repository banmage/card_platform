import {
  StrategyRegistry,
  loadPackage,
  type InstallRecord,
  type LoadedPackage,
} from '@card-platform/strategy-runtime';

const BUNDLED_PACKAGES = [
  '/strategies/factory/builtin.pig.mvp-bias',
  '/strategies/samples/user.pig.cautious',
] as const;

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`读取 ${url} 失败：HTTP ${response.status}`);
  return response.text();
}

/**
 * Load a package that is published under `public/` by fetching exactly the
 * files declared in its manifest. The same loader path is used for imported
 * ZIP files, so checksum and schema validation stay identical in the browser.
 */
export async function fetchBundledPackage(baseUrl: string): Promise<LoadedPackage> {
  const manifest = JSON.parse(await fetchText(`${baseUrl}/manifest.json`)) as {
    parametersSchema: string;
    engine?: { policyFile?: string };
    presets?: Record<string, string>;
  };
  const paths = new Set<string>([
    'manifest.json',
    manifest.parametersSchema,
    manifest.engine?.policyFile ?? 'policy.json',
    'config/default.json',
    ...Object.values(manifest.presets ?? {}),
  ]);
  const files = new Map<string, Uint8Array>();
  await Promise.all(
    [...paths].map(async (path) => {
      const response = await fetch(`${baseUrl}/${path}`, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`读取 ${baseUrl}/${path} 失败：HTTP ${response.status}`);
      files.set(path, new Uint8Array(await response.arrayBuffer()));
    }),
  );
  return loadPackage(files);
}

let registryPromise: Promise<StrategyRegistry> | null = null;

async function createRegistry(): Promise<StrategyRegistry> {
  const registry = StrategyRegistry.memory();
  for (const baseUrl of BUNDLED_PACKAGES) {
    const pkg = await fetchBundledPackage(baseUrl);
    await registry.install(pkg, {
      origin: 'BUILTIN',
      installedBy: 'bundled',
    });
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
  }
  const factory = registry
    .list({ role: 'DEFAULT' })
    .find((record) => record.state === 'ENABLED');
  if (factory) {
    registry.setDefault(factory.packageId, factory.version);
  }
  return registry;
}

export function getStrategyRegistry(): Promise<StrategyRegistry> {
  registryPromise ??= createRegistry().catch((error) => {
    registryPromise = null;
    throw error;
  });
  return registryPromise;
}

export function packageLabel(record: Pick<InstallRecord, 'packageId' | 'version'>): string {
  return `${record.packageId}@${record.version}`;
}

export function downloadBytes(bytes: Uint8Array, filename: string, type: string): void {
  const blob = new Blob([bytes as unknown as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadText(text: string, filename: string, type: string): void {
  downloadBytes(new TextEncoder().encode(text), filename, type);
}
