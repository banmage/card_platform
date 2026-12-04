import {
  HEART_A,
  PIG,
  SHEEP,
  SEATS,
  assertDeckComplete,
  TRANSFORMER,
  cardRank,
  cardSuit,
  type CardCode,
  type Seat,
} from './cards';
import type { RevealedLight } from './lighting';

const HEART_VALUES: Readonly<Record<number, number>> = {
  2: 0,
  3: 0,
  4: 0,
  5: -10,
  6: -10,
  7: -10,
  8: -10,
  9: -10,
  10: -10,
  11: -20,
  12: -30,
  13: -40,
  14: -50,
};
const HEART_CARDS = Array.from({ length: 13 }, (_, index) => index + 13);
const SCORING_CARD_SET = new Set<CardCode>([PIG, SHEEP, TRANSFORMER, ...HEART_CARDS]);
const LIGHTABLE_CARD_SET = new Set<CardCode>([PIG, SHEEP, TRANSFORMER, HEART_A]);

export type Team = 'A' | 'B';
export type TeamValues = Record<Team, number>;

export interface PlayerScoreBreakdown {
  readonly seat: Seat;
  readonly baseScore: number;
  readonly lightingAdjustment: number;
  readonly fullRedAdjustment: number;
  readonly pigAdjustment: number;
  readonly transformerAdjustment: number;
  readonly finalScore: number;
  readonly transformerMultiplier: 1 | 2 | 4;
  readonly isSoloTransformer: boolean;
}

export interface DealScore {
  readonly isSlam: boolean;
  readonly slamSeat: Seat | null;
  readonly slamAllLit: boolean;
  readonly players: Readonly<Record<Seat, PlayerScoreBreakdown>>;
  readonly teams: TeamValues;
}

export function teamForSeat(seat: Seat): Team {
  return seat === 'S' || seat === 'N' ? 'A' : 'B';
}

export function isScoringCard(card: CardCode): boolean {
  return SCORING_CARD_SET.has(card);
}

function hasCard(cards: readonly CardCode[], target: CardCode): boolean {
  return cards.includes(target);
}

function isSlamCollection(cards: readonly CardCode[]): boolean {
  return hasCard(cards, PIG) &&
    hasCard(cards, SHEEP) &&
    hasCard(cards, TRANSFORMER) &&
    HEART_CARDS.every((card) => cards.includes(card));
}

function sumHearts(cards: readonly CardCode[], redDoubled: boolean): number {
  return cards.reduce((sum, card) => {
    if (cardSuit(card) !== '♥') return sum;
    const value = HEART_VALUES[cardRank(card)];
    if (value === undefined) throw new Error(`Missing score for heart card ${card}`);
    return sum + value * (redDoubled ? 2 : 1);
  }, 0);
}

