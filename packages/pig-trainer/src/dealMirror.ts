import {
  DealRunner,
  type CardCode,
  type DealResult,
  type RevealedLight,
  type Seat,
  type StrategySession,
  type Team,
  type TeamValues,
} from '@card-platform/pig-domain';

export type SystemId = 'A' | 'B';

export interface DealMirrorSeating {
  readonly SN: SystemId;
  readonly EW: SystemId;
}

export interface DealMirrorContext {
  readonly dealId: string;
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly leaderSeat: Seat;
  readonly leaderSource?: 'SPADE_3' | 'PREVIOUS_PIG_CAPTURE' | 'INJECTED';
  readonly scoresBefore: TeamValues;
  readonly totalPigHeads?: TeamValues;
  readonly wins?: TeamValues;
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly dealLimit: number;
  readonly seed?: string;
}

export type StrategySessionFactory = () => StrategySession | Promise<StrategySession>;

export interface DealMirrorOptions {
  readonly pairId: string;
  readonly context: DealMirrorContext;
  /**
   * Creates a fresh session for one seat of system A. The factory is called
   * twice per run (SN and EW slots) and again for the mirrored run, so runs
   * never share mutable runtime state.
   */
  readonly systemA: StrategySessionFactory;
  /** Creates a fresh session for one seat of system B. See `systemA`. */
  readonly systemB: StrategySessionFactory;
  readonly lightingMode?: 'SYSTEM' | 'FIXED' | 'NONE';
  readonly presetLights?: readonly RevealedLight[];
  readonly fastFinish?: boolean;
  /** Optional progress hook fired before each of the two mirrored runs. */
  readonly onRunStart?: (runIndex: 0 | 1, seating: DealMirrorSeating) => void;
}

export interface DealMirrorRun {
  readonly runIndex: 0 | 1;
  readonly seating: DealMirrorSeating;
  readonly result: DealResult;
}

export interface MirrorScoreBreakdown {
  readonly run0: number;
  readonly run1: number;
  readonly total: number;
}

export interface DealMirrorResult {
  readonly pairId: string;
  readonly context: DealMirrorContext;
  readonly runs: readonly [DealMirrorRun, DealMirrorRun];
  /** Score earned by system A in run 0 (SN), run 1 (EW), and both. */
  readonly systemAScores: MirrorScoreBreakdown;
  /** Score earned by system B in run 0 (EW), run 1 (SN), and both. */
  readonly systemBScores: MirrorScoreBreakdown;
  /** (A total - B total) / 2, the paired single-deal advantage. */
  readonly deltaDeal: number;
}

export interface DealMirrorAggregate {
  readonly pairs: number;
  readonly systemAScoreTotal: number;
  readonly systemBScoreTotal: number;
  readonly deltaDealTotal: number;
  readonly deltaDealMean: number;
  readonly aThresholdSettlements: number;
  readonly bThresholdSettlements: number;
  readonly aSlams: number;
  readonly bSlams: number;
  readonly aBankrupt: number;
  readonly bBankrupt: number;
  readonly aDecisions: number;
  readonly bDecisions: number;
}

import {
  pairedBootstrapDeltaDeal,
  type BootstrapInterval,
  type BootstrapOptions,
} from './bootstrap';

export interface DealMirrorReport {
  readonly pairId: string;
  readonly results: readonly DealMirrorResult[];
  readonly aggregate: DealMirrorAggregate;
  readonly bootstrap: BootstrapInterval;
}

async function createSeatStrategies(
  seating: DealMirrorSeating,
  systemA: StrategySessionFactory,
  systemB: StrategySessionFactory,
): Promise<Record<Seat, StrategySession>> {
  // Four independent sessions per run: no seat, and no mirrored run, shares
  // mutable state with another. This is a fairness requirement, not an
  // optimisation.
  const [a0, a1, b0, b1] = await Promise.all([
    systemA(),
    systemA(),
    systemB(),
    systemB(),
  ]);
  return seating.SN === 'A'
    ? { S: a0, N: a1, E: b0, W: b1 }
    : { S: b0, N: b1, E: a0, W: a1 };
}

function teamForSystem(seating: DealMirrorSeating, system: SystemId): Team {
  return seating.SN === system ? 'A' : 'B';
}

