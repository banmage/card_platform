import type { CardCode, Suit } from '@card-platform/pig-domain';
import type { LightingPosture } from './posture';

export type LightGrade = 'S' | 'A' | 'B' | 'C' | 'D' | 'V';

/** Policy-layer recommendation, separate from hard-rule legality. */
export type LightingRecommendation =
  | 'force'
  | 'recommend'
  | 'neutral'
  | 'forbid'
  | 'not_recommended';

/** V1.8 §8.2/§8.5 route labels used in explanations and route warnings. */
export type LightingRoute =
  | 'collectSheep'
  | 'sellSheep'
  | 'collectHearts'
  | 'sellHeartAce'
  | 'sellHearts'
  | 'gambleHeartAce'
  | 'soloTransformer'
  | 'longTransformer'
  | 'sellPig'
  | 'clearSuitPig'
  | 'singlePigGamble'
  | 'none';

/** Which side should win the trick for a lit key card to be safe. */
export type LightingExitTarget = 'opponent' | 'team';

export type LightingExitRoute = 'void' | 'shortSuit' | 'lowExit' | 'longSuit' | 'none';

/** V1.8.1 structural shedding estimate; heuristic, not a calibrated probability. */
export interface LightingExitEstimate {
  readonly card: CardCode;
  readonly target: LightingExitTarget;
  readonly probability: number;
  readonly route: LightingExitRoute;
  readonly windowCount: number;
  readonly windowRate: number;
  readonly keyLength: number;
  readonly keyOutside: number;
  readonly lowExitCount: number;
  readonly reasons: readonly string[];
  readonly heuristic: true;
  readonly calibrated: false;
}

export type AutoRevealCertainty = 'CERTAIN_AUTO' | 'CERTAIN_NO_AUTO' | 'POSSIBLE';

export interface LightingCandidate {
  readonly card: CardCode;
  readonly grade: LightGrade;
  readonly score: number;
  /** Five-card key-suit convention: must survive posture gates and combo review. */
  readonly mandatory?: boolean;
  readonly route?: LightingRoute;
  readonly recommendation?: LightingRecommendation;
  readonly policyVetoReasons?: readonly string[];
  readonly riskWarnings?: readonly string[];
  readonly reasons: readonly string[];
}

export interface HandStructure {
  readonly suitLengths: Readonly<Record<'♠' | '♥' | '♦' | '♣', number>>;
  readonly hearts: number;
  readonly diamonds: number;
  readonly spades: number;
  readonly clubs: number;
  readonly hasHeartA: boolean;
  readonly hasHeartK: boolean;
  readonly hasHeartQ: boolean;
  readonly hasHeartJ: boolean;
  readonly hasDiamondA: boolean;
  readonly hasDiamondK: boolean;
  readonly hasDiamondQ: boolean;
  readonly hasSpadeA: boolean;
  readonly hasSpadeK: boolean;
  readonly hasClubA: boolean;
  readonly hasClubK: boolean;
  readonly scoringCardsExcludingTransformer: number;
  readonly singleSpade: boolean;
}

/** V1.8 §9.3: auto-reveal effect for the viewer's candidate set. */
export interface AutoRevealEffect {
  /** `CERTAIN_NO_AUTO` is unreachable while other submissions are hidden. */
  readonly certainty: AutoRevealCertainty;
  /** Only non-empty for CERTAIN_AUTO; cards the viewer holds but did not submit. */
  readonly forcedAutoCards: readonly CardCode[];
  /**
   * Only set when a probability is actually derivable from public information.
   * Hidden lighting never reveals other submissions, so this stays undefined
   * for `POSSIBLE` instead of fabricating a point estimate.
   */
  readonly autoRevealProbability?: number;
  readonly ci?: readonly [number, number];
  /** Public lower bound only: always 0 during hidden lighting. */
  readonly submittedCardsByOthers: number;
  /** Always every other seat during hidden lighting; none are known settled. */
  readonly pendingOtherSeats: readonly string[];
}

/** Structural hand-safety view (V1.8 §6.2); not a probability. */
export interface SuitSafety {
  readonly length: number;
  readonly controls: number;
  readonly protectedExits: number;
  readonly middleCards: number;
  readonly selfCaptureRisk: number;
}

export interface HandSafetyProfile {
  readonly global: {
    readonly selfCaptureRisk: number;
    readonly forcedCaptureRisk: number;
    readonly exitFailureRisk: number;
    readonly middleExposure: number;
    readonly entryDeficit: number;
    readonly controlDeficit: number;
    readonly opponentFullRedPressure: number;
    readonly varianceExposure: number;
  };
  readonly bySuit: Readonly<Record<Suit, SuitSafety>>;
}

export interface LightingCandidateEvaluation extends LightingCandidate {
  readonly route: LightingRoute;
  readonly recommendation: LightingRecommendation;
  readonly heuristic: true;
  readonly policyVetoReasons: readonly string[];
  readonly riskWarnings: readonly string[];
  /** Candidate set ∪ forced auto-reveal cards for this single candidate. */
  readonly effectiveSet: readonly CardCode[];
  readonly autoReveal: AutoRevealEffect;
  /** V1.8.1 shedding estimate used by the route/grade explanation. */
  readonly exit: LightingExitEstimate;
}

export interface LightingEvaluation {
  readonly candidates: readonly LightingCandidateEvaluation[];
  readonly selected: readonly CardCode[];
  readonly reasons: readonly string[];
  readonly posture: LightingPosture;
  readonly fiveCardConvention: boolean;
  readonly maxRecommendedCount: number;
  readonly leaderUnknown: boolean;
  readonly heuristic: true;
  readonly degradedMode: 'NO_UTILITY';
  readonly autoReveal: AutoRevealEffect;
  readonly effectiveSelected: readonly CardCode[];
  readonly handSafety: HandSafetyProfile;
  readonly riskWarnings: readonly string[];
}
