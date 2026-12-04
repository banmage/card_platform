import { unzipSync, zipSync } from 'fflate';
import { fail } from './errors';
import {
  MAX_PACKAGE_FILES,
  MAX_PACKAGE_FILE_BYTES,
  MAX_PACKAGE_TOTAL_BYTES,
  loadPackage,
} from './package';
import type { LoadedPackage } from './types';

export function assertSafeArchivePath(entry: string): void {
  if (entry.length === 0) fail('PKG_UNSAFE_ARCHIVE', 'ZIP contains an empty path');
  if (entry.includes('\0')) fail('PKG_UNSAFE_ARCHIVE', `ZIP path contains NUL: ${entry}`);
  if (entry.includes('\\')) fail('PKG_UNSAFE_ARCHIVE', `ZIP path contains backslash: ${entry}`);
  if (entry.startsWith('/') || /^[A-Za-z]:/.test(entry)) {
    fail('PKG_UNSAFE_ARCHIVE', `ZIP path is absolute: ${entry}`);
  }
  const segments = entry.split('/');
  if (segments.some((segment) => segment === '..')) {
    fail('PKG_UNSAFE_ARCHIVE', `ZIP path escapes the package root: ${entry}`);
  }
}

export function assertArchiveLimits(files: ReadonlyMap<string, Uint8Array>): void {
  if (files.size > MAX_PACKAGE_FILES) {
    fail('ARCHIVE_LIMIT_EXCEEDED', `ZIP has more than ${MAX_PACKAGE_FILES} entries`);
  }
  let total = 0;
  for (const [entry, content] of files) {
    if (content.byteLength > MAX_PACKAGE_FILE_BYTES) {
      fail('ARCHIVE_LIMIT_EXCEEDED', `${entry} exceeds ${MAX_PACKAGE_FILE_BYTES} bytes`);
    }
    total += content.byteLength;
  }
  if (total > MAX_PACKAGE_TOTAL_BYTES) {
    fail('ARCHIVE_LIMIT_EXCEEDED', `ZIP exceeds ${MAX_PACKAGE_TOTAL_BYTES} bytes`);
  }
}

export function filesFromUnzipped(entries: Record<string, Uint8Array>): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const lowerCase = new Set<string>();
  for (const [entry, content] of Object.entries(entries)) {
    if (entry.endsWith('/')) continue;
    assertSafeArchivePath(entry);
    const normalized = entry.toLowerCase();
    if (lowerCase.has(normalized)) {
      fail('PKG_UNSAFE_ARCHIVE', `ZIP contains a case-insensitive duplicate path: ${entry}`);
    }
    lowerCase.add(normalized);
    files.set(entry, content);
  }
  assertArchiveLimits(files);
  return files;
}

export function readPackageFromZipBytes(bytes: Uint8Array): LoadedPackage {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (error) {
    fail('PKG_UNSAFE_ARCHIVE', `Invalid or unsupported ZIP archive: ${String(error)}`);
  }
  return loadPackage(filesFromUnzipped(unzipped));
}

export function writePackageToZipBytes(pkg: LoadedPackage): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [relative, content] of pkg.files) {
    assertSafeArchivePath(relative);
    entries[relative] = content;
  }
  return zipSync(entries, { level: 6 });
}
