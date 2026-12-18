import type {
  CardCode,
  LightingContext,
  PlayDecisionWithTrace,
} from '@card-platform/pig-domain';
import { canonicalJson, sha256Checksum, type JsonValue } from '@card-platform/strategy-runtime';
import {
  assertDecisionIsLegal,
  chooseLighting,
  choosePlay,
  type LightingDecision,
  type PlayDecision,
  type PlayDecisionContext,
} from './baselineStrategy';
import {
  createStrategyExtensionSnapshot,
  type StrategyExtensionProfile,
} from './strategyProfile';
import {
  NO_SIGNAL_SYSTEM,
  withSignalHints,
  type PlaySignalSystem,
} from './playSignal';
import type { MountSnapshot } from './mountSnapshot';
import type { MountedSignalRuntime } from './signalRuntime';
import type { SignalHintMode } from './signalSystem';
import { V15_SIGNAL_SYSTEM } from './v15/signals';
import { createV15CoreSession } from './v15/session';

export type StrategyImplementation = 'baseline' | 'v15-core';

/**
 * Phase 1 default. PR6 switched the default to the native V1.5-lite
 * implementation after the 100/300-seed A/B non-degradation check passed.
 * `baseline` remains the fallback/benchmark and can be restored with the
 * environment switch. Keeping the default in one place makes the UI
 * explanation, CLI and rollback flag agree.
 */
export const DEFAULT_STRATEGY_IMPLEMENTATION: StrategyImplementation = 'v15-core';

const STRATEGY_IMPLEMENTATIONS: readonly StrategyImplementation[] = ['baseline', 'v15-core'];

export function isStrategyImplementation(value: unknown): value is StrategyImplementation {
  return typeof value === 'string' &&
    (STRATEGY_IMPLEMENTATIONS as readonly string[]).includes(value);
}

/**
 * Validates an explicit implementation selector. Empty values keep the current
 * default; a non-empty unknown value fails loudly so a typo cannot silently
 * roll back to a different strategy.
 */
export function resolveStrategyImplementation(
  value: unknown,
  fallback: StrategyImplementation = DEFAULT_STRATEGY_IMPLEMENTATION,
): StrategyImplementation {
  if (value === undefined || value === null || value === '') return fallback;
  if (!isStrategyImplementation(value)) {
    throw new RangeError(
      `Unknown strategy implementation "${String(value)}"; expected baseline or v15-core`,
    );
  }
  return value;
}

/**
 * Rollback switch used by Node callers:
 * `CARD_PLATFORM_STRATEGY_IMPL=v15-core | baseline` (default `v15-core`).
 * Browser callers pass `VITE_STRATEGY_IMPL` explicitly instead of relying on a
 * `process` global that does not exist in the web build.
 */
export function readStrategyImplementationEnv(): StrategyImplementation {
  const processLike = (globalThis as {
    process?: { env?: Record<string, string | undefined> };
  }).process;
  return resolveStrategyImplementation(processLike?.env?.CARD_PLATFORM_STRATEGY_IMPL);
}

export interface StrategySession {
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly configurationHash: string;
  /** Mounted play-signal system, if the session exposes one. */
  readonly signalSystemId?: string;
  readonly signalSystemVersion?: string;
  readonly signalHintMode?: SignalHintMode;
  readonly signalConfigHash?: string;
  readonly mountSnapshot?: MountSnapshot;
  readonly extension: StrategyExtensionProfile | null;
  chooseLighting(hand: readonly CardCode[], context?: LightingContext): LightingDecision;
  choosePlay(context: PlayDecisionContext): PlayDecision;
  choosePlayWithTrace?(context: PlayDecisionContext): PlayDecisionWithTrace;
}

async function hashConfiguration(
  configuration: StrategyExtensionProfile | null,
  implementation: StrategyImplementation,
  signalSystem: PlaySignalSystem,
  mountedSignal?: MountedSignalRuntime,
): Promise<string> {
  const payload = {
    implementation,
    extension: configuration ?? { strategyId: 'baseline', version: '1' },
    signalSystem: { id: signalSystem.id, version: signalSystem.version },
    ...(mountedSignal
      ? {
          signalHintMode: mountedSignal.hintMode,
          signalConfigHash: mountedSignal.configHash,
          effectiveTrust: mountedSignal.effectiveTrust,
        }
      : {}),
  };
  return sha256Checksum(canonicalJson(payload as unknown as JsonValue)).replace(
    /^sha256:/,
    '',
  );
}

export interface CreateStrategySessionOptions {
  /**
   * Optional play-signal system mounted on this session. A and B can pass the
   * same object or two independent implementations.
   */
  readonly signalSystem?: PlaySignalSystem;
  /**
   * Preferred mount path: a compiled signal runtime with effective trust,
   * hint mode and compatibility warnings. Takes precedence over
   * `signalSystem`.
   */
  readonly mountedSignal?: MountedSignalRuntime;
  readonly mountSnapshot?: MountSnapshot;
}

export async function createStrategySession(
  extension: StrategyExtensionProfile | null = null,
  implementation: StrategyImplementation = readStrategyImplementationEnv(),
  options: CreateStrategySessionOptions = {},
): Promise<StrategySession> {
  const snapshot = createStrategyExtensionSnapshot(extension);
  const mountedSignal = options.mountedSignal;
  const signalSystem = mountedSignal?.runtime ??
    options.signalSystem ??
    (implementation === 'v15-core' ? V15_SIGNAL_SYSTEM : NO_SIGNAL_SYSTEM);
  const configurationHash = await hashConfiguration(
    snapshot,
    implementation,
    signalSystem,
    mountedSignal,
  );
  if (implementation === 'v15-core') {
    const session = await createV15CoreSession(snapshot, configurationHash, signalSystem);
    return Object.freeze({
      ...session,
      ...(mountedSignal
        ? {
            signalHintMode: mountedSignal.hintMode,
            signalConfigHash: mountedSignal.configHash,
          }
        : {}),
      ...(options.mountSnapshot ? { mountSnapshot: options.mountSnapshot } : {}),
    });
  }
  const choosePlayForSession = (context: PlayDecisionContext): PlayDecision => {
    const enriched = withSignalHints(context, signalSystem.hints(context));
    const decision = choosePlay(enriched, snapshot);
    assertDecisionIsLegal(decision, context.legalCards);
    const logs = signalSystem.annotate(enriched, decision);
    if (logs.length === 0) return decision;
    return {
      card: decision.card,
      reason: `${decision.reason}；信号系统 ${signalSystem.id}（仅记录）：${logs
        .map(({ signalId }) => signalId)
        .join('、')}`,
    };
  };
  return Object.freeze({
    strategyId: snapshot ? `baseline+${snapshot.id}` : 'baseline',
    strategyVersion: snapshot ? `1+${snapshot.version}` : '1',
    configurationHash,
    signalSystemId: signalSystem.id,
    signalSystemVersion: signalSystem.version,
    ...(mountedSignal
      ? {
          signalHintMode: mountedSignal.hintMode,
          signalConfigHash: mountedSignal.configHash,
        }
      : {}),
    ...(options.mountSnapshot ? { mountSnapshot: options.mountSnapshot } : {}),
    extension: snapshot,
    chooseLighting: (hand: readonly CardCode[], context?: LightingContext) =>
      chooseLighting(hand, snapshot, context),
    choosePlay: choosePlayForSession,
  });
}
