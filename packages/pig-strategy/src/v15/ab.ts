import {
  MATCH_ROUND_LIMIT,
  MatchController,
  type MatchGameState,
  type MatchSettlement,
  type PlayDecisionContext,
  type Team,
  type TeamValues,
} from '@card-platform/pig-domain';
import {
  createStrategySession,
  type StrategyImplementation,
  type StrategySession,
} from '../strategySession';

/**
 * Phase 1 A/B regression for `baseline` vs `v15-core`.
 *
 * Both implementations play all four seats for a given seed, so the report is a
 * non-degradation and explainability check, not a head-to-head win-rate claim.
 * Phase 1 deliberately has no "must beat baseline" gate.
 */

export interface AbMatchSummary {
  readonly implementation: StrategyImplementation;
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly configurationHash: string;
  readonly winner: Team | 'NONE';
  readonly basis: MatchSettlement['basis'];
  readonly wins: TeamValues;
  readonly totalPigHeads: TeamValues;
  readonly roundScores: TeamValues;
  readonly finalRoundScores: TeamValues;
  readonly rounds: number;
  readonly deals: number;
  readonly bankruptRounds: number;
  readonly immortalRounds: number;
  readonly playDecisions: number;
  readonly fallbackDecisions: number;
}

export interface AbSeedResult {
  readonly seed: string;
  readonly baseline: AbMatchSummary;
  readonly v15Core: AbMatchSummary;
}

export interface AbAggregate {
  readonly matches: number;
  readonly rounds: number;
  readonly matchWins: TeamValues;
  readonly draws: number;
  readonly roundWins: TeamValues;
  readonly averagePigHeads: TeamValues;
  readonly averageRoundScores: TeamValues;
  readonly bankruptRounds: number;
  readonly immortalRounds: number;
  readonly playDecisions: number;
  readonly fallbackDecisions: number;
  readonly fallbackRate: number;
}

export interface AbReport {
  readonly dealLimit: number;
  readonly roundLimit: number;
  readonly seeds: readonly string[];
  readonly results: readonly AbSeedResult[];
  readonly aggregate: Readonly<Record<StrategyImplementation, AbAggregate>>;
}

export interface AbOptions {
  /** Explicit seeds. When omitted, deterministic seeds are derived from `seedCount`. */
  readonly seeds?: readonly string[];
  readonly seedCount?: number;
  readonly dealLimit?: number;
}

const ZERO = (): TeamValues => ({ A: 0, B: 0 });

/** Deterministic, valid 64-hex seed. HMAC expansion inside the deal shuffle removes sparsity bias. */
export function deriveAbSeed(index: number): string {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError('A/B seed index must be a non-negative integer');
  }
  return index.toString(16).padStart(64, '0');
}

function resolveSeeds(options: AbOptions): readonly string[] {
  if (options.seeds && options.seeds.length > 0) {
    for (const seed of options.seeds) {
      if (!/^[0-9a-f]{64}$/i.test(seed)) {
        throw new TypeError(`A/B seed must contain 64 hexadecimal characters: ${seed}`);
      }
    }
    return options.seeds;
  }
  const count = options.seedCount ?? 20;
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new RangeError('A/B seedCount must be a positive integer');
  }
  return Array.from({ length: count }, (_, index) => deriveAbSeed(index));
}

interface DecisionCounters {
  playDecisions: number;
  fallbackDecisions: number;
}

function countDecisions(session: StrategySession, counters: DecisionCounters): StrategySession {
  return Object.freeze({
    ...session,
    choosePlay(context: PlayDecisionContext) {
      counters.playDecisions += 1;
      const decision = session.choosePlay(context);
      if (decision.reason.includes('回退 baseline')) counters.fallbackDecisions += 1;
      return decision;
    },
  });
}

