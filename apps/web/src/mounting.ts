import type { ResolvedStrategy } from '@card-platform/strategy-runtime';
import {
  canonicalJson,
  sha256Checksum,
  type JsonValue,
} from '@card-platform/strategy-runtime';
import {
  DEFAULT_V2_PACKAGE,
  ORIGINAL_SIGNAL_SYSTEM_ID,
  ORIGINAL_STRATEGY_SYSTEM_ID,
  V15_SIGNAL_SYSTEM,
  compileSignalRuntime,
  computeSignalVersionConfigHash,
  computeStrategyVersionConfigHash,
  createMountSnapshot,
  createStrategySession,
  createV15CoreSession,
  createV2CoreSession,
  latestStrategyVersion,
  profileFromResolvedStrategy,
  toStrategyExtensionProfile,
  type MountSnapshot,
  type MountedSignalRuntime,
  type SignalMountWarning,
  type SignalSystem,
  type SignalSystemVersion,
  type StrategyExtensionProfile,
  type StrategyImplementation,
  type StrategySession,
  type StrategySystem,
  type StrategySystemVersion,
} from '@card-platform/pig-strategy';
import { getStrategySystemStore, resolveStrategySystemVersion } from './strategySystems';
import { getSignalSystemStore, resolveSignalSystemVersion } from './signalSystems';

/** Pseudo signal system used for the explicit "do not mount a signal system" choice. */
export const NO_SIGNAL_SYSTEM_ID = 'none';
export const NO_SIGNAL_VERSION = 1;

const NO_SIGNAL_CONFIG_HASH = sha256Checksum(
  canonicalJson({
    systemId: NO_SIGNAL_SYSTEM_ID,
    version: NO_SIGNAL_VERSION,
    hintMode: 'NONE',
    signals: [],
    parameters: {},
  } as unknown as JsonValue),
);

const NO_SIGNAL_VERSION_OBJECT: SignalSystemVersion = Object.freeze({
  schemaVersion: 1,
  version: NO_SIGNAL_VERSION,
  label: '不挂载信号',
  description: '该队伍不挂载信号系统，不产生信号日志，也不使用信号提示。',
  hintMode: 'NONE',
  signals: Object.freeze([]),
  parameters: Object.freeze({}),
  source: Object.freeze({ kind: 'ORIGINAL' }),
  createdAt: '1970-01-01T00:00:00.000Z',
  configHash: NO_SIGNAL_CONFIG_HASH,
});

export type WebStrategyRuntime = StrategyImplementation | 'v2-core';

/** Web-only V2 runtime identity; never persisted as a stored baseImplementation. */
export interface DecisionPackageIdentity {
  readonly id: string;
  readonly version: string;
  readonly hash: string;
}

export interface ResolvedStrategyMount {
  readonly kind: 'inherit' | 'builtin' | 'system';
  readonly strategySystemId: string;
  readonly strategyVersion: number;
  readonly strategyConfigHash: string;
  /**
   * Persisted/fallback base implementation. For `builtin:v2-core` this stays
   * `v15-core`, the frozen fallback used when V2 degrades.
   */
  readonly implementation: StrategyImplementation;
  /** Concrete runtime used when creating sessions. */
  readonly runtime: WebStrategyRuntime;
  /** Present only for the V2 decision package mount. */
  readonly decisionPackage?: DecisionPackageIdentity;
  readonly profile: StrategyExtensionProfile | null;
  /** Version shape used only for signal-trust compatibility checks. */
  readonly trustVersion: StrategySystemVersion;
  /**
   * Concrete persisted version for hash verification. Synthetic mount choices
   * (`inherit` fallback and built-ins) leave this null because their hash is
   * derived from the implementation instead of a stored version.
   */
  readonly storedVersion: StrategySystemVersion | null;
}

export interface ResolvedSignalMount {
  readonly systemId: string;
  readonly systemName: string;
  readonly version: SignalSystemVersion;
  readonly explicit: boolean;
}

export interface TeamMountPreview {
  readonly strategy: ResolvedStrategyMount;
  readonly signal: ResolvedSignalMount;
  readonly mountedSignal: MountedSignalRuntime | null;
  readonly snapshot: MountSnapshot | null;
  readonly warnings: readonly SignalMountWarning[];
  readonly error: string;
}

