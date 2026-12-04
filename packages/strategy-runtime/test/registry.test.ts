import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  StrategyError,
  StrategyRegistry,
} from '../src/index';
import { openStrategyRegistry } from '../src/node';
import { buildTestPackage, testParamsSchema } from './helpers';

const tempDirs: string[] = [];

async function tempRoot(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'card-platform-registry-'));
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

async function expectRejectsCode(promise: Promise<unknown>, code: StrategyError['code']): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(StrategyError);
    expect((error as StrategyError).code).toBe(code);
    return;
  }
  throw new Error(`Expected StrategyError with code ${code}`);
}

function factoryPackage(id = 'factory.pig') {
  return buildTestPackage({
    manifest: {
      packageId: id,
      role: 'DEFAULT',
      trust: 'PLATFORM_SIGNED',
    },
  });
}

function userPackage(id = 'user.pig') {
  return buildTestPackage({ manifest: { packageId: id } });
}

describe('install lifecycle', () => {
  it('installs, enables, disables and re-enables a package', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    const installed = await registry.install(pkg);
    expect(installed.state).toBe('VALIDATED');
    expect(registry.list()).toHaveLength(1);

    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    expect(registry.getInstall(pkg.manifest.packageId, pkg.manifest.version).state).toBe('ENABLED');
    await registry.disable(pkg.manifest.packageId, pkg.manifest.version);
    expect(registry.getInstall(pkg.manifest.packageId, pkg.manifest.version).state).toBe('DISABLED');
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    expect(registry.getInstall(pkg.manifest.packageId, pkg.manifest.version).state).toBe('ENABLED');
  });

  it('is idempotent for identical content and rejects a different checksum', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    const first = await registry.install(pkg);
    const second = await registry.install(pkg);
    expect(second).toBe(first);

    const conflicting = buildTestPackage({
      manifest: { packageId: 'user.pig' },
      defaults: { 'play.preferLowerRank': 2 },
    });
    await expectRejectsCode(registry.install(conflicting), 'PACKAGE_CONFLICT');
  });

  it('requires platform signing for builtin namespaces and fallback baselines', async () => {
    const registry = StrategyRegistry.memory();
    const signedBuiltin = buildTestPackage({
      manifest: { packageId: 'builtin.pig.test', trust: 'PLATFORM_SIGNED' },
    });
    await expectRejectsCode(
      registry.install(signedBuiltin, { trust: 'UNSIGNED_LOCAL' }),
      'PACKAGE_NAMESPACE_RESERVED',
    );

    const fallback = buildTestPackage({
      manifest: { packageId: 'fallback.pig', role: 'FALLBACK_BASELINE', trust: 'PLATFORM_SIGNED' },
    });
    await expectRejectsCode(
      registry.install(fallback, { role: 'FALLBACK_BASELINE', trust: 'UNSIGNED_LOCAL' }),
      'PKG_INVALID_MANIFEST',
    );
  });

  it('validates an installed package on demand', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    const validated = await registry.validate(pkg.manifest.packageId, pkg.manifest.version);
    expect(validated.state).toBe('VALIDATED');
    expect(validated.validationReport.ok).toBe(true);
    expect(validated.validationReport.items).toHaveLength(5);
  });
});

