import { describe, expect, it } from 'vitest';
import { HEART_A, PIG, SHEEP, TRANSFORMER } from '@card-platform/pig-domain';
import {
  ORIGINAL_STRATEGY_SYSTEM_ID,
  StrategySystemStore,
  appendStrategyVersion,
  compileStrategyPolicyBias,
  createOriginalStrategySystem,
  createSessionForStrategyVersion,
  createTrainedStrategySystem,
  deleteStrategyPolicy,
  latestStrategyVersion,
  updateStrategyPolicy,
  type StrategySystem,
} from '../src/strategySystem';

function original(): StrategySystem {
  return createOriginalStrategySystem('2026-01-01T00:00:00.000Z');
}

describe('versioned strategy systems', () => {
  it('merges original lighting and play policies into one neutral O system', () => {
    const system = original();
    const version = latestStrategyVersion(system);

    expect(system.id).toBe(ORIGINAL_STRATEGY_SYSTEM_ID);
    expect(system.name).toContain('O 系统');
    expect(version.version).toBe(1);
    expect(version.baseImplementation).toBe('v15-core');
    expect(version.source.kind).toBe('ORIGINAL');

    const phases = new Set(version.policies.map((policy) => policy.phase));
    expect(phases.has('LIGHTING')).toBe(true);
    expect(phases.has('PLAY')).toBe(true);
    expect(version.policies.some((policy) => (policy.phase as string) === 'SIGNAL')).toBe(false);

    const ids = version.policies.map((policy) => policy.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const policy of version.policies) {
      expect(policy.description.length).toBeGreaterThan(8);
      expect(policy.createdAt).toBe('2026-01-01T00:00:00.000Z');
    }

    expect(version.signalTrust.map((binding) => binding.signalId)).toEqual([
      'S-01',
      'S-02',
      'S-13',
      'S-25',
    ]);
    expect(version.signalTrust.every((binding) => binding.weight === 0)).toBe(true);

    const bias = compileStrategyPolicyBias(version);
    expect(bias.lightingBias[PIG] ?? 0).toBe(0);
    expect(bias.lightingBias[HEART_A] ?? 0).toBe(0);
    expect(bias.playBias).toEqual({
      preserveKeyCards: 0,
      preferLowerRank: 0,
      dumpPenalty: 0,
    });
  });

  it('edits a policy into a new version without mutating the mounted version', () => {
    const first = original();
    const next = updateStrategyPolicy(first, 1, 'light.pig', { effect: {
      kind: 'LIGHTING_BIAS',
      card: PIG,
      weight: 2,
    } });

    expect(first.versions).toHaveLength(1);
    expect(next.versions).toHaveLength(2);
    const v1 = latestStrategyVersion(first);
    const v2 = latestStrategyVersion(next);
    expect(v1.version).toBe(1);
    expect(v2.version).toBe(2);
    expect(v2.source.derivedFromVersion).toBe(1);
    expect(compileStrategyPolicyBias(v1).lightingBias[PIG] ?? 0).toBe(0);
    expect(compileStrategyPolicyBias(v2).lightingBias[PIG]).toBe(2);
    expect(v2.policies.find((policy) => policy.id === 'light.pig')?.description).toBe(
      v1.policies.find((policy) => policy.id === 'light.pig')?.description,
    );
  });

  it('deletes and disables policies while preserving the remaining entries', () => {
    const first = original();
    const withoutSheep = deleteStrategyPolicy(first, 1, 'light.sheep');
    expect(
      latestStrategyVersion(withoutSheep).policies.some((policy) => policy.id === 'light.sheep'),
    ).toBe(false);

    const disabled = updateStrategyPolicy(withoutSheep, 2, 'light.pig', {
      enabled: false,
      effect: { kind: 'LIGHTING_BIAS', card: PIG, weight: 4 },
    });
    expect(compileStrategyPolicyBias(latestStrategyVersion(disabled)).lightingBias[PIG] ?? 0).toBe(0);
  });

  it('rejects duplicate ids, unsupported phase/effect pairs and out-of-range weights', () => {
    const system = original();
    expect(() =>
      appendStrategyVersion(system, {
        label: 'bad',
        description: 'bad',
        baseImplementation: 'v15-core',
        source: { kind: 'MANUAL' },
        policies: [
          {
            id: 'light.pig',
            name: 'dup',
            description: 'duplicate id',
            phase: 'LIGHTING',
            effect: { kind: 'LIGHTING_BIAS', card: PIG, weight: 0 },
          },
          {
            id: 'light.pig',
            name: 'dup2',
            description: 'duplicate id',
            phase: 'LIGHTING',
            effect: { kind: 'LIGHTING_BIAS', card: SHEEP, weight: 0 },
          },
        ],
      }),
    ).toThrow(/Duplicate policy id/);

    expect(() =>
      appendStrategyVersion(system, {
        label: 'bad',
        description: 'bad',
        baseImplementation: 'v15-core',
        source: { kind: 'MANUAL' },
        policies: [
          {
            id: 'play.bad-phase',
            name: 'bad',
            description: 'wrong phase',
            phase: 'LIGHTING',
            effect: { kind: 'PLAY_BIAS', key: 'preserveKeyCards', weight: 1 },
          },
        ],
      }),
    ).toThrow(/PLAY phase/);

    expect(() =>
      appendStrategyVersion(system, {
        label: 'bad',
        description: 'bad',
        baseImplementation: 'v15-core',
        source: { kind: 'MANUAL' },
        policies: [
          {
            id: 'light.too-strong',
            name: 'bad',
            description: 'too strong',
            phase: 'LIGHTING',
            effect: { kind: 'LIGHTING_BIAS', card: TRANSFORMER, weight: 9 },
          },
        ],
      }),
    ).toThrow(/between 0 and 5/);
  });

  it('round-trips through JSON and protects the original system and version 1', () => {
    const store = StrategySystemStore.withOriginal();
    store.create({
      id: 'manual.demo',
      name: '练习系统',
      description: '手工创建的可挂载系统。',
      version: {
        label: '初始版本',
        description: '使用 v15-core 与中性策略。',
        baseImplementation: 'v15-core',
        source: { kind: 'MANUAL' },
        policies: [],
      },
    });
    store.addPolicy('manual.demo', 1, {
      id: 'light.pig',
      name: '亮猪',
      description: '在基线判断之外提高亮猪倾向。',
      phase: 'LIGHTING',
      effect: { kind: 'LIGHTING_BIAS', card: PIG, weight: 0 },
    });
    store.updatePolicy('manual.demo', 2, 'light.pig', {
      effect: { kind: 'LIGHTING_BIAS', card: PIG, weight: 1 },
    });

    const restored = StrategySystemStore.fromJson(store.toJson());
    expect(restored.list().map((system) => system.id)).toContain('manual.demo');
    expect(latestStrategyVersion(restored.require('manual.demo')).version).toBe(3);
    expect(restored.require(ORIGINAL_STRATEGY_SYSTEM_ID).versions).toHaveLength(1);

    expect(() => restored.delete(ORIGINAL_STRATEGY_SYSTEM_ID)).toThrow(/cannot be deleted/);
    expect(() => restored.deleteVersion(ORIGINAL_STRATEGY_SYSTEM_ID, 1)).toThrow(
      /baseline and cannot be deleted/,
    );
    expect(() => restored.deleteVersion('manual.demo', 1)).toThrow(
      /baseline and cannot be deleted/,
    );
  });

  it('records training provenance and the adopted base implementation', () => {
    const system = createTrainedStrategySystem({
      systemId: 'trained.demo',
      systemName: '训练系统 demo',
      systemDescription: '由单副训练保存。',
      versionLabel: '训练结果 1',
      versionDescription: '采用 v15-core，A 系统配对占优。',
      baseImplementation: 'v15-core',
      source: {
        kind: 'TRAINED',
        trainingJobId: 'web:demo',
        suiteSeed: 'demo',
        deals: 20,
        systemA: 'v15-core',
        systemB: 'baseline',
        adoptedSystem: 'A',
        deltaDealMean: 12.5,
        bootstrapLower: 3.2,
        bootstrapUpper: 21.8,
      },
    });
    const version = latestStrategyVersion(system);
    expect(version.baseImplementation).toBe('v15-core');
    expect(version.source).toMatchObject({
      kind: 'TRAINED',
      suiteSeed: 'demo',
      deals: 20,
      adoptedSystem: 'A',
      deltaDealMean: 12.5,
    });
    expect(version.configHash).toMatch(/^sha256:/);
  });

  it('creates independent sessions from a system version', async () => {
    const system = updateStrategyPolicy(original(), 1, 'light.transformer', {
      effect: { kind: 'LIGHTING_BIAS', card: TRANSFORMER, weight: 1 },
    });
    const version = latestStrategyVersion(system);
    const first = await createSessionForStrategyVersion(system, version);
    const second = await createSessionForStrategyVersion(system, version);

    expect(first).not.toBe(second);
    expect(first.strategyId).toContain(ORIGINAL_STRATEGY_SYSTEM_ID);
    expect(first.extension?.lightingBias[TRANSFORMER]).toBe(1);
    expect(first.configurationHash).toMatch(/^[\da-f]{64}$/);
  });
});
