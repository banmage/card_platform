import type { CardCode } from '@card-platform/pig-domain';

export type LightGrade = 'S' | 'A' | 'B' | 'C' | 'D' | 'V';

export interface LightingCandidate {
  readonly card: CardCode;
  readonly grade: LightGrade;
  readonly score: number;
  /** Five-card key-suit convention: must survive posture gates and combo review. */
  readonly mandatory?: boolean;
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

export interface LightingEvaluation {
  readonly candidates: readonly LightingCandidate[];
  readonly reasons: readonly string[];
}