describe('default pointers', () => {
  it('only points at enabled, non-fallback packages', async () => {
    const registry = StrategyRegistry.memory();
    const factory = factoryPackage();
    await registry.install(factory);
    expectCode(
      () => registry.setDefault(factory.manifest.packageId, factory.manifest.version),
      'DEFAULT_POINTER_INVALID',
    );

    await registry.enable(factory.manifest.packageId, factory.manifest.version);
    const pointer = registry.setDefault(factory.manifest.packageId, factory.manifest.version);
    expect(pointer.packageId).toBe('factory.pig');
    expect(registry.getDefault('pig', 'pig.standard.v1')).toMatchObject({
      packageId: 'factory.pig',
      checksum: factory.checksum,
    });

    const fallback = buildTestPackage({
      manifest: {
        packageId: 'fallback.pig',
        role: 'FALLBACK_BASELINE',
        trust: 'PLATFORM_SIGNED',
      },
    });
    await registry.install(fallback);
    await registry.enable(fallback.manifest.packageId, fallback.manifest.version);
    expectCode(
      () => registry.setDefault(fallback.manifest.packageId, fallback.manifest.version),
      'DEFAULT_POINTER_INVALID',
    );
  });

  it('repoints to the factory default when the current default is uninstalled', async () => {
    const registry = StrategyRegistry.memory();
    const factory = factoryPackage();
    const user = userPackage();
    await registry.install(factory);
    await registry.enable(factory.manifest.packageId, factory.manifest.version);
    await registry.install(user);
    await registry.enable(user.manifest.packageId, user.manifest.version);
    registry.setDefault(user.manifest.packageId, user.manifest.version);

    await registry.uninstall(user.manifest.packageId, user.manifest.version);
    expect(registry.getDefault('pig', 'pig.standard.v1')).toMatchObject({
      packageId: 'factory.pig',
      version: factory.manifest.version,
    });
  });

  it('refuses to leave a default pointer dangling without a factory default', async () => {
    const registry = StrategyRegistry.memory();
    const user = userPackage();
    await registry.install(user);
    await registry.enable(user.manifest.packageId, user.manifest.version);
    registry.setDefault(user.manifest.packageId, user.manifest.version);

    await expectRejectsCode(
      registry.uninstall(user.manifest.packageId, user.manifest.version),
      'NO_DEFAULT_STRATEGY',
    );
  });
});

describe('profiles', () => {
  it('creates, lists, updates and deletes profile revisions', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);

    const first = registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'alice',
      parameters: { 'play.preferLowerRank': 2 },
    });
    expect(first.revision).toBe(1);
    expect(registry.listProfiles('alice')).toHaveLength(1);

    const second = registry.updateProfile(
      'alice',
      { parameters: { 'play.preferLowerRank': 4 } },
      1,
    );
    expect(second.revision).toBe(2);
    expect(second.parameters['play.preferLowerRank']).toBe(4);
    expect(registry.getProfile('alice', 2).paramsHash).toBe(second.paramsHash);

    expectCode(
      () => registry.updateProfile('alice', { parameters: {} }, 1),
      'PROFILE_REVISION_CONFLICT',
    );

    registry.deleteProfile('alice', 2);
    expect(registry.listProfiles('alice')).toHaveLength(1);
    expectCode(() => registry.getProfile('alice', 2), 'PROFILE_NOT_FOUND');
  });

  it('blocks deleting profiles used by the default pointer or an active lease', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    const profile = registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'alice',
    });
    registry.setDefault(
      pkg.manifest.packageId,
      pkg.manifest.version,
      `${profile.profileId}@${profile.revision}`,
    );
    expectCode(() => registry.deleteProfile('alice', 1), 'CONTENT_IN_USE');

    registry.setDefault(pkg.manifest.packageId, pkg.manifest.version);
    const lease = registry.acquireLease(
      {
        packageId: pkg.manifest.packageId,
        version: pkg.manifest.version,
        profileRevisionId: 'alice@1',
      },
      'match-1',
    );
    expectCode(() => registry.deleteProfile('alice', 1), 'CONTENT_IN_USE');
    registry.releaseLease(lease.leaseId);
    registry.deleteProfile('alice', 1);
    expect(registry.listProfiles('alice')).toHaveLength(0);
  });

  it('rejects profiles for retired packages and mismatched package references', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, { profileId: 'alice' });
    expectCode(
      () =>
        registry.setDefault(
          pkg.manifest.packageId,
          pkg.manifest.version,
          'other@1',
        ),
      'PROFILE_NOT_FOUND',
    );

    const other = userPackage('user.other');
    await registry.install(other);
    await registry.enable(other.manifest.packageId, other.manifest.version);
    expectCode(
      () =>
        registry.setDefault(
          other.manifest.packageId,
          other.manifest.version,
          'alice@1',
        ),
      'DEFAULT_POINTER_INVALID',
    );

    await registry.uninstall(pkg.manifest.packageId, pkg.manifest.version);
    expectCode(
      () => registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, { profileId: 'bob' }),
      'PACKAGE_STATE_INVALID',
    );
  });
});

