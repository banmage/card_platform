import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { StrategyRegistry } from '@card-platform/strategy-runtime';
import { readPackageFromDirectory } from '@card-platform/strategy-runtime/node';
import { MatchController } from '@card-platform/pig-domain';
import { createSessionFromResolvedStrategy } from '../src/index';

const FACTORY_PACKAGE = path.resolve('strategies/factory/builtin.pig.mvp-bias');
const SEED = '0123456789abcdef'.repeat(4);

async function openRegistryWithFactory() {
  const registry = StrategyRegistry.memory();
  const pkg = await readPackageFromDirectory(FACTORY_PACKAGE);
  await registry.install(pkg, { origin: 'BUILTIN' });
  await registry.enable(pkg.manifest.packageId, pkg.manifest.version);
  return { registry, pkg };
}

describe('strategy binding integration', () => {
  it('resolves a factory package, freezes the binding and completes five rounds', async () => {
    const { registry, pkg } = await openRegistryWithFactory();
    const profile = registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'integration',
      basePreset: 'cautious',
      parameters: { 'play.preferLowerRank': 3 },
    });
    const resolved = registry.resolveBinding({
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
      profileRevisionId: `integration@${profile.revision}`,
    });
    expect(resolved.binding.executionModel).toBe('PARAMETER_ADAPTER');
    expect(resolved.binding.profileRevisionId).toBe('integration@1');
    expect(resolved.binding.paramsHash).toBe(profile.paramsHash);
    expect(resolved.capability.executable).toBe(true);

    const session = await createSessionFromResolvedStrategy(resolved);
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 2,
      strategy: session,
    });
    const final = await match.automateMatch();

    expect(final.phase).toBe('MATCH_END');
    expect(final.rounds.length).toBeLessThanOrEqual(5);
    expect(final.deals).toHaveLength(final.rounds.length * 2);
    expect(
      final.wins.A >= 3 || final.wins.B >= 3 || final.rounds.length === 5,
    ).toBe(true);
    expect(final.matchResult).not.toBeNull();
  });

  it('reproduces the full match from the same seed and binding', async () => {
    const { registry, pkg } = await openRegistryWithFactory();
    const resolved = registry.resolveBinding({
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
    });
    const session = await createSessionFromResolvedStrategy(resolved);

    const first = await (await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 2,
      strategy: session,
    })).automateMatch();
    const second = await (await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 2,
      strategy: session,
    })).automateMatch();

    expect(second.rounds).toEqual(first.rounds);
    expect(second.deals).toEqual(first.deals);
    expect(second.matchResult).toEqual(first.matchResult);
  });

  it('does not affect an in-flight match when the package is disabled or uninstalled', async () => {
    const { registry, pkg } = await openRegistryWithFactory();
    const resolved = registry.resolveBinding({
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
    });
    const session = await createSessionFromResolvedStrategy(resolved);
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 2,
      strategy: session,
    });

    const lease = registry.acquireLease(
      { packageId: pkg.manifest.packageId, version: pkg.manifest.version },
      'match-in-flight',
    );
    await registry.disable(pkg.manifest.packageId, pkg.manifest.version);
    await registry.uninstall(pkg.manifest.packageId, pkg.manifest.version);
    await expect(
      registry.purge(pkg.manifest.packageId, pkg.manifest.version),
    ).rejects.toMatchObject({ code: 'CONTENT_IN_USE' });

    const final = await match.automateMatch();
    expect(final.phase).toBe('MATCH_END');
    expect(final.rounds.length).toBeLessThanOrEqual(5);
    expect(
      final.wins.A >= 3 || final.wins.B >= 3 || final.rounds.length === 5,
    ).toBe(true);

    registry.releaseLease(lease.leaseId);
    await registry.purge(pkg.manifest.packageId, pkg.manifest.version);
  });

  it('round-trips a profile while preserving paramsHash', async () => {
    const { registry, pkg } = await openRegistryWithFactory();
    registry.createProfile(pkg.manifest.packageId, pkg.manifest.version, {
      profileId: 'exported',
      parameters: { 'play.dumpPenalty': 3, 'light.sheep': 2 },
    });
    const exported = registry.exportProfile('exported', 1);

    const target = StrategyRegistry.memory();
    await target.install(pkg);
    await target.enable(pkg.manifest.packageId, pkg.manifest.version);
    const imported = target.importProfile(exported);

    expect(imported.paramsHash).toBe(registry.getProfile('exported', 1).paramsHash);
    expect(imported.parameters['play.dumpPenalty']).toBe(3);
    expect(imported.parameters['light.sheep']).toBe(2);
  });
});
