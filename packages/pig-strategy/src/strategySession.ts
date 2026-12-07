import type { CardCode, LightingContext } from '@card-platform/pig-domain';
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
  readonly extension: StrategyExtensionProfile | null;
  chooseLighting(hand: readonly CardCode[], context?: LightingContext): LightingDecision;
  choosePlay(context: PlayDecisionContext): PlayDecision;
}

async function hashConfiguration(
  configuration: StrategyExtensionProfile | null,
  implementation: StrategyImplementation,
): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API is required to fingerprint strategy configuration');
  }
  const serialized = JSON.stringify({
    implementation,
    extension: configuration ?? { strategyId: 'baseline', version: '1' },
  });
  const encoded = new TextEncoder().encode(serialized);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function createStrategySession(
  extension: StrategyExtensionProfile | null = null,
  implementation: StrategyImplementation = readStrategyImplementationEnv(),
): Promise<StrategySession> {
  const snapshot = createStrategyExtensionSnapshot(extension);
  const configurationHash = await hashConfiguration(snapshot, implementation);
  if (implementation === 'v15-core') {
    return createV15CoreSession(snapshot, configurationHash);
  }
  const choosePlayForSession = (context: PlayDecisionContext): PlayDecision => {
    const decision = choosePlay(context, snapshot);
    assertDecisionIsLegal(decision, context.legalCards);
    return decision;
  };
  return Object.freeze({
    strategyId: snapshot ? `baseline+${snapshot.id}` : 'baseline',
    strategyVersion: snapshot ? `1+${snapshot.version}` : '1',
    configurationHash,
    extension: snapshot,
    chooseLighting: (hand: readonly CardCode[], context?: LightingContext) =>
      chooseLighting(hand, snapshot, context),
    choosePlay: choosePlayForSession,
  });
}
