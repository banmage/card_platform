import { canonicalJson, parseJsonStrict, sha256Checksum, sha256Hex, utf8, type JsonValue } from './canonical';
import { StrategyError, fail } from './errors';
import { validateManifest, validateParamsSchema, validateParameters, validatePolicy } from './validate';
import type {
  LoadedPackage,
  Manifest,
  PackageFiles,
  Parameters,
  ParamsSchema,
} from './types';
import type { JsonValue as Json } from './canonical';

export const MAX_PACKAGE_FILES = 1024;
export const MAX_PACKAGE_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_PACKAGE_TOTAL_BYTES = 128 * 1024 * 1024;

function compareUtf8(left: string, right: string): number {
  const leftBytes = utf8(left);
  const rightBytes = utf8(right);
  const length = Math.min(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (leftBytes[index] ?? 0) - (rightBytes[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return leftBytes.length - rightBytes.length;
}

function fileMapChecksum(files: ReadonlyMap<string, Uint8Array>): string {
  const entries: Json[] = [];
  for (const [path, content] of files) {
    if (path === 'checksum' || path === 'signature') continue;
    let hashedContent = content;
    if (path === 'manifest.json') {
      const manifest = parseJsonStrict(new TextDecoder().decode(content));
      if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
        fail('PKG_INVALID_MANIFEST', 'manifest.json must be an object');
      }
      const copy: Record<string, Json> = { ...(manifest as Record<string, Json>) };
      delete copy.checksum;
      delete copy.signature;
      hashedContent = utf8(canonicalJson(copy));
    }
    entries.push({
      path,
      size: hashedContent.byteLength,
      sha256: sha256Hex(hashedContent),
    });
  }
  entries.sort((left, right) => {
    const leftPath = String((left as Record<string, Json>).path);
    const rightPath = String((right as Record<string, Json>).path);
    return compareUtf8(leftPath, rightPath);
  });
  return sha256Checksum(canonicalJson(entries));
}

export function computePackageChecksum(files: ReadonlyMap<string, Uint8Array>): string {
  return fileMapChecksum(files);
}

function readFileText(files: ReadonlyMap<string, Uint8Array>, path: string): string {
  const content = files.get(path);
  if (!content) fail('PKG_INVALID_MANIFEST', `Missing required file ${path}`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(content);
  } catch {
    fail('PKG_INVALID_MANIFEST', `${path} is not valid UTF-8`);
  }
}

function readJsonFile(files: ReadonlyMap<string, Uint8Array>, path: string): Json {
  return parseJsonStrict(readFileText(files, path));
}

export function loadPackage(files: ReadonlyMap<string, Uint8Array>): LoadedPackage {
  if (files.size > MAX_PACKAGE_FILES) {
    fail('ARCHIVE_LIMIT_EXCEEDED', `Package has more than ${MAX_PACKAGE_FILES} files`);
  }
  let total = 0;
  for (const [path, content] of files) {
    if (content.byteLength > MAX_PACKAGE_FILE_BYTES) {
      fail('ARCHIVE_LIMIT_EXCEEDED', `${path} exceeds ${MAX_PACKAGE_FILE_BYTES} bytes`);
    }
    total += content.byteLength;
  }
  if (total > MAX_PACKAGE_TOTAL_BYTES) {
    fail('ARCHIVE_LIMIT_EXCEEDED', `Package exceeds ${MAX_PACKAGE_TOTAL_BYTES} bytes`);
  }

  const manifest = validateManifest(readJsonFile(files, 'manifest.json'));
  const checksum = computePackageChecksum(files);
  if (manifest.checksum !== checksum) {
    fail(
      'PKG_CHECKSUM_MISMATCH',
      `manifest.checksum ${manifest.checksum} does not match computed ${checksum}`,
    );
  }

  const schemaRaw = readJsonFile(files, manifest.parametersSchema);
  const paramsSchema = validateParamsSchema(schemaRaw);
  const policyPath = manifest.engine.policyFile ?? 'policy.json';
  const policy = validatePolicy(readJsonFile(files, policyPath), manifest, paramsSchema);

  const defaultsPath = 'config/default.json';
  const defaultsRaw = files.has(defaultsPath) ? readJsonFile(files, defaultsPath) : {};
  const defaults: Parameters = validateParameters(defaultsRaw, paramsSchema, defaultsPath);

  const presets: Record<string, Parameters> = {};
  for (const [name, path] of Object.entries(manifest.presets ?? {})) {
    presets[name] = validateParameters(readJsonFile(files, path), paramsSchema, path);
  }

  return {
    files,
    manifest,
    policy,
    paramsSchema,
    defaults,
    presets,
    checksum,
  };
}

export function manifestForExport(manifest: Manifest): Manifest {
  return manifest;
}

export function packageFiles(pkg: PackageFiles): ReadonlyMap<string, Uint8Array> {
  return pkg.files;
}

export function checksumOfPackage(pkg: PackageFiles): string {
  return computePackageChecksum(pkg.files);
}

export function readManifestFromFiles(files: ReadonlyMap<string, Uint8Array>): Manifest {
  const raw = readJsonFile(files, 'manifest.json');
  return validateManifest(raw);
}

export function validatePolicyFiles(
  files: ReadonlyMap<string, Uint8Array>,
  manifest: Manifest,
): { policy: ReturnType<typeof validatePolicy>; paramsSchema: ParamsSchema } {
  const paramsSchema = validateParamsSchema(readJsonFile(files, manifest.parametersSchema));
  const policy = validatePolicy(
    readJsonFile(files, manifest.engine.policyFile ?? 'policy.json'),
    manifest,
    paramsSchema,
  );
  return { policy, paramsSchema };
}

export function describePackageError(error: unknown): string {
  if (error instanceof StrategyError) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}
