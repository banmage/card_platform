import type {
  CardCode,
  PlayDecisionContext,
  Seat,
  Suit,
} from '@card-platform/pig-domain';

/**
 * Phase-1 implementation of the V1.4 dynamic analysis model.
 *
 * The model keeps the document's dependency direction:
 *   public state + evidence -> sampled worlds -> features/probabilities -> decision
 *
 * It deliberately stays a pure, deterministic function of `PlayDecisionContext`.
 * No hidden hand is read and no module-level mutable state is kept.
 */

export type HandPhase = 'opening' | 'middle' | 'endgame';

export type KeyCardId = 'PIG_SQ' | 'SHEEP_DJ' | 'TRANSFORMER_C10' | 'HEART_A';

export type KeyCardLocation = 'MY_HAND' | 'PLAYED' | 'REVEALED_OTHER' | 'UNKNOWN';

export interface ControlFeatures {
  readonly staticPower: number;
  readonly topCardControl: number;
  readonly consecutiveControl: number;
  readonly suitLengthControl: number;
  readonly activeEntryControl: number;
  readonly followEntryControl: number;
}

export interface SuitEscapeFeatures {
  readonly relativeLowCount: number;
  readonly protectedRelativeLowCount: number;
  readonly unprotectedRelativeLowCount: number;
  readonly shortSuitVoidGrade: number;
  readonly structuralLowCandidates: readonly CardCode[];
  readonly riskNotes: readonly string[];
}

export interface SuitTrapFeatures {
  readonly relativeMiddleExposure: number;
  readonly shortSuitTrapRisk: number;
}

export interface TrapFeatures {
  readonly middleExposure: number;
  readonly shortSuitTrapRisk: number;
  readonly controlDeficit: number;
  readonly entryDeficit: number;
  readonly trapDanger: number;
  readonly notes: readonly string[];
}

export interface GlobalEscapeFeatures {
  readonly voidSuitCount: number;
  readonly shortSuitVoidScore: number;
  readonly discardSlots: number;
  readonly lowSafetyTerm: number;
  readonly discardPotentialTerm: number;
  readonly staticEscapeScore: number;
  readonly candidates: readonly CardCode[];
  readonly riskNotes: readonly string[];
}

export interface SuitProfile {
  readonly suit: Suit;
  readonly holding: readonly CardCode[];
  readonly length: number;
  readonly remainingRanksDesc: readonly number[];
  readonly isCurrentTopOutstanding: boolean;
  readonly isCurrentSecondOutstanding: boolean;
  readonly isCurrentThirdOutstanding: boolean;
  readonly myHighestRank: number | null;
  readonly mySecondHighestRank: number | null;
  readonly myThirdHighestRank: number | null;
  readonly controlFeatures: ControlFeatures | null;
  readonly escapeFeatures: SuitEscapeFeatures | null;
  readonly trapFeatures: SuitTrapFeatures;
  readonly knownVoidSeats: ReadonlySet<Seat>;
  readonly isVoid: boolean;
  readonly isSingleton: boolean;
  readonly lowCount: number;
  readonly relativeLowCount: number;
  readonly guardHonors: number;
}

export interface KeyCardStatus {
  readonly cardId: KeyCardId;
  readonly location: KeyCardLocation;
  readonly isHeldByMe: boolean;
  readonly mySubmittedLight: boolean;
  readonly myRevealed: boolean;
  readonly revealedBy: Seat | null;
  readonly isAuto: boolean;
  /** The seat that collected the card, when the card has already been won. */
  readonly collectedBy: Seat | null;
}

export interface CircleHatStatus {
  readonly totalRemaining: number;
  readonly inMyHand: number;
  readonly outsideMyHand: number;
}

export interface KeyCardHeldStructure {
  readonly protection: number;
  readonly nestPigRisk: number;
  readonly sellPath: number;
}

export interface LitHighCard {
  readonly playerId: Seat;
  readonly rank: number;
}

