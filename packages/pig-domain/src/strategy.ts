import type { CardCode, Seat } from './cards';
import type { FirstLedStatus, TrickPlay } from './legality';
import type { PublicLightingStatus, RevealedLight } from './lighting';
import type { TeamValues } from './scoring';

/**
 * Headless strategy boundary owned by the game domain.
 *
 * The MVP implementation lives in @card-platform/pig-strategy. Keeping the
 * interface here lets the rule/match layer stay independent from a concrete
 * strategy engine, so later declarative or remote strategies can be injected
 * without changing the game kernel.
 */
export interface LightingDecision {
  readonly cards: readonly CardCode[];
  readonly reasons: readonly string[];
  /**
   * Structured policy-layer detail. Optional so the fallback/baseline strategy
   * and older callers keep the minimal contract. It never changes legality.
   */
  readonly evaluation?: LightingDecisionEvaluation;
}

export type LightingRecommendation =
  | 'force'
  | 'recommend'
  | 'neutral'
  | 'forbid'
  | 'not_recommended';

export type AutoRevealCertainty = 'CERTAIN_AUTO' | 'CERTAIN_NO_AUTO' | 'POSSIBLE';

export interface LightingDecisionEvaluation {
  readonly heuristic: boolean;
  readonly lGrade: 'S' | 'A' | 'B' | 'C' | 'D' | 'V' | null;
  readonly recommendation: LightingRecommendation;
  readonly posture: string;
  readonly autoReveal: {
    readonly certainty: AutoRevealCertainty;
    readonly forcedAutoCards: readonly CardCode[];
    readonly autoRevealProbability?: number;
    readonly ci?: readonly [number, number];
  };
  readonly effectiveCards: readonly CardCode[];
  readonly maxRecommendedCount: number;
  readonly leaderUnknown: boolean;
  readonly candidates: readonly {
    readonly card: CardCode;
    readonly grade: 'S' | 'A' | 'B' | 'C' | 'D' | 'V';
    readonly route: string;
    readonly recommendation: LightingRecommendation;
    readonly reasons: readonly string[];
    readonly policyVetoReasons: readonly string[];
    readonly riskWarnings: readonly string[];
  }[];
  readonly riskWarnings: readonly string[];
  readonly degradedMode?: string;
}

/**
 * Receiver-facing lighting-phase observation. Contains no hidden hands and no
 * other players' unrevealed cards.
 *
 * `lightingStatus` is seat-projected: while lighting is hidden it exposes only
 * the viewer's own submission, with every other seat reported as not submitted
 * and zero cards. Never reconstruct or guess another seat's submission from
 * this field.
 */
export interface LightingContext {
  readonly seat: Seat;
  readonly teamScores: TeamValues;
  readonly totalPigHeads: TeamValues;
  readonly wins: TeamValues;
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly lightingStatus: readonly PublicLightingStatus[];
  /**
   * Public first-leader fact. On a round's first deal only the ♠3 holder can
   * know it; from the second deal on it follows the previous deal's ♠Q
   * collector. `null` means "not publicly known" and must not be guessed.
   */
  readonly firstLeader?: Seat | null;
  /** Viewer's play order relative to the first leader, if publicly known. */
  readonly leadOrderPosition?: 1 | 2 | 3 | 4 | null;
}

export interface PlayDecisionContext {
  readonly seat: Seat;
  readonly hand: readonly CardCode[];
  readonly legalCards: readonly CardCode[];
  readonly currentTrick: readonly TrickPlay[];
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly litCards: readonly CardCode[];
  readonly redDoubled: boolean;
  readonly signals?: readonly StrategyHint[];

  // V1.5-lite public observation. Optional in Phase 1 so older callers and
  // tests keep compiling; Phase 2 makes these required.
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
  readonly lightingStatus?: readonly PublicLightingStatus[];
  /**
   * Public revealed lights with their owner. `litCards` alone says which cards
   * are lit but not which seat lit them; task planning needs the owner to tell
   * "partner lit the sheep" from "opponent lit the sheep".
   */
  readonly revealedLights?: readonly RevealedLight[];
}

export interface StrategyHint {
  readonly signalId: string;
  readonly confidence: number;
  readonly publicBasis: string;
  readonly cardBias: Readonly<Partial<Record<CardCode, number>>>;
}

export interface PlayDecision {
  readonly card: CardCode;
  readonly reason: string;
}

/**
 * Recommendation result that optionally carries a structured decision trace.
 * Traces are diagnostic only; the decision card remains authoritative and is
 * still checked against the legal set by the caller.
 */
export interface PlayDecisionWithTrace {
  readonly decision: PlayDecision;
  readonly trace?: unknown;
}

export interface StrategySession {
  readonly strategyId: string;
  readonly strategyVersion: string;
  readonly configurationHash: string;
  /** Mounted play-signal system, if the session exposes one. */
  readonly signalSystemId?: string;
  readonly signalSystemVersion?: string;
  chooseLighting(hand: readonly CardCode[], context?: LightingContext): LightingDecision;
  choosePlay(context: PlayDecisionContext): PlayDecision;
  /**
   * Optional trace-capable play decision hook used by V2-family sessions. The
   * game domain reuses its normal context builder and legal-card assertion so
   * a trace can never change legality or read hidden information.
   */
  choosePlayWithTrace?(context: PlayDecisionContext): PlayDecisionWithTrace;
}

export class IllegalStrategyDecisionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IllegalStrategyDecisionError';
  }
}

export function assertDecisionIsLegal(
  decision: PlayDecision,
  legalCards: readonly CardCode[],
): void {
  if (!legalCards.includes(decision.card)) {
    throw new IllegalStrategyDecisionError(
      `Strategy chose card ${decision.card}, which is not in the legal set`,
    );
  }
}

/**
 * Safe built-in fallback. It never lights cards and always plays the first
 * legal card. This mirrors the platform requirement that a fallback baseline
 * is always available and cannot be removed.
 */
export function createFallbackStrategySession(): StrategySession {
  return Object.freeze({
    strategyId: 'fallback.baseline',
    strategyVersion: '1',
    configurationHash: 'fallback',
    chooseLighting: (): LightingDecision => ({ cards: [], reasons: ['fallback: no lighting'] }),
    choosePlay: (context: PlayDecisionContext): PlayDecision => {
      const [card] = context.legalCards;
      if (card === undefined) {
        throw new IllegalStrategyDecisionError('Fallback strategy received an empty legal set');
      }
      return { card, reason: 'fallback: first legal card' };
    },
  });
}
