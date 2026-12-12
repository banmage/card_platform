import type {
  CardCode,
  PlayDecision,
  PlayDecisionContext,
  Seat,
  StrategyHint,
} from '@card-platform/pig-domain';

/**
 * A public-behaviour annotation produced by a signal system after a decision.
 *
 * Signals are not rules: they never change the legal set, scoring, multipliers
 * or hidden information. They are derived from public actions only.
 */
export interface SignalLogEntry {
  readonly signalId: string;
  readonly sender: Seat;
  readonly trickNumber: number;
  readonly publicBasis: string;
  readonly confidence: number;
  readonly cardBias: Readonly<Partial<Record<CardCode, number>>>;
  readonly status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  readonly expiresAtTrick?: number;
}

/**
 * Pluggable play-signal system.
 *
 * A/B sessions may mount the same system or two independent systems. The
 * contract has two deliberately separate halves:
 *
 * - `hints` runs before selection and may influence candidate preference; the
 *   style config still decides how much each hint is trusted (`signalBias`).
 * - `annotate` runs after selection and produces trace/log entries only.
 *
 * Neither half may read hidden hands, change `legalCards`, scoring or the
 * authoritative rules. Signal systems are public-information consumers.
 */
export interface PlaySignalSystem {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  hints(context: PlayDecisionContext): readonly StrategyHint[];
  annotate(
    context: PlayDecisionContext,
    decision: PlayDecision,
  ): readonly SignalLogEntry[];
}

/** No-op system used by callers that do not mount signal behaviour. */
export const NO_SIGNAL_SYSTEM: PlaySignalSystem = Object.freeze({
  id: 'none',
  version: '0',
  description: '不挂载出牌信号系统：不产生提示，也不记录信号日志。',
  hints: () => [],
  annotate: () => [],
});

/**
 * Merges extra hints into a decision context without mutating the engine-owned
 * context. When IDs collide the mounted signal system wins, but the original
 * order is preserved so replay remains deterministic.
 */
export function withSignalHints(
  context: PlayDecisionContext,
  extra: readonly StrategyHint[],
): PlayDecisionContext {
  if (extra.length === 0) return context;
  const merged = new Map<string, StrategyHint>();
  for (const hint of context.signals ?? []) merged.set(hint.signalId, hint);
  for (const hint of extra) merged.set(hint.signalId, hint);
  return { ...context, signals: [...merged.values()] };
}
