import { describe, expect, it } from 'vitest';
import { encodeCard, type CardCode, type PlayDecisionContext, type Seat } from '@card-platform/pig-domain';
import {
  DEFAULT_SIGNAL_IMPLEMENTATION_REGISTRY,
  ORIGINAL_SIGNAL_SYSTEM_ID,
  ORIGINAL_STRATEGY_SYSTEM_ID,
  SignalSystemStore,
  StrategySystemStore,
  addSignalTrust,
  compileSignalRuntime,
  compileSignalTrust,
  createMountSnapshot,
  createOriginalSignalSystem,
  createOriginalStrategySystem,
  createSessionForMountedVersions,
  createSignalSystem,
  createStrategySystem,
  latestSignalVersion,
  latestStrategyVersion,
  migrateSignalSplit,
  type PlaySignalSystem,
  type SignalImplementationRegistry,
  type SignalSystem,
  type StrategySystem,
} from '../src';

const C = encodeCard;
const NOW = '2026-01-01T00:00:00.000Z';

function originalSignal(): SignalSystem {
  return createOriginalSignalSystem(NOW);
}

function originalStrategy(): StrategySystem {
  return createOriginalStrategySystem(NOW);
}

function signalSystemWith(
  id: string,
  implementationId: string,
  hintMode: 'NONE' | 'PUBLIC_HINTS',
  signalIds: readonly string[],
): SignalSystem {
  return createSignalSystem({
    id,
    name: `信号 ${id}`,
    description: '测试信号系统。',
    createdAt: NOW,
    version: {
      label: '初始版本',
      description: '测试用信号定义。',
      hintMode,
      signals: signalIds.map((signalId, index) => ({
        id: signalId,
        name: `信号 ${signalId}`,
        description: '只读取公开信息。',
        implementationId,
        direction: 'BOTH',
        publicBasis: '公开出牌。',
        defaultConfidence: 0.5,
        revokeCondition: '与公开牌实冲突时撤销。',
        expiresInTricks: 2 + index,
        enabled: true,
      })),
      parameters: { confidenceScale: 1 },
      source: { kind: 'MANUAL' },
      createdAt: NOW,
    },
  });
}

function strategySystemWithTrust(
  id: string,
  baseImplementation: 'baseline' | 'v15-core',
  trust: readonly { signalId: string; weight: number }[],
): StrategySystem {
  return createStrategySystem({
    id,
    name: `策略 ${id}`,
    description: '测试策略系统。',
    createdAt: NOW,
    version: {
      label: '初始版本',
      description: '测试用策略。',
      baseImplementation,
      policies: [],
      signalTrust: trust,
      source: { kind: 'MANUAL' },
      createdAt: NOW,
    },
  });
}

function context(overrides: Partial<PlayDecisionContext> & {
  readonly seat: Seat;
  readonly hand: readonly CardCode[];
  readonly legalCards: readonly CardCode[];
}): PlayDecisionContext {
  return {
    currentTrick: [],
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [],
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 1,
    firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    playedCards: [],
    handCounts: { S: 13, E: 13, N: 13, W: 13 },
    leaderSeat: 'S',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    ...overrides,
  };
}

function fakeRuntime(preferred: CardCode): PlaySignalSystem {
  return {
    id: 'fake',
    version: '1',
    description: '测试信号实现。',
    hints: () => [{
      signalId: 'S-99',
      confidence: 1,
      publicBasis: '测试公开依据。',
      cardBias: { [preferred]: 1 },
    }],
    annotate: (ctx) => [{
      signalId: 'S-99',
      sender: ctx.seat,
      trickNumber: ctx.trickNumber ?? 1,
      publicBasis: '测试公开依据。',
      confidence: 1,
      cardBias: {},
      status: 'ACTIVE',
    }],
  };
}

function registryWith(runtime: PlaySignalSystem): SignalImplementationRegistry {
  return {
    resolve(implementationId) {
      if (implementationId === 'fake.signals') return runtime;
      return DEFAULT_SIGNAL_IMPLEMENTATION_REGISTRY.resolve(implementationId);
    },
  };
}