export interface TeamMountedSession {
  readonly session: StrategySession;
  readonly preview: TeamMountPreview;
}

function builtinHash(implementation: StrategyImplementation): string {
  return sha256Checksum(
    canonicalJson({ kind: 'builtin', implementation } as unknown as JsonValue),
  );
}

function trustVersionFor(
  base: StrategySystemVersion,
  profile: StrategyExtensionProfile | null,
): StrategySystemVersion {
  if (!profile) return base;
  return {
    ...base,
    signalTrust: Object.freeze(
      Object.entries(profile.signalBias).map(([signalId, weight]) => ({
        signalId,
        weight: weight ?? 0,
      })),
    ),
  };
}

/** Resolves a team strategy selector. `inherit` keeps the pre-existing binding path. */
export function resolveStrategyMount(
  choice: string,
  activeBinding: ResolvedStrategy | null,
  fallbackImplementation: StrategyImplementation,
): ResolvedStrategyMount {
  const originalVersion = latestStrategyVersion(
    getStrategySystemStore().require(ORIGINAL_STRATEGY_SYSTEM_ID),
  );
  if (choice === 'inherit') {
    if (activeBinding) {
      const profile = profileFromResolvedStrategy(activeBinding);
      return {
        kind: 'inherit',
        strategySystemId: activeBinding.binding.packageId,
        strategyVersion: activeBinding.profile?.revision ?? 1,
        strategyConfigHash: activeBinding.binding.paramsHash,
        implementation: 'baseline',
        runtime: 'baseline',
        profile,
        trustVersion: trustVersionFor(originalVersion, profile),
        storedVersion: null,
      };
    }
    return {
      kind: 'inherit',
      strategySystemId: `builtin:${fallbackImplementation}`,
      strategyVersion: 1,
      strategyConfigHash: builtinHash(fallbackImplementation),
      implementation: fallbackImplementation,
      runtime: fallbackImplementation,
      profile: null,
      trustVersion: originalVersion,
      storedVersion: null,
    };
  }
  if (choice === 'builtin:v2-core') {
    return {
      kind: 'builtin',
      strategySystemId: 'builtin:v2-core',
      strategyVersion: 1,
      strategyConfigHash: DEFAULT_V2_PACKAGE.hash,
      // Frozen V1.5.1 fallback remains the persisted base implementation.
      implementation: 'v15-core',
      runtime: 'v2-core',
      decisionPackage: {
        id: DEFAULT_V2_PACKAGE.systemId,
        version: DEFAULT_V2_PACKAGE.version,
        hash: DEFAULT_V2_PACKAGE.hash,
      },
      profile: null,
      trustVersion: originalVersion,
      storedVersion: null,
    };
  }
  if (choice === 'builtin:v15-core' || choice === 'builtin:baseline') {
    const implementation = choice.slice('builtin:'.length) as StrategyImplementation;
    return {
      kind: 'builtin',
      strategySystemId: `builtin:${implementation}`,
      strategyVersion: 1,
      strategyConfigHash: builtinHash(implementation),
      implementation,
      runtime: implementation,
      profile: null,
      trustVersion: originalVersion,
      storedVersion: null,
    };
  }
  const match = /^system:(.+)@(\d+)$/.exec(choice);
  if (!match) throw new RangeError(`无法识别的策略挂载：${choice}`);
  const { system, version } = resolveStrategySystemVersion(
    match[1]!,
    Number(match[2]),
  );
  return {
    kind: 'system',
    strategySystemId: system.id,
    strategyVersion: version.version,
    strategyConfigHash: version.configHash,
    implementation: version.baseImplementation,
    runtime: version.baseImplementation,
    profile: toStrategyExtensionProfile(system, version),
    trustVersion: version,
    storedVersion: version,
  };
}

