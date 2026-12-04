import { promises as fs } from 'node:fs';
import path from 'node:path';
import { canonicalJson, parseJsonStrict } from './canonical';
import { loadPackage } from './package';
import { StrategyRegistry, type RegistryStorage } from './registry';
import type { LoadedPackage, RegistrySnapshot } from './types';

const REGISTRY_FILE = 'registry.json';
const STORE_DIR = 'store';

function contentDirName(checksum: string): string {
  return checksum.replace(':', '-');
}

async function readDirectory(
  root: string,
  relative: string,
  files: Map<string, Uint8Array>,
): Promise<void> {
  const absolute = path.join(root, relative);
  const entries = await fs.readdir(absolute, { withFileTypes: true });
  for (const entry of entries) {
    const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) {
      await readDirectory(root, child, files);
    } else if (entry.isFile()) {
      files.set(child, new Uint8Array(await fs.readFile(path.join(root, child))));
    }
  }
}

export function createFileRegistryStorage(root: string): RegistryStorage {
  return {
    async loadSnapshot(): Promise<RegistrySnapshot | null> {
      try {
        const text = await fs.readFile(path.join(root, REGISTRY_FILE), 'utf8');
        return parseJsonStrict(text) as unknown as RegistrySnapshot;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },

    async persistSnapshot(snapshot: RegistrySnapshot): Promise<void> {
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(
        path.join(root, REGISTRY_FILE),
        `${canonicalJson(snapshot as unknown as import('./canonical').JsonValue)}\n`,
        'utf8',
      );
    },

    async storePackage(pkg: LoadedPackage): Promise<void> {
      const target = path.join(root, STORE_DIR, contentDirName(pkg.checksum));
      await fs.rm(target, { recursive: true, force: true });
      for (const [relative, content] of pkg.files) {
        const filePath = path.join(target, relative);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, content);
      }
    },

    async removePackage(checksum: string): Promise<void> {
      await fs.rm(path.join(root, STORE_DIR, contentDirName(checksum)), {
        recursive: true,
        force: true,
      });
    },

    async loadPackages(): Promise<LoadedPackage[]> {
      const store = path.join(root, STORE_DIR);
      let entries: string[];
      try {
        entries = await fs.readdir(store);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const packages: LoadedPackage[] = [];
      for (const entry of entries) {
        const dir = path.join(store, entry);
        const stat = await fs.stat(dir);
        if (!stat.isDirectory()) continue;
        const files = new Map<string, Uint8Array>();
        await readDirectory(dir, '', files);
        try {
          packages.push(loadPackage(files));
        } catch {
          // Corrupted content is reported when accessed; keep startup resilient.
        }
      }
      return packages;
    },
  };
}

export async function openStrategyRegistry(root: string): Promise<StrategyRegistry> {
  await fs.mkdir(root, { recursive: true });
  return StrategyRegistry.openWithStorage(createFileRegistryStorage(root));
}