export interface KeyCardFeatures {
  readonly keyCards: Readonly<Record<KeyCardId, KeyCardStatus>>;
  readonly pigCircle: CircleHatStatus;
  readonly sheepCircle: CircleHatStatus;
  readonly transformerHat: CircleHatStatus;
  readonly heldStructure: Partial<Record<KeyCardId, KeyCardHeldStructure>>;
  readonly firstLeadPlayed: Readonly<Record<Suit, boolean>>;
  readonly litHighCardsBySuit: Readonly<Partial<Record<Suit, readonly LitHighCard[]>>>;
  readonly knownVoidSeats: Readonly<Record<Suit, ReadonlySet<Seat>>>;
}

export type FullRedLabel =
  | 'strong-structure'
  | 'medium-structure'
  | 'weak-structure'
  | 'insufficient';

export interface FullRedStructureFeature {
  readonly heartsLength: number;
  readonly hasA: boolean;
  readonly hasK: boolean;
  readonly hasQ: boolean;
  readonly hasJ: boolean;
  readonly topSequence: readonly number[];
  readonly missingHonors: readonly number[];
  readonly label: FullRedLabel;
  /**
   * Public-information feasibility: can the remaining hearts be swept by the
   * hearts still in hand after assuming opponents keep their highest hearts?
   * This is a structure flag, not a calibrated probability.
   */
  readonly sweepFeasible: boolean;
  readonly note: string;
}

export interface ControlRoute {
  readonly routeId: string;
  readonly entryCards: readonly CardCode[];
  readonly controlCards: readonly CardCode[];
  readonly targetSuit: Suit | null;
  readonly exitCards: readonly CardCode[];
  readonly requiredConditions: readonly string[];
  readonly failureConditions: readonly string[];
  readonly resourceLedger: {
    readonly controlsUsed: number;
    readonly entriesUsed: number;
    readonly exitsUsed: number;
  };
}

export interface HandRoutes {
  readonly routes: readonly ControlRoute[];
  readonly splittableControlPoints: number;
  readonly alternativeRoutes: number;
  readonly middleConsumptionOptions: number;
  readonly fallbackRoutes: number;
  readonly flexibilityScore: number;
}

export interface HandFeatures {
  readonly suitProfiles: Readonly<Record<Suit, SuitProfile>>;
  readonly controlBySuit: Readonly<Record<Suit, number | null>>;
  readonly controlScore: number;
  readonly escapeFeatures: GlobalEscapeFeatures;
  readonly trapFeatures: TrapFeatures;
  readonly keyCardFeatures: KeyCardFeatures;
  readonly fullRedStructure: FullRedStructureFeature;
  readonly routes: HandRoutes;
  readonly slamAllLit: boolean | null;
  readonly phase: HandPhase;
  readonly tricksCompleted: number;
  readonly knownInfoVersion: number;
  readonly myHand: readonly CardCode[];
  /** Hearts already in my captured pile. */
  readonly capturedHearts: number;
}

export type ActionKind = 'LEAD' | 'FOLLOW' | 'DISCARD';

export interface ObservedAction {
  readonly actionId: string;
  readonly trickIndex: number;
  readonly playerId: Seat;
  readonly card: CardCode;
  readonly leadSuit: Suit;
  readonly actionKind: ActionKind;
  readonly trick: readonly { readonly seat: Seat; readonly card: CardCode }[];
  readonly scoreContext: PlayDecisionContext;
}

export type EvidenceLevel = 'HARD' | 'SOFT' | 'CONVENTION';

export interface EvidenceItem {
  readonly evidenceId: string;
  readonly level: EvidenceLevel;
  readonly sourceAction: ObservedAction | null;
  readonly claim: string;
  readonly prior: number;
  readonly likelihoodModel: string;
  readonly revocable: boolean;
  readonly revokeCondition: string;
  readonly explanationSetId?: string;
}