export function calculateDealScore(
  capturedCards: Readonly<Record<Seat, readonly CardCode[]>>,
  originalHands: Readonly<Record<Seat, readonly CardCode[]>>,
  revealedLights: readonly RevealedLight[],
): DealScore {
  for (const seat of SEATS) {
    if (capturedCards[seat].length > 52) {
      throw new RangeError(`Captured cards for ${seat} exceed a full deck`);
    }
    if (originalHands[seat].length !== 13) {
      throw new Error(`Original hand must contain 13 cards for seat ${seat}`);
    }
  }
  assertDeckComplete(SEATS.flatMap((seat) => capturedCards[seat]));
  assertDeckComplete(SEATS.flatMap((seat) => originalHands[seat]));
  const lightSet = new Set<CardCode>();
  for (const { card } of revealedLights) {
    if (!LIGHTABLE_CARD_SET.has(card)) throw new Error(`Card ${card} cannot be lit`);
    if (lightSet.has(card)) throw new Error(`Duplicate revealed light for card ${card}`);
    lightSet.add(card);
  }
  const cardsBySeat = Object.fromEntries(
    SEATS.map((seat) => [seat, capturedCards[seat]]),
  ) as Record<Seat, readonly CardCode[]>;
  const slamSeat = SEATS.find((seat) => isSlamCollection(cardsBySeat[seat])) ?? null;
  const redDoubled = lightSet.has(HEART_A);
  const slamAllLit = [PIG, SHEEP, TRANSFORMER, HEART_A].every((card) => lightSet.has(card));
  const emptyBreakdowns = Object.fromEntries(
    SEATS.map((seat) => [seat, {
      seat,
      baseScore: 0,
      lightingAdjustment: 0,
      fullRedAdjustment: 0,
      pigAdjustment: 0,
      transformerAdjustment: 0,
      finalScore: 0,
      transformerMultiplier: 1,
      isSoloTransformer: false,
    }]),
  ) as Record<Seat, PlayerScoreBreakdown>;

  if (slamSeat) {
    return {
      isSlam: true,
      slamSeat,
      slamAllLit,
      players: emptyBreakdowns,
      teams: { A: 0, B: 0 },
    };
  }

  const players = {} as Record<Seat, PlayerScoreBreakdown>;
  for (const seat of SEATS) {
    const cards = cardsBySeat[seat];
    const hasPig = hasCard(cards, PIG);
    const hasSheep = hasCard(cards, SHEEP);
    const hasTransformer = hasCard(cards, TRANSFORMER);
    const hearts = cards.filter((card) => cardSuit(card) === '♥');
    const baseScore =
      (hasPig ? -100 : 0) +
      (hasSheep ? 100 : 0) +
      sumHearts(cards, false);

    const lightingAdjustment =
      (hasPig && lightSet.has(PIG) ? -100 : 0) +
      (hasSheep && lightSet.has(SHEEP) ? 100 : 0) +
      (redDoubled ? sumHearts(cards, false) : 0);
    const heartScoreAfterLight = sumHearts(cards, redDoubled);
    const fullRedAdjustment = hearts.length === 13
      ? (redDoubled ? 400 : 200) - heartScoreAfterLight
      : 0;
    const pigLighter = revealedLights.find(({ card }) => card === PIG)?.seat;
    const originalSpadeCount = originalHands[seat]
      .filter((card) => cardSuit(card) === '♠').length;
    const pigAdjustment =
      hasPig &&
      lightSet.has(PIG) &&
      pigLighter === seat &&
      originalSpadeCount !== 1
        ? -200
        : 0;
    const scoreBeforeTransformer =
      baseScore + lightingAdjustment + fullRedAdjustment + pigAdjustment;

    let transformerAdjustment = 0;
    let transformerMultiplier: 1 | 2 | 4 = 1;
    let isSoloTransformer = false;
    if (hasTransformer) {
      const otherScoringCards = cards.filter(
        (card) => card !== TRANSFORMER && isScoringCard(card),
      );
      isSoloTransformer = otherScoringCards.length === 0;
      if (isSoloTransformer) {
        transformerAdjustment = lightSet.has(TRANSFORMER) ? 100 : 50;
      } else {
        transformerMultiplier = lightSet.has(TRANSFORMER) ? 4 : 2;
        if (scoreBeforeTransformer !== 0) {
          transformerAdjustment = scoreBeforeTransformer * (transformerMultiplier - 1);
        }
      }
    }

    const finalScore = scoreBeforeTransformer + transformerAdjustment;
    if (finalScore !==
      baseScore + lightingAdjustment + fullRedAdjustment + pigAdjustment + transformerAdjustment) {
      throw new Error(`Scoring invariant failed for seat ${seat}`);
    }
    players[seat] = {
      seat,
      baseScore,
      lightingAdjustment,
      fullRedAdjustment,
      pigAdjustment,
      transformerAdjustment,
      finalScore,
      transformerMultiplier,
      isSoloTransformer,
    };
  }

  const teams: TeamValues = {
    A: players.S.finalScore + players.N.finalScore,
    B: players.E.finalScore + players.W.finalScore,
  };
  return { isSlam: false, slamSeat: null, slamAllLit: false, players, teams };
}

export interface RoundSettlement {
  readonly pigHeads: TeamValues;
  readonly winner: Team | 'NONE';
  readonly loser: Team | 'NONE';
  readonly result: 'A_WIN' | 'B_WIN' | 'DRAW';
  readonly reason: 'THRESHOLD' | 'DEAL_LIMIT' | 'SLAM';
}

function chooseRoundResult(pigHeads: TeamValues, scores: TeamValues): {
  winner: Team | 'NONE';
  loser: Team | 'NONE';
  result: RoundSettlement['result'];
} {
  if (pigHeads.A > pigHeads.B) return { winner: 'B', loser: 'A', result: 'B_WIN' };
  if (pigHeads.B > pigHeads.A) return { winner: 'A', loser: 'B', result: 'A_WIN' };
  if (scores.A > scores.B) return { winner: 'A', loser: 'B', result: 'A_WIN' };
  if (scores.B > scores.A) return { winner: 'B', loser: 'A', result: 'B_WIN' };
  return { winner: 'NONE', loser: 'NONE', result: 'DRAW' };
}