describe('leases and purge', () => {
  it('keeps referenced content alive until every lease is released', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    const lease = registry.acquireLease(
      { packageId: pkg.manifest.packageId, version: pkg.manifest.version },
      'match-1',
    );
    expect(lease.binding.checksum).toBe(pkg.checksum);

    await registry.uninstall(pkg.manifest.packageId, pkg.manifest.version);
    await expectRejectsCode(
      registry.purge(pkg.manifest.packageId, pkg.manifest.version),
      'CONTENT_IN_USE',
    );

    registry.releaseLease(lease.leaseId);
    const purged = await registry.purge(pkg.manifest.packageId, pkg.manifest.version);
    expect(purged.state).toBe('PURGED');
    expect(registry.list()).toHaveLength(0);
    expectCode(() => registry.getPackage(pkg.checksum), 'PACKAGE_NOT_FOUND');
  });

  it('requires uninstall before purge and protects fallback baselines forever', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    await expectRejectsCode(
      registry.purge(pkg.manifest.packageId, pkg.manifest.version),
      'PACKAGE_STATE_INVALID',
    );

    const fallback = buildTestPackage({
      manifest: {
        packageId: 'fallback.pig',
        role: 'FALLBACK_BASELINE',
        trust: 'PLATFORM_SIGNED',
      },
    });
    await registry.install(fallback);
    await registry.enable(fallback.manifest.packageId, fallback.manifest.version);
    await expectRejectsCode(
      registry.uninstall(fallback.manifest.packageId, fallback.manifest.version),
      'PACKAGE_STATE_INVALID',
    );
    await expectRejectsCode(
      registry.purge(fallback.manifest.packageId, fallback.manifest.version),
      'PACKAGE_STATE_INVALID',
    );
  });

  it('rejects unknown leases and unknown packages', async () => {
    const registry = StrategyRegistry.memory();
    expectCode(() => registry.releaseLease('missing'), 'LEASE_NOT_FOUND');
    expectCode(() => registry.getPackage('sha256:missing'), 'PACKAGE_NOT_FOUND');
    expectCode(() => registry.getInstall('missing', '1.0.0'), 'PACKAGE_NOT_FOUND');
  });
});

describe('binding resolution', () => {
  it('resolves package and profile into an immutable binding', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    const profile = registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'alice',
      parameters: { 'play.preferLowerRank': 3 },
    });

    const resolved = registry.resolveBinding({
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
      profileRevisionId: `alice@${profile.revision}`,
    });
    expect(resolved.binding).toMatchObject({
      packageId: 'user.pig',
      version: pkg.manifest.version,
      checksum: pkg.checksum,
      profileRevisionId: 'alice@1',
      engineKind: 'DECLARATIVE',
      executionModel: 'PARAMETER_ADAPTER',
    });
    expect(resolved.binding.adapterVersion).toBe('1.0.0');
    expect(resolved.capability.executable).toBe(true);
    expect(resolved.binding.paramsHash).toBe(profile.paramsHash);
    expect(resolved.parameters['play.preferLowerRank']).toBe(3);
  });

  it('rejects disabled packages, checksum mismatches and foreign profiles', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    expectCode(
      () => registry.resolveBinding({ packageId: 'user.pig', version: pkg.manifest.version }),
      'PACKAGE_STATE_INVALID',
    );

    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    expectCode(
      () =>
        registry.resolveBinding({
          packageId: 'user.pig',
          version: pkg.manifest.version,
          checksum: `sha256:${'a'.repeat(64)}`,
        }),
      'PKG_CHECKSUM_MISMATCH',
    );

    const other = userPackage('user.other');
    await registry.install(other);
    await registry.enable(other.manifest.packageId, other.manifest.version);
    const otherProfile = registry.createProfile(other.manifest.packageId, other.manifest.version, {
      profileId: 'bob',
    });
    expectCode(
      () =>
        registry.resolveBinding({
          packageId: 'user.pig',
          version: pkg.manifest.version,
          profileRevisionId: `bob@${otherProfile.revision}`,
        }),
      'PROFILE_INVALID_PARAM',
    );
  });

  it('keeps unsupported packages VALIDATED but refuses to enable or bind them', async () => {
    const registry = StrategyRegistry.memory();
    const unsupported = buildTestPackage({
      manifest: { packageId: 'user.unsupported' },
      paramsSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...testParamsSchema.properties,
          'play.unsupportedKnob': { type: 'integer', minimum: 0, maximum: 5, default: 1 },
        },
      },
      defaults: {},
    });
    const installed = await registry.install(unsupported);
    expect(installed.state).toBe('VALIDATED');
    expect(
      installed.validationReport.items.find((item) => item.id === 'execution.capability')?.ok,
    ).toBe(false);

    await expectRejectsCode(
      registry.enable(unsupported.manifest.packageId, unsupported.manifest.version),
      'PACKAGE_UNSUPPORTED_EXECUTION',
    );
    expectCode(
      () =>
        registry.resolveBinding({
          packageId: unsupported.manifest.packageId,
          version: unsupported.manifest.version,
        }),
      'PACKAGE_STATE_INVALID',
    );
  });
});

