import type { CardCode, Seat } from '@card-platform/pig-domain';
import type { DealRecord, MatchGameState } from '@card-platform/pig-domain';

export type MatchViewer =
  | { readonly kind: 'SEAT'; readonly seat: Seat }
  | { readonly kind: 'OBSERVER' };

export interface MatchViewSource {
  readonly state: MatchGameState;
  /**
   * Authoritative hands owned by the server. Never serialize this object
   * directly; project it through `projectMatchView` first.
   */
  readonly hands?: Readonly<Record<Seat, readonly CardCode[]>>;
  /** Open action deadline for the viewed seat, if any. */
  readonly actionDeadline?: number | null;
  /** Stable id of the open decision for the viewed seat, if any. */
  readonly decisionId?: string | null;
  /**
   * Seat-projected lighting submission status. Callers with authoritative
   * access must pass this so hidden submissions are not copied from `state`.
   */
  readonly lightingStatus?: MatchGameState['lightingStatus'];
}

/**
 * A deal as exposed to clients. `originalHands` is withheld until the match has
 * ended; `dealSeeds` is never part of any client view.
 */
export interface PublicDealView {
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly score: DealRecord['score'];
  readonly roundSettlement: DealRecord['roundSettlement'];
  readonly litCards: DealRecord['litCards'];
  readonly playedCards: DealRecord['playedCards'];
  readonly capturedCards: DealRecord['capturedCards'];
  readonly originalHands?: DealRecord['originalHands'];
}

export interface MatchView {
  readonly phase: MatchGameState['phase'];
  readonly mode: MatchGameState['mode'];
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly dealLimit: number;
  /** Own hand for a seat viewer; `null` for observers. */
  readonly hand: readonly CardCode[] | null;
  readonly handCounts: MatchGameState['handCounts'];
  readonly capturedCards: MatchGameState['capturedCards'];
  readonly playedCards: MatchGameState['playedCards'];
  readonly currentTrick: MatchGameState['currentTrick'];
  readonly litCards: MatchGameState['litCards'];
  readonly firstLedSuitStatus: MatchGameState['firstLedSuitStatus'];
  readonly leaderSeat: Seat;
  readonly turnSeat: Seat;
  readonly trickNumber: number;
  readonly teamScores: MatchGameState['teamScores'];
  readonly totalPigHeads: MatchGameState['totalPigHeads'];
  readonly wins: MatchGameState['wins'];
  readonly lastRound: MatchGameState['lastRound'];
  readonly rounds: MatchGameState['rounds'];
  readonly deals: readonly PublicDealView[];
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly strategyConfigurationHash: string;
  readonly lightingStatus: MatchGameState['lightingStatus'];
  readonly lastDecision: MatchGameState['lastDecision'];
  /** Absolute deadline for this viewer's open decision, or null. */
  readonly actionDeadline: number | null;
  /** Open decision id for this viewer, or null. */
  readonly decisionId: string | null;
  readonly message: string;
  readonly matchResult: MatchGameState['matchResult'];
}

function projectDeal(deal: DealRecord, revealHands: boolean): PublicDealView {
  return {
    roundNumber: deal.roundNumber,
    dealNumber: deal.dealNumber,
    score: deal.score,
    roundSettlement: deal.roundSettlement,
    litCards: deal.litCards,
    playedCards: deal.playedCards,
    capturedCards: deal.capturedCards,
    ...(revealHands
      ? {
          originalHands: {
            S: [...deal.originalHands.S],
            E: [...deal.originalHands.E],
            N: [...deal.originalHands.N],
            W: [...deal.originalHands.W],
          },
        }
      : {}),
  };
}

/**
 * Build the receiver-specific match view. This is the single place where the
 * server turns authoritative state into a client payload:
 *
 * - only the viewer's seat receives a hand;
 * - observers receive no hand and no hidden information;
 * - original deal hands stay hidden until `MATCH_END`;
 * - deal seeds and internal fields never appear in the output.
 */
export function projectMatchView(source: MatchViewSource, viewer: MatchViewer): MatchView {
  const { state } = source;
  const revealHands = state.phase === 'MATCH_END';
  const hand = resolveHand(source, viewer);
  return {
    phase: state.phase,
    mode: state.mode,
    roundNumber: state.roundNumber,
    dealNumber: state.dealNumber,
    dealLimit: state.dealLimit,
    hand,
    handCounts: state.handCounts,
    capturedCards: state.capturedCards,
    playedCards: state.playedCards,
    currentTrick: state.currentTrick,
    litCards: state.litCards,
    firstLedSuitStatus: state.firstLedSuitStatus,
    leaderSeat: state.leaderSeat,
    turnSeat: state.turnSeat,
    trickNumber: state.trickNumber,
    teamScores: state.teamScores,
    totalPigHeads: state.totalPigHeads,
    wins: state.wins,
    lastRound: state.lastRound,
    rounds: state.rounds,
    deals: state.deals.map((deal) => projectDeal(deal, revealHands)),
    strategyId: state.strategyId,
    strategyVersion: state.strategyVersion,
    strategyConfigurationHash: state.strategyConfigurationHash,
    lightingStatus: source.lightingStatus ?? state.lightingStatus,
    lastDecision: state.lastDecision,
    actionDeadline: source.actionDeadline ?? null,
    decisionId: source.decisionId ?? null,
    message: state.message,
    matchResult: state.matchResult,
  };
}

function resolveHand(source: MatchViewSource, viewer: MatchViewer): readonly CardCode[] | null {
  if (viewer.kind === 'OBSERVER') return null;
  if (source.hands) return [...source.hands[viewer.seat]];
  // The current single-player engine only exposes the south hand publicly.
  return viewer.seat === 'S' ? [...source.state.hand] : [];
}

/**
 * Validate that a projected payload does not contain server-only keys. Useful
 * at the transport boundary and in tests that guard against accidental leaks.
 */
export function assertNoPrivateMatchFields(
  view: unknown,
  options: { readonly allowOriginalHands?: boolean } = {},
): void {
  const forbidden = options.allowOriginalHands
    ? ['dealSeeds', 'dealSeed']
    : ['dealSeeds', 'originalHands', 'dealSeed'];
  const stack: unknown[] = [view];
  while (stack.length > 0) {
    const current = stack.pop();
    if (Array.isArray(current)) {
      stack.push(...current);
      continue;
    }
    if (typeof current !== 'object' || current === null) continue;
    for (const [key, value] of Object.entries(current)) {
      if (forbidden.includes(key)) {
        throw new Error(`Projected match view leaks private field ${key}`);
      }
      stack.push(value);
    }
  }
}