describe('strategy v2 signal trust', () => {
  it('stores trust in the strategy version, not as a policy', () => {
    const first = originalStrategy();
    const next = addSignalTrust(first, 1, { signalId: 'S-99', weight: 4 });
    const v2 = latestStrategyVersion(next);

    expect(latestStrategyVersion(first).signalTrust).toHaveLength(4);
    expect(v2.signalTrust).toContainEqual({ signalId: 'S-99', weight: 4 });
    expect(compileSignalTrust(v2)['S-99']).toBe(4);
    expect(v2.policies.every((policy) => (policy.phase as string) !== 'SIGNAL')).toBe(true);
    expect(v2.configHash).not.toBe(latestStrategyVersion(first).configHash);
  });
});

describe('signal runtime compilation', () => {
  it('drops unknown and disabled trust ids and suppresses hints in NONE mode', () => {
    const signal = signalSystemWith('s.mode.none', 'fake.signals', 'NONE', ['S-99', 'S-100']);
    const version = latestSignalVersion(signal);
    const strategy = strategySystemWithTrust('s.mode.none.strategy', 'baseline', [
      { signalId: 'S-99', weight: 3 },
      { signalId: 'S-UNKNOWN', weight: 2 },
    ]);
    const strategyVersion = latestStrategyVersion(strategy);
    const mounted = compileSignalRuntime(signal.id, version, strategyVersion, {
      registry: registryWith(fakeRuntime(C('♠', 4))),
    });

    expect(mounted.effectiveTrust).toEqual({ 'S-99': 3 });
    expect(mounted.warnings.some((warning) => warning.code === 'UNKNOWN_SIGNAL')).toBe(true);
    expect(mounted.hintMode).toBe('NONE');
    expect(mounted.runtime.hints(context({ seat: 'S', hand: [C('♠', 4)], legalCards: [C('♠', 4)] }))).toEqual([]);
    expect(mounted.degraded).toBe(false);
  });

  it('only exposes trusted, enabled hints in PUBLIC_HINTS mode', () => {
    const signal = signalSystemWith('s.mode.public', 'fake.signals', 'PUBLIC_HINTS', ['S-99']);
    const strategy = strategySystemWithTrust('s.mode.public.strategy', 'baseline', [
      { signalId: 'S-99', weight: 5 },
    ]);
    const mounted = compileSignalRuntime(
      signal.id,
      latestSignalVersion(signal),
      latestStrategyVersion(strategy),
      { registry: registryWith(fakeRuntime(C('♠', 4))) },
    );
    const hints = mounted.runtime.hints(
      context({ seat: 'S', hand: [C('♠', 4)], legalCards: [C('♠', 4)] }),
    );

    expect(hints.map((hint) => hint.signalId)).toEqual(['S-99']);

    const zeroTrust = strategySystemWithTrust('s.mode.public.zero', 'baseline', [
      { signalId: 'S-99', weight: 0 },
    ]);
    const mountedZero = compileSignalRuntime(
      signal.id,
      latestSignalVersion(signal),
      latestStrategyVersion(zeroTrust),
      { registry: registryWith(fakeRuntime(C('♠', 4))) },
    );
    expect(
      mountedZero.runtime.hints(
        context({ seat: 'S', hand: [C('♠', 4)], legalCards: [C('♠', 4)] }),
      ),
    ).toEqual([]);
  });

  it('throws on explicit missing implementations and degrades inherited mounts', () => {
    const signal = signalSystemWith('s.missing.impl', 'missing.impl', 'NONE', ['S-99']);
    const strategy = strategySystemWithTrust('s.missing.impl.strategy', 'baseline', [
      { signalId: 'S-99', weight: 1 },
    ]);
    const args = [
      signal.id,
      latestSignalVersion(signal),
      latestStrategyVersion(strategy),
    ] as const;

    expect(() => compileSignalRuntime(...args, { mode: 'EXPLICIT' })).toThrow(
      /not registered/,
    );
    const inherited = compileSignalRuntime(...args, { mode: 'INHERITED' });
    expect(inherited.degraded).toBe(true);
    expect(
      inherited.runtime.hints(
        context({ seat: 'S', hand: [C('♠', 4)], legalCards: [C('♠', 4)] }),
      ),
    ).toEqual([]);
    expect(
      inherited.runtime.annotate(
        context({ seat: 'S', hand: [C('♠', 4)], legalCards: [C('♠', 4)] }),
        { card: C('♠', 4), reason: 'test' },
      ),
    ).toEqual([]);
    expect(inherited.warnings.some((warning) => warning.code === 'MISSING_IMPLEMENTATION')).toBe(
      true,
    );
  });

  it('mounts strategy and signal versions into a frozen snapshot and session', async () => {
    const signal = signalSystemWith('s.session', 'fake.signals', 'PUBLIC_HINTS', ['S-99']);
    const strategy = strategySystemWithTrust('s.session.strategy', 'baseline', [
      { signalId: 'S-99', weight: 5 },
    ]);
    const bundle = await createSessionForMountedVersions(
      strategy,
      latestStrategyVersion(strategy),
      signal,
      latestSignalVersion(signal),
      { registry: registryWith(fakeRuntime(C('♠', 4))), mode: 'EXPLICIT', frozenAt: NOW },
    );

    expect(bundle.snapshot.strategySystemId).toBe('s.session.strategy');
    expect(bundle.snapshot.signalSystemId).toBe('s.session');
    expect(bundle.snapshot.hintMode).toBe('PUBLIC_HINTS');
    expect(bundle.snapshot.effectiveTrust).toEqual({ 'S-99': 5 });
    expect(bundle.snapshot.frozenAt).toBe(NOW);
    expect(bundle.snapshot.configurationHash).toMatch(/^sha256:/);
    expect(bundle.session.signalHintMode).toBe('PUBLIC_HINTS');
    expect(bundle.session.signalConfigHash).toBe(latestSignalVersion(signal).configHash);

    const hand = [C('♠', 3), C('♠', 4)];
    const ctx = context({ seat: 'S', hand, legalCards: hand });
    expect(bundle.session.choosePlay(ctx).card).toBe(C('♠', 4));

    const suppressed = await createSessionForMountedVersions(
      strategy,
      latestStrategyVersion(strategy),
      signalSystemWith('s.session.none', 'fake.signals', 'NONE', ['S-99']),
      latestSignalVersion(signalSystemWith('s.session.none', 'fake.signals', 'NONE', ['S-99'])),
      { registry: registryWith(fakeRuntime(C('♠', 4))) },
    );
    expect(suppressed.session.choosePlay(ctx).card).toBe(C('♠', 3));
  });

  it('freezes a deterministic configuration hash across both systems', () => {
    const signal = originalSignal();
    const strategy = originalStrategy();
    const base = {
      strategySystemId: strategy.id,
      strategyVersion: 1,
      strategyConfigHash: latestStrategyVersion(strategy).configHash,
      signalSystemId: signal.id,
      signalVersion: 1,
      signalConfigHash: latestSignalVersion(signal).configHash,
      hintMode: 'NONE' as const,
      effectiveTrust: { 'S-01': 0 },
      frozenAt: NOW,
    };
    const left = createMountSnapshot(base);
    const right = createMountSnapshot({ ...base, frozenAt: '2030-01-01T00:00:00.000Z' });
    expect(left.configurationHash).toBe(right.configurationHash);

    const trusted = createMountSnapshot({ ...base, effectiveTrust: { 'S-01': 3 } });
    expect(trusted.configurationHash).not.toBe(left.configurationHash);
  });
});