describe('profile import and export', () => {
  it('round-trips an exported profile into another registry', async () => {
    const source = StrategyRegistry.memory();
    const pkg = userPackage();
    await source.install(pkg);
    await source.enable(pkg.manifest.packageId, pkg.manifest.version);
    source.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'alice',
      parameters: { 'play.dumpPenalty': 2 },
    });
    const exported = source.exportProfile('alice', 1);

    const target = StrategyRegistry.memory();
    await target.install(pkg);
    await target.enable(pkg.manifest.packageId, pkg.manifest.version);
    const imported = target.importProfile(exported);
    expect(imported.profileId).toBe('alice');
    expect(imported.revision).toBe(1);
    expect(imported.parameters['play.dumpPenalty']).toBe(2);
  });

  it('rejects tampered params hashes and mismatched package checksums', async () => {
    const registry = StrategyRegistry.memory();
    const pkg = userPackage();
    await registry.install(pkg);
    await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
    registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, { profileId: 'alice' });
    const exported = JSON.parse(registry.exportProfile('alice', 1)) as Record<string, unknown>;

    expectCode(
      () =>
        registry.importProfile(
          JSON.stringify({ ...exported, paramsHash: `sha256:${'0'.repeat(64)}` }),
        ),
      'PROFILE_INVALID_PARAM',
    );
    expectCode(
      () =>
        registry.importProfile(
          JSON.stringify({
            ...exported,
            packageRef: { ...(exported.packageRef as object), checksum: `sha256:${'1'.repeat(64)}` },
          }),
        ),
      'PKG_CHECKSUM_MISMATCH',
    );
  });
});

describe('persistence', () => {
  it('reloads installs, profiles, pointers and leases from disk', async () => {
    const root = await tempRoot();
    const pkg = userPackage();
    const first = await openStrategyRegistry(root);
    await first.install(pkg);
    await first.enable(pkg.manifest.packageId, pkg.manifest.version);
    const profile = first.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'alice',
      parameters: { 'play.preferLowerRank': 2 },
    });
    first.setDefault(
      pkg.manifest.packageId,
      pkg.manifest.version,
      `alice@${profile.revision}`,
    );
    const lease = first.acquireLease(
      { packageId: pkg.manifest.packageId, version: pkg.manifest.version },
      'match-1',
    );
    await first.persistNow();

    const reopened = await openStrategyRegistry(root);
    expect(reopened.list()).toHaveLength(1);
    expect(reopened.getInstall('user.pig', '1.0.0').state).toBe('ENABLED');
    expect(reopened.listProfiles('alice')).toHaveLength(1);
    expect(reopened.getDefault('pig', 'pig.standard.v1')).toMatchObject({
      profileRevisionId: 'alice@1',
    });
    expect(reopened.snapshotValue().leases).toHaveLength(1);
    expect(reopened.resolveBinding({
      packageId: 'user.pig',
      version: '1.0.0',
      profileRevisionId: 'alice@1',
    }).parameters['play.preferLowerRank']).toBe(2);

    reopened.releaseLease(lease.leaseId);
    await reopened.persistNow();
    const third = await openStrategyRegistry(root);
    expect(third.snapshotValue().leases).toHaveLength(0);
  });

  it('writes package contents to the content store and reloads them', async () => {
    const root = await tempRoot();
    const pkg = userPackage();
    const first = await openStrategyRegistry(root);
    await first.install(pkg);
    await first.enable(pkg.manifest.packageId, pkg.manifest.version);
    await first.persistNow();

    const storeEntries = await fs.readdir(path.join(root, 'store'));
    expect(storeEntries).toHaveLength(1);
    const reopened = await openStrategyRegistry(root);
    expect(reopened.getPackage(pkg.checksum).manifest.packageId).toBe('user.pig');
  });
});
