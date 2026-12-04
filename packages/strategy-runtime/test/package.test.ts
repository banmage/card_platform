import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  StrategyError,
  computePackageChecksum,
  loadPackage,
  parseJsonStrict,
  readPackageFromDirectory,
  readPackageFromZipBytes,
  writePackageToDirectory,
  writePackageToZipBytes,
} from '../src/node';
import { baseManifest, buildTestPackage, testParamsSchema, testPolicy } from './helpers';

const encoder = new TextEncoder();
const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'card-platform-pkg-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

function expectCode(fn: () => unknown, code: StrategyError['code']): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StrategyError);
    expect((error as StrategyError).code).toBe(code);
    return;
  }
  throw new Error(`Expected StrategyError with code ${code}`);
}

function filesFrom(entries: Record<string, string>): Map<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([name, content]) => [name, encoder.encode(content)]));
}

describe('package loading and checksums', () => {
  it('loads a valid package with defaults, presets and a stable checksum', () => {
    const pkg = buildTestPackage();
    expect(pkg.manifest.packageId).toBe('user.test.package');
    expect(pkg.checksum).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(pkg.manifest.checksum).toBe(pkg.checksum);
    expect(pkg.defaults).toEqual({});
    expect(pkg.presets.cautious).toEqual({ 'play.preferLowerRank': 2 });
    expect(pkg.policy.phases.PLAYING?.select.tie).toBe('seeded');
  });

  it('computes the same checksum regardless of file insertion order', () => {
    const entries = {
      'manifest.json': encoder.encode(JSON.stringify(baseManifest())),
      'policy.json': encoder.encode(JSON.stringify(testPolicy)),
      'config/params.schema.json': encoder.encode('{}'),
    };
    const forward = computePackageChecksum(new Map(Object.entries(entries)));
    const reversed = computePackageChecksum(new Map(Object.entries(entries).reverse()));
    expect(reversed).toBe(forward);
  });

  it('ignores checksum and signature fields inside manifest when hashing', () => {
    const manifest = baseManifest();
    const files = new Map<string, Uint8Array>([
      ['manifest.json', encoder.encode(JSON.stringify(manifest))],
      ['policy.json', encoder.encode(JSON.stringify(testPolicy))],
    ]);
    const first = computePackageChecksum(files);
    files.set(
      'manifest.json',
      encoder.encode(
        JSON.stringify({
          ...manifest,
          checksum: `sha256:${'a'.repeat(64)}`,
          signature: { value: 'detached' },
        }),
      ),
    );
    expect(computePackageChecksum(files)).toBe(first);
  });

  it('rejects a manifest checksum that does not match package contents', () => {
    const pkg = buildTestPackage();
    const files = new Map(pkg.files);
    files.set('policy.json', encoder.encode(JSON.stringify(testPolicy, null, 2)));
    expectCode(() => loadPackage(files), 'PKG_CHECKSUM_MISMATCH');
  });

  it('rejects packages without a manifest or policy file', () => {
    const files = filesFrom({ 'policy.json': '{}' });
    expectCode(() => loadPackage(files), 'PKG_INVALID_MANIFEST');
  });
});

describe('manifest validation', () => {
  it('rejects reserved builtin namespaces unless platform signed', () => {
    expect(() =>
      buildTestPackage({ manifest: { packageId: 'builtin.pig.test' } }),
    ).toThrow(/builtin\.\*/);
  });

  it('rejects fallback baselines that are not platform signed', () => {
    expect(() =>
      buildTestPackage({ manifest: { role: 'FALLBACK_BASELINE' } }),
    ).toThrow(/FALLBACK_BASELINE/);
  });

  it('rejects unsupported manifest versions, engine kinds and phase lists', () => {
    expect(() =>
      buildTestPackage({ manifest: { manifestVersion: '2.0' } }),
    ).toThrow(/manifestVersion/);
    expect(() =>
      buildTestPackage({ manifest: { engine: { kind: 'wasm', wasmFile: 'x.wasm' } } }),
    ).toThrow(/declarative/);
    expect(() =>
      buildTestPackage({ manifest: { supportedPhases: [] } }),
    ).toThrow(/supportedPhases/);
    expect(() =>
      buildTestPackage({ manifest: { supportedPhases: ['LIGHTING', 'LIGHTING'] } }),
    ).toThrow(/Duplicate phase/);
  });

  it('rejects unsafe schema and preset paths', () => {
    expect(() =>
      buildTestPackage({ manifest: { parametersSchema: 'config/../secret.json' } }),
    ).toThrow(/safe path/);
    expect(() =>
      buildTestPackage({ manifest: { presets: { cautious: 'config/presets/../../x.json' } } }),
    ).toThrow(/presets/);
  });
});