/** Resolves a team signal selector. `inherit` pins the built-in original version. */
export function resolveSignalMount(choice: string): ResolvedSignalMount {
  if (choice === 'none') {
    return {
      systemId: NO_SIGNAL_SYSTEM_ID,
      systemName: '不挂载信号',
      version: NO_SIGNAL_VERSION_OBJECT,
      explicit: false,
    };
  }
  if (choice === 'inherit') {
    const system = getSignalSystemStore().require(ORIGINAL_SIGNAL_SYSTEM_ID);
    // The inherited anchor is always the built-in v1, never a later edit.
    const version = system.versions.find((item) => item.version === 1);
    if (!version) throw new RangeError('内置信号系统缺少 v1 锚点');
    return {
      systemId: system.id,
      systemName: system.name,
      version,
      explicit: false,
    };
  }
  const match = /^signal:(.+)@(\d+)$/.exec(choice);
  if (!match) throw new RangeError(`无法识别的信号挂载：${choice}`);
  const { system, version } = resolveSignalSystemVersion(match[1]!, Number(match[2]));
  return {
    systemId: system.id,
    systemName: system.name,
    version,
    explicit: true,
  };
}

/**
 * Recomputes the persisted hashes so tampered or stale data is visible instead
 * of being silently mounted. Synthetic mounts have no stored version to check.
 */
function verifyMountHashes(
  strategy: ResolvedStrategyMount,
  signal: ResolvedSignalMount,
): readonly SignalMountWarning[] {
  const warnings: SignalMountWarning[] = [];
  const storedStrategy = strategy.storedVersion;
  if (storedStrategy) {
    const recomputed = computeStrategyVersionConfigHash(
      strategy.strategySystemId,
      storedStrategy.version,
      storedStrategy.baseImplementation,
      storedStrategy.policies,
      storedStrategy.signalTrust,
    );
    if (recomputed !== storedStrategy.configHash) {
      warnings.push({
        code: 'CONFIG_HASH_MISMATCH',
        message: `策略系统 ${strategy.strategySystemId} v${storedStrategy.version} 的配置哈希与内容不一致`,
      });
    }
  }
  if (signal.systemId !== NO_SIGNAL_SYSTEM_ID) {
    const version = signal.version;
    const recomputed = computeSignalVersionConfigHash(
      signal.systemId,
      version.version,
      version.hintMode,
      version.signals,
      version.parameters,
    );
    if (recomputed !== version.configHash) {
      warnings.push({
        code: 'CONFIG_HASH_MISMATCH',
        message: `信号系统 ${signal.systemId} v${version.version} 的配置哈希与内容不一致`,
      });
    }
  }
  return warnings;
}

/**
 * Compiles a team pairing without creating a session. The UI uses this to show
 * log/impact badges, warnings and whether a missing implementation blocks start.
 */
export function previewTeamMount(
  strategyChoice: string,
  signalChoice: string,
  activeBinding: ResolvedStrategy | null,
  fallbackImplementation: StrategyImplementation,
): TeamMountPreview {
  let strategy: ResolvedStrategyMount;
  let signal: ResolvedSignalMount;
  try {
    strategy = resolveStrategyMount(strategyChoice, activeBinding, fallbackImplementation);
    signal = resolveSignalMount(signalChoice);
  } catch (value) {
    const message = value instanceof Error ? value.message : String(value);
    const fallbackStrategy: ResolvedStrategyMount = {
      kind: 'inherit',
      strategySystemId: 'unresolved',
      strategyVersion: 1,
      strategyConfigHash: '',
      implementation: fallbackImplementation,
      runtime: fallbackImplementation,
      profile: null,
      trustVersion: {
        schemaVersion: 2,
        version: 1,
        label: 'unresolved',
        description: 'unresolved',
        baseImplementation: fallbackImplementation,
        policies: [],
        signalTrust: [],
        source: { kind: 'ORIGINAL' },
        createdAt: '1970-01-01T00:00:00.000Z',
        configHash: '',
      },
      storedVersion: null,
    };
    const fallbackSignal: ResolvedSignalMount = {
      systemId: NO_SIGNAL_SYSTEM_ID,
      systemName: '不挂载信号',
      version: NO_SIGNAL_VERSION_OBJECT,
      explicit: false,
    };
    return {
      strategy: fallbackStrategy,
      signal: fallbackSignal,
      mountedSignal: null,
      snapshot: null,
      warnings: [],
      error: message,
    };
  }

  try {
    const mountedSignal = compileSignalRuntime(
      signal.systemId,
      signal.version,
      strategy.trustVersion,
      { mode: signal.explicit ? 'EXPLICIT' : 'INHERITED' },
    );
    const warnings = [...mountedSignal.warnings, ...verifyMountHashes(strategy, signal)];
    if (strategy.runtime === 'v2-core' && signal.systemId !== NO_SIGNAL_SYSTEM_ID) {
      warnings.push({
        code: 'V2_SIGNAL_IGNORED',
        message:
          'V2 决策包内嵌约定；独立挂载的信号系统只记录在挂载快照中，不参与 V2 出牌决策',
      });
    }
    const snapshot = createMountSnapshot({
      strategySystemId: strategy.strategySystemId,
      strategyVersion: strategy.strategyVersion,
      strategyConfigHash: strategy.strategyConfigHash,
      signalSystemId: signal.systemId,
      signalVersion: signal.version.version,
      signalConfigHash: signal.version.configHash,
      hintMode: mountedSignal.hintMode,
      effectiveTrust: mountedSignal.effectiveTrust,
      warnings,
    });
    return {
      strategy,
      signal,
      mountedSignal,
      snapshot,
      warnings,
      error: '',
    };
  } catch (value) {
    return {
      strategy,
      signal,
      mountedSignal: null,
      snapshot: null,
      warnings: [],
      error: value instanceof Error ? value.message : String(value),
    };
  }
}