export function settleRoundAfterDeal(
  scores: TeamValues,
  slamSeat: Seat | null,
  slamAllLit: boolean,
  dealNumber: number,
  dealLimit: number,
): RoundSettlement | null {
  if (slamSeat) {
    const winner = teamForSeat(slamSeat);
    const loser: Team = winner === 'A' ? 'B' : 'A';
    const pigHeads: TeamValues = { A: 0, B: 0 };
    pigHeads[loser] = slamAllLit ? 2 : 1;
    return {
      pigHeads,
      winner,
      loser,
      result: winner === 'A' ? 'A_WIN' : 'B_WIN',
      reason: 'SLAM',
    };
  }

  const aLow = scores.A <= -1000;
  const aHigh = scores.A >= 1000;
  const bLow = scores.B <= -1000;
  const bHigh = scores.B >= 1000;
  if (aLow && bHigh) return { pigHeads: { A: 3, B: 0 }, winner: 'B', loser: 'A', result: 'B_WIN', reason: 'THRESHOLD' };
  if (aHigh && bLow) return { pigHeads: { A: 0, B: 3 }, winner: 'A', loser: 'B', result: 'A_WIN', reason: 'THRESHOLD' };
  if (aHigh && bHigh) {
    const pigHeads = { A: 2, B: 2 };
    const result = chooseRoundResult(pigHeads, scores);
    return { pigHeads, ...result, reason: 'THRESHOLD' };
  }
  if (aLow && bLow) {
    const pigHeads = { A: 1, B: 1 };
    const result = chooseRoundResult(pigHeads, scores);
    return { pigHeads, ...result, reason: 'THRESHOLD' };
  }
  if (aLow) return { pigHeads: { A: 1, B: 0 }, winner: 'B', loser: 'A', result: 'B_WIN', reason: 'THRESHOLD' };
  if (aHigh) return { pigHeads: { A: 0, B: 2 }, winner: 'A', loser: 'B', result: 'A_WIN', reason: 'THRESHOLD' };
  if (bLow) return { pigHeads: { A: 0, B: 1 }, winner: 'A', loser: 'B', result: 'A_WIN', reason: 'THRESHOLD' };
  if (bHigh) return { pigHeads: { A: 2, B: 0 }, winner: 'B', loser: 'A', result: 'B_WIN', reason: 'THRESHOLD' };

  if (dealNumber < dealLimit) return null;
  if (scores.A < scores.B) {
    return { pigHeads: { A: 1, B: 0 }, winner: 'B', loser: 'A', result: 'B_WIN', reason: 'DEAL_LIMIT' };
  }
  if (scores.B < scores.A) {
    return { pigHeads: { A: 0, B: 1 }, winner: 'A', loser: 'B', result: 'A_WIN', reason: 'DEAL_LIMIT' };
  }
  return {
    pigHeads: { A: 1, B: 1 },
    winner: 'NONE',
    loser: 'NONE',
    result: 'DRAW',
    reason: 'DEAL_LIMIT',
  };
}

export interface MatchSettlement {
  readonly winner: Team | 'NONE';
  readonly loser: Team | 'NONE';
  readonly basis: 'TOTAL_PIG_HEADS' | 'LAST_ROUND_PIG_HEADS' | 'LAST_ROUND_SMALL_SCORE' | 'DRAW';
}

export function settleMatch(
  totalPigHeads: TeamValues,
  lastRoundPigHeads: TeamValues,
  lastRoundScores: TeamValues,
): MatchSettlement {
  if (totalPigHeads.A !== totalPigHeads.B) {
    const winner = totalPigHeads.A < totalPigHeads.B ? 'A' : 'B';
    return { winner, loser: winner === 'A' ? 'B' : 'A', basis: 'TOTAL_PIG_HEADS' };
  }
  if (lastRoundPigHeads.A !== lastRoundPigHeads.B) {
    const winner = lastRoundPigHeads.A < lastRoundPigHeads.B ? 'A' : 'B';
    return { winner, loser: winner === 'A' ? 'B' : 'A', basis: 'LAST_ROUND_PIG_HEADS' };
  }
  if (lastRoundScores.A !== lastRoundScores.B) {
    const winner = lastRoundScores.A > lastRoundScores.B ? 'A' : 'B';
    return { winner, loser: winner === 'A' ? 'B' : 'A', basis: 'LAST_ROUND_SMALL_SCORE' };
  }
  return { winner: 'NONE', loser: 'NONE', basis: 'DRAW' };
}