export interface ConventionEvidence {
  readonly conventionId: string;
  readonly name: string;
  readonly inferredContent: string;
  readonly reliability: number;
  readonly sourceAction: ObservedAction;
  readonly claim: string;
}

export interface EvidenceLog {
  readonly items: readonly EvidenceItem[];
  /** Hard void evidence, keyed by the suit a seat is known to be void in. */
  readonly hardVoids: Readonly<Record<Suit, ReadonlySet<Seat>>>;
  readonly softActions: readonly ObservedAction[];
  readonly conventions: readonly ConventionEvidence[];
  readonly version: number;
}

export interface SampledWorld {
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly hardConsistent: boolean;
}

export interface WeightedWorld {
  readonly world: SampledWorld;
  /** Normalised sampling weight in [0, 1]. */
  readonly weight: number;
  /** Raw (un-normalised) likelihood, useful for diagnostics. */
  readonly likelihoodWeight: number;
  /** Log-space likelihood, used to avoid underflow across many soft actions. */
  readonly logLikelihoodWeight?: number;
}

export type ProbabilityQuality = 'HARD' | 'SOFT';

export interface ProbabilityEstimate {
  readonly value: number;
  readonly sampleCount: number;
  readonly ci95: readonly [number, number];
  readonly quality: ProbabilityQuality;
  readonly modelVersion: string;
}

export interface ProbabilitySnapshot {
  readonly viewer: Seat;
  readonly pSelfFullHearts: ProbabilityEstimate;
  readonly pSelfSlam: ProbabilityEstimate;
  readonly pSelfCapturesPig: ProbabilityEstimate;
  readonly pSelfCapturesSheep: ProbabilityEstimate;
  readonly pSelfCapturesTransformer: ProbabilityEstimate;
  readonly pSelfNestPig: ProbabilityEstimate;
  readonly pSelfForcedCaptureNextTrick: ProbabilityEstimate;
  readonly pSelfBadCaptureRemaining: ProbabilityEstimate;
  readonly pAnyOpponentFullHearts: ProbabilityEstimate;
  readonly pAnyOpponentSlam: ProbabilityEstimate;
  readonly pTeammateFullHearts: ProbabilityEstimate;
  readonly pTeammateSlam: ProbabilityEstimate;
  readonly modelVersion: string;
}

export type ExitSafetyClass = 'HARD_SAFE' | 'SOFT_SAFE' | 'HIGH_RISK';

export type SafetyBasis =
  | 'DISCARD_CANNOT_WIN'
  | 'FOLLOW_BELOW_CURRENT_WINNER'
  | 'LEAD_PROBABILISTIC'
  | 'UNKNOWN';

export interface CandidateCardFeature {
  readonly card: CardCode;
  readonly suitProfile: SuitProfile;
  readonly exitSafetyClass: ExitSafetyClass;
  readonly safetyBasis: SafetyBasis;
  readonly riskNotes: readonly string[];
  readonly routeFlexibilityImpact: number;
  readonly controlLoss: number;
  readonly keyCardRisk: number;
}

export interface CandidateOutcome {
  readonly card: CardCode;
  readonly winProbability: number;
  readonly partnerWinProbability: number;
  readonly expectedTeamTrickValue: number;
  readonly expectedSelfNegativeValue: number;
  readonly forcedNegativeCaptureProbability: number;
  readonly sampleCount: number;
}

export interface DynamicDecisionBias {
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface DynamicPlayAnalysis {
  readonly features: HandFeatures;
  readonly evidence: EvidenceLog;
  readonly worlds: readonly WeightedWorld[];
  readonly probabilities: ProbabilitySnapshot;
  readonly candidates: readonly CandidateCardFeature[];
  readonly knownCards: ReadonlySet<CardCode>;
  readonly trickIndex: number;
}

export const DYNAMIC_MODEL_VERSION = 'V1.4-lite.1';

export type { PlayDecisionContext };
