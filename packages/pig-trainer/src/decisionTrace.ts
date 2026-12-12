import {
  DealRunner,
  SEATS,
  assertDecisionIsLegal,
  cardLabel,
  teamForSeat,
  type CardCode,
  type DealResult,
  type DealSetup,
  type DealSettlementFlags,
  type FirstLedStatus,
  type PlayDecisionContext,
  type RevealedLight,
  type RoundSettlement,
  type Seat,
  type StrategySession,
  type Team,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';

export type SeatSessionFactory = () => StrategySession | Promise<StrategySession>;

/** One fresh session factory per seat. */
export type SeatSessionFactories = Readonly<Record<Seat, SeatSessionFactory>>;

export interface DecisionForce {
  /** Zero-based play decision index in the deal, counted in actual play order. */
  readonly decisionIndex: number;
  readonly card: CardCode;
}

export interface DecisionRunOptions {
  readonly setup: DealSetup;
  readonly sessions: SeatSessionFactories;
  readonly lightingMode?: 'SYSTEM' | 'FIXED' | 'NONE';
  readonly fastFinish?: boolean;
  /** Metadata seed passed through to `DealRunner`; hands stay explicit. */
  readonly seed?: string;
  /** Force a card at one or more decision points. */
  readonly forcedPlays?: readonly DecisionForce[];
}

export interface PlayDecisionTraceEntry {
  readonly index: number;
  readonly seat: Seat;
  readonly team: Team;
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly configurationHash: string;
  readonly signalSystemId?: string;
  readonly signalSystemVersion?: string;

  readonly card: CardCode;
  readonly reason: string;
  /** True when a counterfactual run forced this card instead of the model's choice. */
  readonly wasForced: boolean;

  readonly hand: readonly CardCode[];
  readonly legalCards: readonly CardCode[];
  readonly currentTrick: readonly TrickPlay[];
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly litCards: readonly CardCode[];
  readonly redDoubled: boolean;

  readonly teamScores?: TeamValues;
  readonly totalPigHeads?: TeamValues;
  readonly wins?: TeamValues;
  readonly roundNumber?: number;
  readonly dealNumber?: number;
  readonly trickNumber?: number;
  readonly firstLedSuitStatus?: FirstLedStatus;
  readonly playedCards?: readonly TrickPlay[];
  readonly handCounts?: Readonly<Record<Seat, number>>;
  readonly leaderSeat?: Seat;
  readonly revealedLights?: readonly RevealedLight[];
}

export interface DealDecisionTrace {
  readonly dealId: string;
  readonly result: DealResult;
  readonly decisions: readonly PlayDecisionTraceEntry[];
}

export interface CounterfactualOutcome {
  readonly teamScore: number;
  readonly opponentScore: number;
  readonly teamDealScore: number;
  readonly opponentDealScore: number;
  readonly settlement: RoundSettlement | null;
  readonly flags: DealSettlementFlags;
}

export interface CounterfactualComparison {
  readonly dealId: string;
  readonly decisionIndex: number;
  readonly seat: Seat;
  readonly team: Team;
  readonly trickNumber?: number;
  readonly baselineCard: CardCode;
  readonly alternativeCard: CardCode;
  readonly baselineOutcome: CounterfactualOutcome;
  readonly alternativeOutcome: CounterfactualOutcome;
  /** Change in the acting team's final score. Positive means the alternative was better. */
  readonly deltaTeamScore: number;
  /** Change in the opponent's final score. Positive means the opponent did better. */
  readonly deltaOpponentScore: number;
  /** Change in this deal's small score for the acting team. */
  readonly deltaDealScore: number;
  readonly settlementChanged: boolean;
}

export interface CounterfactualOptions extends Omit<DecisionRunOptions, 'forcedPlays'> {
  readonly baseline: DealDecisionTrace;
  readonly decisionIndex: number;
  /** Defaults to every legal card except the card chosen by the model. */
  readonly alternatives?: readonly CardCode[];
}

interface RecorderState {
  nextIndex: number;
  readonly decisions: PlayDecisionTraceEntry[];
  readonly forced: ReadonlyMap<number, CardCode>;
}

function copyContext(context: PlayDecisionContext): Omit<
  PlayDecisionTraceEntry,
  | 'index'
  | 'seat'
  | 'team'
  | 'strategyId'
  | 'strategyVersion'
  | 'configurationHash'
  | 'signalSystemId'
  | 'signalSystemVersion'
  | 'card'
  | 'reason'
  | 'wasForced'
> {
  return {
    hand: [...context.hand],
    legalCards: [...context.legalCards],
    currentTrick: [...context.currentTrick],
    capturedCards: {
      S: [...context.capturedCards.S],
      E: [...context.capturedCards.E],
      N: [...context.capturedCards.N],
      W: [...context.capturedCards.W],
    },
    litCards: [...context.litCards],
    redDoubled: context.redDoubled,
    ...(context.teamScores ? { teamScores: { ...context.teamScores } } : {}),
    ...(context.totalPigHeads ? { totalPigHeads: { ...context.totalPigHeads } } : {}),
    ...(context.wins ? { wins: { ...context.wins } } : {}),
    ...(context.roundNumber === undefined ? {} : { roundNumber: context.roundNumber }),
    ...(context.dealNumber === undefined ? {} : { dealNumber: context.dealNumber }),
    ...(context.trickNumber === undefined ? {} : { trickNumber: context.trickNumber }),
    ...(context.firstLedSuitStatus
      ? { firstLedSuitStatus: context.firstLedSuitStatus }
      : {}),
    ...(context.playedCards ? { playedCards: [...context.playedCards] } : {}),
    ...(context.handCounts
      ? { handCounts: { ...context.handCounts } }
      : {}),
    ...(context.leaderSeat ? { leaderSeat: context.leaderSeat } : {}),
    ...(context.revealedLights
      ? { revealedLights: [...context.revealedLights] }
      : {}),
  };
}

function wrapSession(
  session: StrategySession,
  seat: Seat,
  state: RecorderState,
): StrategySession {
  return {
    ...session,
    chooseLighting: (hand, context) => session.chooseLighting(hand, context),
    choosePlay: (context) => {
      const modelDecision = session.choosePlay(context);
      const index = state.nextIndex;
      state.nextIndex += 1;

      const forcedCard = state.forced.get(index);
      let card = modelDecision.card;
      let reason = modelDecision.reason;
      let wasForced = false;
      if (forcedCard !== undefined) {
        if (!context.legalCards.includes(forcedCard)) {
          throw new RangeError(
            `Cannot force ${cardLabel(forcedCard)} at decision ${index}: ` +
            'the card is not legal in that position',
          );
        }
        wasForced = true;
        if (forcedCard !== card) {
          reason = `反事实强制出牌：${cardLabel(forcedCard)}` +
            `（模型原选择 ${cardLabel(modelDecision.card)}）`;
          card = forcedCard;
        }
      }

      assertDecisionIsLegal({ card, reason }, context.legalCards);
      state.decisions.push({
        index,
        seat,
        team: teamForSeat(seat),
        strategyId: session.strategyId,
        strategyVersion: session.strategyVersion,
        configurationHash: session.configurationHash,
        ...(session.signalSystemId
          ? { signalSystemId: session.signalSystemId }
          : {}),
        ...(session.signalSystemVersion
          ? { signalSystemVersion: session.signalSystemVersion }
          : {}),
        card,
        reason,
        wasForced,
        ...copyContext(context),
      });
      return { card, reason };
    },
  };
}

function forcedPlan(forces: readonly DecisionForce[] | undefined): ReadonlyMap<number, CardCode> {
  const plan = new Map<number, CardCode>();
  for (const force of forces ?? []) {
    if (!Number.isSafeInteger(force.decisionIndex) || force.decisionIndex < 0) {
      throw new RangeError('Forced decision index must be a non-negative integer');
    }
    if (plan.has(force.decisionIndex)) {
      throw new RangeError(`Duplicate forced decision index ${force.decisionIndex}`);
    }
    plan.set(force.decisionIndex, force.card);
  }
  return plan;
}

/**
 * Runs one deal while recording every play decision.
 *
 * The recorder wraps the four supplied sessions and preserves the exact legal
 * set, public context, chosen card and model reason. It does not inspect hidden
 * information or mutate the rule engine.
 */
export async function runDealWithTrace(
  options: DecisionRunOptions,
): Promise<DealDecisionTrace> {
  const state: RecorderState = {
    nextIndex: 0,
    decisions: [],
    forced: forcedPlan(options.forcedPlays),
  };
  const sessions = await Promise.all(
    SEATS.map((seat) => options.sessions[seat]()),
  );
  const strategies = Object.fromEntries(
    SEATS.map((seat, index) => [
      seat,
      wrapSession(sessions[index] as StrategySession, seat, state),
    ]),
  ) as Record<Seat, StrategySession>;

  const result = await DealRunner.run({
    setup: options.setup,
    strategies,
    lightingMode: options.lightingMode,
    fastFinish: options.fastFinish,
    seed: options.seed,
  });

  return {
    dealId: options.setup.dealId,
    result,
    decisions: state.decisions,
  };
}

function outcomeFor(result: DealResult, team: Team): CounterfactualOutcome {
  const opponent: Team = team === 'A' ? 'B' : 'A';
  return {
    teamScore: result.teamScoresAfter[team],
    opponentScore: result.teamScoresAfter[opponent],
    teamDealScore: result.score.teams[team],
    opponentDealScore: result.score.teams[opponent],
    settlement: result.roundSettlement
      ? structuredClone(result.roundSettlement)
      : null,
    flags: { ...result.flags },
  };
}

function sameDecisionContext(
  expected: PlayDecisionTraceEntry,
  actual: PlayDecisionTraceEntry,
): boolean {
  return expected.seat === actual.seat &&
    expected.hand.length === actual.hand.length &&
    expected.hand.every((card, index) => card === actual.hand[index]) &&
    expected.legalCards.length === actual.legalCards.length &&
    expected.legalCards.every((card, index) => card === actual.legalCards[index]) &&
    expected.currentTrick.length === actual.currentTrick.length &&
    expected.currentTrick.every((play, index) =>
      play.seat === actual.currentTrick[index]?.seat &&
      play.card === actual.currentTrick[index]?.card
    ) &&
    expected.trickNumber === actual.trickNumber;
}

function settlementKey(settlement: RoundSettlement | null): string {
  if (!settlement) return 'unsettled';
  return [
    settlement.reason,
    settlement.result,
    settlement.status.A ?? '-',
    settlement.status.B ?? '-',
    settlement.pigHeads.A,
    settlement.pigHeads.B,
  ].join(':');
}

/**
 * Re-runs a deal from the start, forcing one alternative card at a recorded
 * decision point, and compares the final settlement with the baseline run.
 *
 * This is a one-step counterfactual under a fixed continuation policy. The
 * rerun is deterministic because the same deal, seating, lighting and sessions
 * are replayed. Every alternative is evaluated in its own fresh deal.
 */
export async function runCounterfactualDecision(
  options: CounterfactualOptions,
): Promise<readonly CounterfactualComparison[]> {
  const target = options.baseline.decisions.find(
    (decision) => decision.index === options.decisionIndex,
  );
  if (!target) {
    throw new RangeError(`Decision ${options.decisionIndex} is not present in the baseline trace`);
  }
  const alternatives = options.alternatives ??
    target.legalCards.filter((card) => card !== target.card);
  const unique = [...new Set(alternatives)];
  for (const card of unique) {
    if (!target.legalCards.includes(card)) {
      throw new RangeError(
        `Alternative ${cardLabel(card)} is not legal at decision ${target.index}`,
      );
    }
  }

  const comparisons: CounterfactualComparison[] = [];
  const baselineOutcome = outcomeFor(options.baseline.result, target.team);
  const baselineSettlement = settlementKey(options.baseline.result.roundSettlement);

  for (const alternative of unique) {
    const forced = await runDealWithTrace({
      setup: options.setup,
      sessions: options.sessions,
      lightingMode: options.lightingMode,
      fastFinish: options.fastFinish,
      seed: options.seed,
      forcedPlays: [{ decisionIndex: target.index, card: alternative }],
    });
    const forcedTarget = forced.decisions.find(
      (decision) => decision.index === target.index,
    );
    if (!forcedTarget || !sameDecisionContext(target, forcedTarget)) {
      throw new Error(
        `Counterfactual replay diverged before decision ${target.index}; ` +
        'the baseline and forced run must share the same prefix',
      );
    }

    const alternativeOutcome = outcomeFor(forced.result, target.team);
    comparisons.push({
      dealId: options.baseline.dealId,
      decisionIndex: target.index,
      seat: target.seat,
      team: target.team,
      ...(target.trickNumber === undefined ? {} : { trickNumber: target.trickNumber }),
      baselineCard: target.card,
      alternativeCard: alternative,
      baselineOutcome,
      alternativeOutcome,
      deltaTeamScore: alternativeOutcome.teamScore - baselineOutcome.teamScore,
      deltaOpponentScore: alternativeOutcome.opponentScore - baselineOutcome.opponentScore,
      deltaDealScore: alternativeOutcome.teamDealScore - baselineOutcome.teamDealScore,
      settlementChanged:
        baselineSettlement !== settlementKey(forced.result.roundSettlement),
    });
  }
  return comparisons;
}