describe('policy and parameter schema validation', () => {
  it('requires policy phases to match the manifest supported phases', () => {
    expect(() =>
      buildTestPackage({
        manifest: { supportedPhases: ['PLAYING'] },
        policy: { ...testPolicy, phases: { LIGHTING: testPolicy.phases.LIGHTING } },
      }),
    ).toThrow(/must exactly equal/);
  });

  it('rejects unknown features, operators and parameters', () => {
    expect(() =>
      buildTestPackage({
        policy: {
          ...testPolicy,
          phases: {
            ...testPolicy.phases,
            PLAYING: {
              scoreTerms: [{ id: 'bad', score: { feat: 'script.eval' }, weight: 1 }],
              select: { by: 'score', tie: 'seeded' },
            },
          },
        },
      }),
    ).toThrow(/Unknown feature/);

    expect(() =>
      buildTestPackage({
        policy: {
          ...testPolicy,
          phases: {
            ...testPolicy.phases,
            PLAYING: {
              scoreTerms: [{ id: 'bad', score: { op: 'exec' }, weight: 1 }],
              select: { by: 'score', tie: 'seeded' },
            },
          },
        },
      }),
    ).toThrow(/Unknown operator/);

    expect(() =>
      buildTestPackage({
        policy: {
          ...testPolicy,
          phases: {
            ...testPolicy.phases,
            PLAYING: {
              scoreTerms: [
                { id: 'bad', score: { feat: 'card.rank' }, weight: { param: 'missing.param' } },
              ],
              select: { by: 'score', tie: 'seeded' },
            },
          },
        },
      }),
    ).toThrow(/Unknown weight parameter/);
  });

  it('rejects duplicate rule ids across filters and score terms', () => {
    expect(() =>
      buildTestPackage({
        policy: {
          ...testPolicy,
          phases: {
            ...testPolicy.phases,
            PLAYING: {
              filters: [{ id: 'P.leadLow', when: { const: 1 }, keep: { const: 1 } }],
              scoreTerms: testPolicy.phases.PLAYING?.scoreTerms,
              select: { by: 'score', tie: 'seeded' },
            },
          },
        },
      }),
    ).toThrow(/Duplicate rule id/);
  });

  it('requires lighting policies to prefer empty submissions', () => {
    expect(() =>
      buildTestPackage({
        policy: {
          ...testPolicy,
          phases: {
            ...testPolicy.phases,
            LIGHTING: {
              scoreTerms: [{ id: 'L.pig', score: { feat: 'option.containsKeyCard', args: [{ const: 0 }] }, weight: 1 }],
              select: { by: 'score', tie: 'lowestCanonical' },
            },
          },
        },
      }),
    ).toThrow(/emptyFirst/);
  });

  it('enforces integer parameter ranges and enum membership', () => {
    expect(() =>
      buildTestPackage({
        paramsSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...testParamsSchema.properties,
            'play.preferLowerRank': { type: 'integer', minimum: 0, maximum: 1, default: 1 },
          },
        },
        defaults: { 'play.preferLowerRank': 2 },
      }),
    ).toThrow(/<= 1/);

    expect(() =>
      buildTestPackage({
        paramsSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ...testParamsSchema.properties,
            mode: { type: 'integer', enum: [0, 1], default: 0 },
          },
        },
        defaults: { mode: 2 },
      }),
    ).toThrow(/must be one of/);
  });

  it('rejects unknown parameters and non-integer values in defaults', () => {
    expect(() => buildTestPackage({ defaults: { unknown: 1 } })).toThrow(/unknown parameter/);
    expect(() =>
      buildTestPackage({ defaults: { 'play.preferLowerRank': 1.5 } }),
    ).toThrow(/Floating point|integer/);
  });
});

describe('strict JSON parsing', () => {
  it('accepts canonical integer JSON', () => {
    expect(parseJsonStrict('{"a":[1,true,null,"x"]}')).toEqual({
      a: [1, true, null, 'x'],
    });
  });

  it('rejects duplicate keys, floating point numbers and trailing content', () => {
    expectCode(() => parseJsonStrict('{"a":1,"a":2}'), 'JSON_INVALID');
    expectCode(() => parseJsonStrict('{"a":1.5}'), 'JSON_INVALID');
    expectCode(() => parseJsonStrict('{"a":1e3}'), 'JSON_INVALID');
    expectCode(() => parseJsonStrict('{}x'), 'JSON_INVALID');
  });
});

describe('directory and archive IO', () => {
  it('round-trips a package through a directory', async () => {
    const pkg = buildTestPackage();
    const dir = await tempDir();
    await writePackageToDirectory(pkg, dir);
    const loaded = await readPackageFromDirectory(dir);
    expect(loaded.checksum).toBe(pkg.checksum);
    expect(loaded.manifest).toEqual(pkg.manifest);
  });

  it('round-trips a package through ZIP bytes', () => {
    const pkg = buildTestPackage();
    const loaded = readPackageFromZipBytes(writePackageToZipBytes(pkg));
    expect(loaded.checksum).toBe(pkg.checksum);
  });

  it('rejects ZIP entries that escape the package root', () => {
    const bytes = zipSync({ '../evil.json': encoder.encode('{}') });
    expectCode(() => readPackageFromZipBytes(bytes), 'PKG_UNSAFE_ARCHIVE');
  });

  it('rejects absolute and case-insensitive duplicate ZIP paths', () => {
    expectCode(
      () => readPackageFromZipBytes(zipSync({ '/evil.json': encoder.encode('{}') })),
      'PKG_UNSAFE_ARCHIVE',
    );
    expectCode(
      () =>
        readPackageFromZipBytes(
          zipSync({
            'Manifest.json': encoder.encode('{}'),
            'manifest.json': encoder.encode('{}'),
          }),
        ),
      'PKG_UNSAFE_ARCHIVE',
    );
  });

  it('rejects symbolic links inside package directories', async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, 'manifest.json'), '{}');
    await fs.symlink(path.join(dir, 'manifest.json'), path.join(dir, 'link.json'));
    await expect(readPackageFromDirectory(dir)).rejects.toMatchObject({
      code: 'PKG_UNSAFE_ARCHIVE',
    });
  });
});