/** Creates one independent session per seat from a team's strategy + signal pair. */
export async function createTeamMountedSession(
  strategyChoice: string,
  signalChoice: string,
  activeBinding: ResolvedStrategy | null,
  fallbackImplementation: StrategyImplementation,
): Promise<TeamMountedSession> {
  const preview = previewTeamMount(
    strategyChoice,
    signalChoice,
    activeBinding,
    fallbackImplementation,
  );
  if (preview.error || !preview.mountedSignal || !preview.snapshot) {
    throw new Error(preview.error || '信号系统挂载失败');
  }
  if (preview.strategy.runtime === 'v2-core') {
    const packageConfig = DEFAULT_V2_PACKAGE;
    const configurationHash = preview.snapshot.configurationHash.replace(/^sha256:/, '');
    // V2 embeds its conventions; the only signal system reachable from V2 is
    // the frozen V1.5.1 fallback used when the whole decision degrades.
    const fallback = createV15CoreSession(
      null,
      configurationHash,
      V15_SIGNAL_SYSTEM,
    );
    const session = createV2CoreSession(null, configurationHash, {
      package: packageConfig,
      fallback: {
        chooseLighting: fallback.chooseLighting,
        choosePlay: fallback.choosePlay,
      },
    });
    return {
      session: Object.freeze({
        ...session,
        mountSnapshot: preview.snapshot,
      }),
      preview,
    };
  }
  const session = await createStrategySession(
    preview.strategy.profile,
    preview.strategy.implementation,
    {
      mountedSignal: preview.mountedSignal,
      mountSnapshot: preview.snapshot,
    },
  );
  return { session, preview };
}

export function signalMountOptions(
  systems: readonly SignalSystem[],
): ReadonlyArray<{ value: string; label: string }> {
  const options = [
    { value: 'inherit', label: '跟随策略设置（默认）' },
    { value: 'none', label: '不挂载信号（none）' },
  ];
  for (const system of systems) {
    for (const version of [...system.versions].reverse()) {
      options.push({
        value: `signal:${system.id}@${version.version}`,
        label: `${system.name} · v${version.version} · ${
          version.hintMode === 'PUBLIC_HINTS' ? '影响选牌' : '只记录'
        }`,
      });
    }
  }
  return options;
}

/** Signal hint mode label including whether any positive trust can take effect. */
export function signalModeLabel(preview: TeamMountPreview): string {
  if (!preview.mountedSignal) return '未挂载';
  if (preview.strategy.runtime === 'v2-core') {
    return preview.signal.systemId === NO_SIGNAL_SYSTEM_ID
      ? 'V2内嵌约定（未挂独立信号）'
      : '仅记录（V2内嵌约定不参与出牌）';
  }
  if (preview.mountedSignal.hintMode === 'NONE') return '只记录';
  return Object.values(preview.mountedSignal.effectiveTrust).some((weight) => weight > 0)
    ? '影响选牌'
    : '影响选牌（无正权重，实际只记录）';
}