export async function runDealMirror(options: DealMirrorOptions): Promise<DealMirrorResult> {
  const seating0: DealMirrorSeating = { SN: 'A', EW: 'B' };
  const seating1: DealMirrorSeating = { SN: 'B', EW: 'A' };
  const shared = {
    dealId: options.context.dealId,
    hands: options.context.hands,
    leaderSeat: options.context.leaderSeat,
    leaderSource: options.context.leaderSource,
    scoresBefore: options.context.scoresBefore,
    totalPigHeads: options.context.totalPigHeads,
    wins: options.context.wins,
    roundNumber: options.context.roundNumber,
    dealNumber: options.context.dealNumber,
    dealLimit: options.context.dealLimit,
    presetLights: options.presetLights,
    seed: options.context.seed,
  } as const;

  options.onRunStart?.(0, seating0);
  const run0 = await DealRunner.run({
    setup: { ...shared, dealLimit: options.context.dealLimit },
    strategies: await createSeatStrategies(seating0, options.systemA, options.systemB),
    lightingMode: options.lightingMode,
    fastFinish: options.fastFinish,
  });
  options.onRunStart?.(1, seating1);
  const run1 = await DealRunner.run({
    setup: { ...shared, dealLimit: options.context.dealLimit },
    strategies: await createSeatStrategies(seating1, options.systemA, options.systemB),
    lightingMode: options.lightingMode,
    fastFinish: options.fastFinish,
  });

  const a0 = run0.score.teams[teamForSystem(seating0, 'A')];
  const a1 = run1.score.teams[teamForSystem(seating1, 'A')];
  const b0 = run0.score.teams[teamForSystem(seating0, 'B')];
  const b1 = run1.score.teams[teamForSystem(seating1, 'B')];
  const systemAScores: MirrorScoreBreakdown = { run0: a0, run1: a1, total: a0 + a1 };
  const systemBScores: MirrorScoreBreakdown = { run0: b0, run1: b1, total: b0 + b1 };

  return {
    pairId: options.pairId,
    context: { ...options.context, hands: options.context.hands, scoresBefore: { ...options.context.scoresBefore } },
    runs: [
      { runIndex: 0, seating: seating0, result: run0 },
      { runIndex: 1, seating: seating1, result: run1 },
    ],
    systemAScores,
    systemBScores,
    deltaDeal: (systemAScores.total - systemBScores.total) / 2,
  };
}

function countOutcome(
  result: DealMirrorResult,
  system: SystemId,
  outcome: 'threshold' | 'slam' | 'bankrupt',
): number {
  let count = 0;
  for (const run of result.runs) {
    const team = teamForSystem(run.seating, system);
    const settlement = run.result.roundSettlement;
    if (outcome === 'slam') {
      if (run.result.score.isSlam) count += 1;
      continue;
    }
    if (!settlement) continue;
    if (outcome === 'threshold' && settlement.reason === 'THRESHOLD') count += 1;
    if (outcome === 'bankrupt' && settlement.status[team] === 'BANKRUPT') count += 1;
  }
  return count;
}

export function aggregateDealMirrors(
  results: readonly DealMirrorResult[],
): DealMirrorAggregate {
  let systemAScoreTotal = 0;
  let systemBScoreTotal = 0;
  let deltaDealTotal = 0;
  let aThresholdSettlements = 0;
  let bThresholdSettlements = 0;
  let aSlams = 0;
  let bSlams = 0;
  let aBankrupt = 0;
  let bBankrupt = 0;
  let aDecisions = 0;
  let bDecisions = 0;

  for (const result of results) {
    systemAScoreTotal += result.systemAScores.total;
    systemBScoreTotal += result.systemBScores.total;
    deltaDealTotal += result.deltaDeal;
    aThresholdSettlements += countOutcome(result, 'A', 'threshold');
    bThresholdSettlements += countOutcome(result, 'B', 'threshold');
    aSlams += countOutcome(result, 'A', 'slam');
    bSlams += countOutcome(result, 'B', 'slam');
    aBankrupt += countOutcome(result, 'A', 'bankrupt');
    bBankrupt += countOutcome(result, 'B', 'bankrupt');
    for (const run of result.runs) {
      const isA = run.seating.SN === 'A';
      if (isA) aDecisions += run.result.decisions;
      else bDecisions += run.result.decisions;
    }
  }

  return {
    pairs: results.length,
    systemAScoreTotal,
    systemBScoreTotal,
    deltaDealTotal,
    deltaDealMean: results.length === 0 ? 0 : deltaDealTotal / results.length,
    aThresholdSettlements,
    bThresholdSettlements,
    aSlams,
    bSlams,
    aBankrupt,
    bBankrupt,
    aDecisions,
    bDecisions,
  };
}