describe('v1 signal split migration', () => {
  function readV1(): string {
    return JSON.stringify({
      schemaVersion: 1,
      systems: [{
        schemaVersion: 1,
        id: ORIGINAL_STRATEGY_SYSTEM_ID,
        name: 'O 系统（原始）',
        description: '旧版本。',
        createdAt: NOW,
        updatedAt: NOW,
        versions: [{
          schemaVersion: 1,
          version: 1,
          label: '原始版本',
          description: '旧版本。',
          baseImplementation: 'v15-core',
          policies: [
            {
              id: 'light.pig',
              name: '亮猪条件',
              description: '旧亮牌策略。',
              phase: 'LIGHTING',
              enabled: true,
              effect: { kind: 'LIGHTING_BIAS', card: C('♠', 12), weight: 0 },
              createdAt: NOW,
              updatedAt: NOW,
            },
            {
              id: 'signal.native',
              name: '公开信号提示',
              description: '旧信号策略。',
              phase: 'SIGNAL',
              enabled: true,
              effect: { kind: 'SIGNAL_BIAS', signalId: 'S-02', weight: 3 },
              createdAt: NOW,
              updatedAt: NOW,
            },
          ],
          source: { kind: 'ORIGINAL' },
          createdAt: NOW,
          configHash: 'sha256:old',
        }],
      }],
    });
  }

  it('extracts SIGNAL policies into signalTrust and keeps lighting/play policies', () => {
    const raw = readV1();
    const result = migrateSignalSplit({ strategySystemsRaw: raw, now: NOW });
    expect(result.migrated).toBe(true);

    const strategyStore = StrategySystemStore.fromJson(result.strategySystemsJson);
    const strategyVersion = latestStrategyVersion(
      strategyStore.require(ORIGINAL_STRATEGY_SYSTEM_ID),
    );
    expect(strategyVersion.policies.map((policy) => policy.id)).toEqual(['light.pig']);
    expect(strategyVersion.signalTrust).toContainEqual({ signalId: 'S-02', weight: 3 });
    expect(strategyVersion.schemaVersion).toBe(2);
    expect(strategyVersion.configHash).not.toBe('sha256:old');

    const signalStore = SignalSystemStore.fromJson(result.signalSystemsJson);
    const signalVersion = latestSignalVersion(
      signalStore.require(ORIGINAL_SIGNAL_SYSTEM_ID),
    );
    const ids = signalVersion.signals.map((signal) => signal.id);
    expect(ids).toEqual(expect.arrayContaining(['S-01', 'S-02', 'S-13', 'S-25']));
    expect(signalVersion.hintMode).toBe('NONE');
    expect(result.warnings).toEqual([]);

    // Old data is never rewritten in place.
    expect(JSON.parse(raw).schemaVersion).toBe(1);
  });

  it('is idempotent once the store is already v2', () => {
    const first = migrateSignalSplit({ strategySystemsRaw: readV1(), now: NOW });
    const second = migrateSignalSplit({
      strategySystemsRaw: first.strategySystemsJson,
      signalSystemsRaw: first.signalSystemsJson,
      now: NOW,
    });
    expect(second.migrated).toBe(false);
    expect(second.strategySystemsJson).toBe(first.strategySystemsJson);
    expect(second.signalSystemsJson).toBe(first.signalSystemsJson);
  });

  it('clamps weights and warns instead of failing the migration', () => {
    const parsed = JSON.parse(readV1());
    parsed.systems[0].versions[0].policies[1].effect.weight = 9;
    const result = migrateSignalSplit({
      strategySystemsRaw: JSON.stringify(parsed),
      now: NOW,
    });
    expect(result.warnings.some((warning) => warning.code === 'WEIGHT_CLAMPED')).toBe(true);
    const store = StrategySystemStore.fromJson(result.strategySystemsJson);
    expect(
      latestStrategyVersion(store.require(ORIGINAL_STRATEGY_SYSTEM_ID)).signalTrust,
    ).toContainEqual({ signalId: 'S-02', weight: 5 });
  });

  it('falls back to both original anchors when old data is corrupt', () => {
    const result = migrateSignalSplit({ strategySystemsRaw: '{not json', now: NOW });
    expect(result.warnings[0]?.code).toBe('INVALID_STORE');
    const strategyStore = StrategySystemStore.fromJson(result.strategySystemsJson);
    expect(strategyStore.require(ORIGINAL_STRATEGY_SYSTEM_ID).versions).toHaveLength(1);
    const signalStore = SignalSystemStore.fromJson(result.signalSystemsJson);
    expect(signalStore.require(ORIGINAL_SIGNAL_SYSTEM_ID).versions).toHaveLength(1);
  });
});
