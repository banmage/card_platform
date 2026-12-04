import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fail } from './errors';
import { loadPackage } from './package';
import {
  assertArchiveLimits,
  assertSafeArchivePath,
  readPackageFromZipBytes,
  writePackageToZipBytes,
} from './package-io';
import type { LoadedPackage } from './types';

async function readDirectoryRecursive(
  root: string,
  relative: string,
  files: Map<string, Uint8Array>,
): Promise<void> {
  const absolute = path.join(root, relative);
  const entries = await fs.readdir(absolute, { withFileTypes: true });
  for (const entry of entries) {
    const childRelative = relative === '' ? entry.name : `${relative}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      fail('PKG_UNSAFE_ARCHIVE', `Package directory contains a symbolic link: ${childRelative}`);
    }
    if (entry.isDirectory()) {
      await readDirectoryRecursive(root, childRelative, files);
    } else if (entry.isFile()) {
      files.set(childRelative, new Uint8Array(await fs.readFile(path.join(root, childRelative))));
    }
  }
}

export async function readPackageFromDirectory(directory: string): Promise<LoadedPackage> {
  const files = new Map<string, Uint8Array>();
  await readDirectoryRecursive(directory, '', files);
  assertArchiveLimits(files);
  return loadPackage(files);
}

export async function writePackageToDirectory(
  pkg: LoadedPackage,
  directory: string,
): Promise<void> {
  for (const [relative, content] of pkg.files) {
    assertSafeArchivePath(relative);
    const target = path.join(directory, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
}

export async function readPackageFromZipFile(filePath: string): Promise<LoadedPackage> {
  const bytes = new Uint8Array(await fs.readFile(filePath));
  return readPackageFromZipBytes(bytes);
}

export async function writePackageToZipFile(
  pkg: LoadedPackage,
  filePath: string,
): Promise<void> {
  await fs.writeFile(filePath, writePackageToZipBytes(pkg));
}