function summarize(
  final: MatchGameState,
  implementation: StrategyImplementation,
  counters: DecisionCounters,
): AbMatchSummary {
  if (final.phase !== 'MATCH_END' || !final.matchResult) {
    throw new Error(`A/B match ${implementation} did not finish`);
  }
  const result = final.matchResult;
  const roundScores = ZERO();
  let bankruptRounds = 0;
  let immortalRounds = 0;
  for (const round of final.rounds) {
    roundScores.A += round.scores.A;
    roundScores.B += round.scores.B;
    if (round.scores.A <= -1000) bankruptRounds += 1;
    if (round.scores.B <= -1000) bankruptRounds += 1;
    if (round.scores.A >= 1000) immortalRounds += 1;
    if (round.scores.B >= 1000) immortalRounds += 1;
  }
  return {
    implementation,
    strategyId: final.strategyId,
    strategyVersion: final.strategyVersion,
    configurationHash: final.strategyConfigurationHash,
    winner: result.winner,
    basis: result.basis,
    wins: result.wins,
    totalPigHeads: result.totalPigHeads,
    roundScores,
    finalRoundScores: result.lastRoundScores,
    rounds: final.rounds.length,
    deals: final.deals.length,
    bankruptRounds,
    immortalRounds,
    playDecisions: counters.playDecisions,
    fallbackDecisions: counters.fallbackDecisions,
  };
}

function aggregate(summaries: readonly AbMatchSummary[]): AbAggregate {
  const matchWins = ZERO();
  const roundWins = ZERO();
  const pigHeads = ZERO();
  const roundScores = ZERO();
  let draws = 0;
  let rounds = 0;
  let bankruptRounds = 0;
  let immortalRounds = 0;
  let playDecisions = 0;
  let fallbackDecisions = 0;

  for (const summary of summaries) {
    if (summary.winner === 'A') matchWins.A += 1;
    else if (summary.winner === 'B') matchWins.B += 1;
    else draws += 1;
    roundWins.A += summary.wins.A;
    roundWins.B += summary.wins.B;
    pigHeads.A += summary.totalPigHeads.A;
    pigHeads.B += summary.totalPigHeads.B;
    roundScores.A += summary.roundScores.A;
    roundScores.B += summary.roundScores.B;
    rounds += summary.rounds;
    bankruptRounds += summary.bankruptRounds;
    immortalRounds += summary.immortalRounds;
    playDecisions += summary.playDecisions;
    fallbackDecisions += summary.fallbackDecisions;
  }

  const matches = summaries.length;
  return {
    matches,
    rounds,
    matchWins,
    draws,
    roundWins,
    averagePigHeads: matches === 0
      ? ZERO()
      : { A: pigHeads.A / matches, B: pigHeads.B / matches },
    averageRoundScores: rounds === 0
      ? ZERO()
      : { A: roundScores.A / rounds, B: roundScores.B / rounds },
    bankruptRounds,
    immortalRounds,
    playDecisions,
    fallbackDecisions,
    fallbackRate: playDecisions === 0 ? 0 : fallbackDecisions / playDecisions,
  };
}

async function runImplementation(
  seeds: readonly string[],
  dealLimit: number,
  implementation: StrategyImplementation,
): Promise<AbMatchSummary[]> {
  const session = await createStrategySession(null, implementation);
  const summaries: AbMatchSummary[] = [];
  for (const seed of seeds) {
    const counters: DecisionCounters = { playDecisions: 0, fallbackDecisions: 0 };
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed,
      dealLimit,
      // Fast finish is engine-level; disable it so A/B counts every strategy
      // decision and remains comparable to the Phase 1 baseline report.
      fastFinish: false,
      strategy: countDecisions(session, counters),
    });
    const final = await match.automateMatch();
    summaries.push(summarize(final, implementation, counters));
  }
  return summaries;
}

/**
 * Runs the same fixed seed set through both implementations. The report is
 * deterministic because no wall-clock timestamp or RNG is included.
 */
export async function runAbComparison(options: AbOptions = {}): Promise<AbReport> {
  const seeds = resolveSeeds(options);
  const dealLimit = options.dealLimit ?? 1;
  if (!Number.isSafeInteger(dealLimit) || dealLimit < 1 || dealLimit > 100) {
    throw new RangeError('A/B dealLimit must be an integer in [1, 100]');
  }

  const baselineSummaries = await runImplementation(seeds, dealLimit, 'baseline');
  const v15Summaries = await runImplementation(seeds, dealLimit, 'v15-core');

  const results: AbSeedResult[] = seeds.map((seed, index) => ({
    seed,
    baseline: baselineSummaries[index] as AbMatchSummary,
    v15Core: v15Summaries[index] as AbMatchSummary,
  }));

  return {
    dealLimit,
    roundLimit: MATCH_ROUND_LIMIT,
    seeds,
    results,
    aggregate: {
      baseline: aggregate(baselineSummaries),
      'v15-core': aggregate(v15Summaries),
    },
  };
}
