import {
  cardRank,
  cardSuit,
  type CardCode,
  type Seat,
  type Suit,
} from './cards';
import { isScoringCard } from './scoring';

export type FirstLedStatus = Record<Suit, 'NOT_LED' | 'LED'>;

const TIMEOUT_SUIT_ORDER: Record<Suit, number> = {
  '♠': 0,
  '♥': 1,
  '♦': 2,
  '♣': 3,
};

export interface TrickPlay {
  seat: Seat;
  card: CardCode;
}

export function getLegalCards(
  hand: readonly CardCode[],
  currentTrick: readonly TrickPlay[],
  litCards: readonly CardCode[],
  firstLedSuitStatus: FirstLedStatus,
): CardCode[] {
  if (hand.length === 0) {
    throw new Error('Cannot get legal actions for an empty hand');
  }
  if (currentTrick.length > 3) {
    throw new Error('A trick cannot contain more than three cards before this turn');
  }
  if (new Set(hand).size !== hand.length) {
    throw new Error('Hand contains duplicate cards');
  }

  for (const card of hand) cardSuit(card);
  const lit = new Set(litCards);

  if (currentTrick.length === 0) {
    const unrestricted = hand.filter((card) => {
      const suit = cardSuit(card);
      return firstLedSuitStatus[suit] === 'LED' || !lit.has(card);
    });
    return unrestricted.length > 0
      ? unrestricted
      : hand.filter((card) => lit.has(card));
  }

  const leadSuit = cardSuit(currentTrick[0].card);
  const followingSuit = hand.filter((card) => cardSuit(card) === leadSuit);
  if (followingSuit.length === 0) return [...hand];

  // R-28/R-30: on the first lead of a suit, that suit's lit key card cannot be
  // played while following either. If it is the only card left in the led
  // suit, the player must play it (R-30 forced follow).
  if (firstLedSuitStatus[leadSuit] === 'NOT_LED') {
    const unrestricted = followingSuit.filter((card) => !lit.has(card));
    if (unrestricted.length > 0) return unrestricted;
  }
  return followingSuit;
}

/**
 * Deterministic OPS-02 timeout card: prefer non-scoring cards, then the
 * smallest rank, with the fixed suit order ♠ < ♥ < ♦ < ♣ as the tie-breaker.
 */
export function pickTimeoutCard(legalCards: readonly CardCode[]): CardCode {
  if (legalCards.length === 0) {
    throw new Error('Cannot pick a timeout card from an empty legal set');
  }
  if (new Set(legalCards).size !== legalCards.length) {
    throw new Error('Legal timeout card set contains duplicates');
  }
  return [...legalCards].sort((left, right) => {
    const scoringDelta = Number(isScoringCard(left)) - Number(isScoringCard(right));
    if (scoringDelta !== 0) return scoringDelta;
    const rankDelta = cardRank(left) - cardRank(right);
    if (rankDelta !== 0) return rankDelta;
    return TIMEOUT_SUIT_ORDER[cardSuit(left)] - TIMEOUT_SUIT_ORDER[cardSuit(right)];
  })[0] as CardCode;
}

export function resolveTrickWinner(trick: readonly TrickPlay[]): Seat {
  if (trick.length !== 4) {
    throw new Error(`A complete trick must contain four cards; received ${trick.length}`);
  }
  if (new Set(trick.map(({ seat }) => seat)).size !== 4) {
    throw new Error('A trick must contain exactly one card from each seat');
  }
  if (new Set(trick.map(({ card }) => card)).size !== 4) {
    throw new Error('A trick cannot contain duplicate cards');
  }

  const leadSuit = cardSuit(trick[0].card);
  let winner = trick[0];
  for (const play of trick.slice(1)) {
    if (
      cardSuit(play.card) === leadSuit &&
      cardRank(play.card) > cardRank(winner.card)
    ) {
      winner = play;
    }
  }
  return winner.seat;
}

export const EMPTY_FIRST_LED_STATUS: FirstLedStatus = {
  '♠': 'NOT_LED',
  '♥': 'NOT_LED',
  '♦': 'NOT_LED',
  '♣': 'NOT_LED',
};