export function buildDealMirrorReport(
  pairId: string,
  results: readonly DealMirrorResult[],
  bootstrapOptions: BootstrapOptions = {},
): DealMirrorReport {
  return {
    pairId,
    results,
    aggregate: aggregateDealMirrors(results),
    bootstrap: pairedBootstrapDeltaDeal(results, bootstrapOptions),
  };
}

function formatSettlement(result: DealMirrorResult, runIndex: 0 | 1): string {
  const run = result.runs[runIndex];
  const settlement = run.result.roundSettlement;
  if (!settlement) return 'unsettled';
  const statuses = [
    settlement.status.A === 'BANKRUPT' ? 'A bankrupt' : '',
    settlement.status.A === 'IMMORTAL' ? 'A immortal' : '',
    settlement.status.B === 'BANKRUPT' ? 'B bankrupt' : '',
    settlement.status.B === 'IMMORTAL' ? 'B immortal' : '',
  ].filter(Boolean);
  return [settlement.reason, ...statuses].join(' · ');
}

function formatFlags(result: DealMirrorResult, runIndex: 0 | 1): string {
  const flags = result.runs[runIndex].result.flags;
  const values = [
    flags.threshold ? 'threshold' : '',
    flags.slam ? 'slam' : '',
    flags.bankrupt ? 'bankrupt' : '',
    flags.immortal ? 'immortal' : '',
  ].filter(Boolean);
  return values.length === 0 ? '—' : values.join(', ');
}

export function formatDealMirrorReport(report: DealMirrorReport): string {
  const { aggregate, bootstrap } = report;
  const lines = [
    `# Deal mirror report: ${report.pairId}`,
    '',
    '| metric | value |',
    '|---|---:|',
    `| pairs | ${aggregate.pairs} |`,
    `| system A paired score total | ${aggregate.systemAScoreTotal} |`,
    `| system B paired score total | ${aggregate.systemBScoreTotal} |`,
    `| ΔDeal total | ${aggregate.deltaDealTotal} |`,
    `| ΔDeal mean | ${aggregate.deltaDealMean.toFixed(3)} |`,
    `| ΔDeal mean ${(bootstrap.confidence * 100).toFixed(1)}% CI | [${bootstrap.lower.toFixed(3)}, ${bootstrap.upper.toFixed(3)}] |`,
    `| bootstrap samples | ${bootstrap.samples} |`,
    `| A threshold settlements | ${aggregate.aThresholdSettlements} |`,
    `| B threshold settlements | ${aggregate.bThresholdSettlements} |`,
    `| A slams | ${aggregate.aSlams} |`,
    `| B slams | ${aggregate.bSlams} |`,
    `| A bankrupt | ${aggregate.aBankrupt} |`,
    `| B bankrupt | ${aggregate.bBankrupt} |`,
    `| A decisions | ${aggregate.aDecisions} |`,
    `| B decisions | ${aggregate.bDecisions} |`,
    '',
  ];
  if (report.results.length > 0) {
    lines.push(
      '## Paired deals',
      '',
      '| pair | deal | run | seating | A score | B score | ΔDeal | settlement | decisions | flags |',
      '|---:|---:|---|---|---:|---:|---:|---|---:|---|',
    );
    report.results.forEach((result, pairIndex) => {
      for (const runIndex of [0, 1] as const) {
        const run = result.runs[runIndex];
        const aScore = runIndex === 0 ? result.systemAScores.run0 : result.systemAScores.run1;
        const bScore = runIndex === 0 ? result.systemBScores.run0 : result.systemBScores.run1;
        const seating = runIndex === 0 ? 'A SN / B EW' : 'B SN / A EW';
        lines.push(
          `| ${pairIndex + 1} | ${result.context.dealNumber} | ${runIndex + 1} | ${seating} | ` +
          `${aScore} | ${bScore} | ${result.deltaDeal.toFixed(3)} | ` +
          `${formatSettlement(result, runIndex)} | ${run.result.decisions} | ` +
          `${formatFlags(result, runIndex)} |`,
        );
      }
    });
    lines.push('');
  }
  return lines.join('\n');
}
