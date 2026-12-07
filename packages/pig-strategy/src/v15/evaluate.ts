import {
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
  type TrickPlay,
} from '@card-platform/pig-domain';

/**
 * Shared Phase 1 evaluation helpers for the V1.5-lite play core.
 *
 * Everything here is derived from public information only: the acting seat's
 * own hand, the cards already played this deal, completed captures and the
 * current trick. Hidden hands are never accepted.
 */

const TEAMMATES: Readonly<Record<Seat, Seat>> = { S: 'N', N: 'S', E: 'W', W: 'E' };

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

export function isTeammate(left: Seat, right: Seat): boolean {
  return left === right || TEAMMATES[left] === right;
}

export function knownTrickWinner(trick: readonly TrickPlay[]): Seat {
  if (trick.length === 0) throw new Error('Cannot resolve the winner of an empty trick');
  const leadSuit = cardSuit(trick[0].card);
  let winner = trick[0];
  for (const play of trick.slice(1)) {
    if (cardSuit(play.card) === leadSuit && cardRank(play.card) > cardRank(winner.card)) {
      winner = play;
    }
  }
  return winner.seat;
}

export function cardValue(
  card: CardCode,
  litCards: ReadonlySet<CardCode>,
  redDoubled: boolean,
): number {
  if (cardSuit(card) === '♥') {
    const value = HEART_VALUES[cardRank(card)];
    if (value === undefined) throw new Error(`Missing heart value for card ${card}`);
    return value * (redDoubled ? 2 : 1);
  }
  if (card === PIG) return litCards.has(card) ? -200 : -100;
  if (card === SHEEP) return litCards.has(card) ? 200 : 100;
  return 0;
}

export function isHeart(card: CardCode): boolean {
  return cardSuit(card) === '♥';
}

export function trickRawValue(
  trick: readonly TrickPlay[],
  litCards: ReadonlySet<CardCode>,
  redDoubled: boolean,
): number {
  return trick.reduce(
    (total, play) => total + cardValue(play.card, litCards, redDoubled),
    0,
  );
}

/**
 * Signed value of the trick for the acting seat's team. Positive is good for
 * the acting team; negative means the trick would hurt it.
 *
 * The projection re-scores the winner's captured pile before and after adding
 * the trick. This is important for the transformer: its multiplier applies to
 * the winner's final score, so treating it as a zero-value card systematically
 * underestimates the tail risk of self-capture (and the benefit of dumping it
 * on an opponent with a negative pile).
 */
export function trickTeamValue(
  trick: readonly TrickPlay[],
  winner: Seat,
  actingSeat: Seat,
  capturedCards: Readonly<Record<Seat, readonly CardCode[]>>,
  litCards: ReadonlySet<CardCode>,
  redDoubled: boolean,
): number {
  const before = projectedSeatScore(capturedCards[winner], litCards, redDoubled);
  const after = projectedSeatScore(
    [...capturedCards[winner], ...trick.map(({ card }) => card)],
    litCards,
    redDoubled,
  );
  const delta = after - before;
  return isTeammate(actingSeat, winner) ? delta : -delta;
}

function sumHearts(cards: readonly CardCode[], redDoubled: boolean): number {
  return cards.reduce(
    (total, card) => {
      if (!isHeart(card)) return total;
      const value = HEART_VALUES[cardRank(card)];
      if (value === undefined) throw new Error(`Missing heart value for card ${card}`);
      return total + value * (redDoubled ? 2 : 1);
    },
    0,
  );
}

/**
 * Approximate the final deal score of one seat from its captured pile. The
 * conditional pig-light adjustment and the original-hand spade count are not
 * derivable from public play state, so they are omitted; everything else mirrors
 * `calculateDealScore`.
 */
export function projectedSeatScore(
  cards: readonly CardCode[],
  litCards: ReadonlySet<CardCode>,
  redDoubled: boolean,
): number {
  const hasPig = cards.includes(PIG);
  const hasSheep = cards.includes(SHEEP);
  const hasTransformer = cards.includes(TRANSFORMER);
  const hearts = cards.filter(isHeart);
  const baseScore =
    (hasPig ? -100 : 0) +
    (hasSheep ? 100 : 0) +
    sumHearts(hearts, false);
  const lightingAdjustment =
    (hasPig && litCards.has(PIG) ? -100 : 0) +
    (hasSheep && litCards.has(SHEEP) ? 100 : 0) +
    (redDoubled ? sumHearts(hearts, false) : 0);
  const fullRedAdjustment = hearts.length === 13
    ? (redDoubled ? 400 : 200) - sumHearts(hearts, redDoubled)
    : 0;
  const beforeTransformer = baseScore + lightingAdjustment + fullRedAdjustment;
  if (!hasTransformer) return beforeTransformer;

  // Treat the transformer as non-solo until the deal is fully scored. Early in
  // a deal the current pile often looks "solo" while later forced captures turn
  // it into a ×2/×4 multiplier; assuming solo would make an early ♣10 capture
  // look like +100 and is a major source of tail risk.
  const multiplier = litCards.has(TRANSFORMER) ? 4 : 2;
  return beforeTransformer * multiplier;
}

export function knownPlayedSet(
  playedCards: readonly TrickPlay[],
  capturedCards: Readonly<Record<Seat, readonly CardCode[]>>,
): Set<CardCode> {
  const known = new Set<CardCode>();
  for (const play of playedCards) known.add(play.card);
  for (const seat of SEATS) {
    for (const card of capturedCards[seat]) known.add(card);
  }
  return known;
}

/**
 * True when no unseen card of the same suit outranks `card`. The acting hand
 * is known, and `knownPlayed` contains both played and captured cards.
 */
export function isHighestRemaining(
  card: CardCode,
  hand: readonly CardCode[],
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  const suit = cardSuit(card);
  const rank = cardRank(card);
  for (let higher = rank + 1; higher <= 14; higher += 1) {
    const candidate = encodeCard(suit, higher);
    if (hand.includes(candidate) || knownPlayed.has(candidate)) continue;
    return false;
  }
  return true;
}

export function suitLength(hand: readonly CardCode[], suit: Suit): number {
  return hand.filter((card) => cardSuit(card) === suit).length;
}

/**
 * Public plays observed so far, deduplicated by card. Some callers pass
 * `playedCards` including the current partial trick, others only completed
 * tricks; this helper makes both shapes safe to use together.
 */
export function observedPlays(context: PlayDecisionContext): readonly TrickPlay[] {
  const result: TrickPlay[] = [];
  const seen = new Set<CardCode>();
  for (const play of [...(context.playedCards ?? []), ...context.currentTrick]) {
    if (seen.has(play.card)) continue;
    seen.add(play.card);
    result.push(play);
  }
  return result;
}

/** Suit cards that are neither in `hand` nor publicly accounted for. */
export function unseenSuitCards(
  suit: Suit,
  hand: readonly CardCode[],
  knownPlayed: ReadonlySet<CardCode>,
): CardCode[] {
  const unseen: CardCode[] = [];
  const held = new Set(hand);
  for (let rank = 2; rank <= 14; rank += 1) {
    const card = encodeCard(suit, rank);
    if (!held.has(card) && !knownPlayed.has(card)) unseen.push(card);
  }
  return unseen;
}

/** Number of cards of `suit` a seat has publicly shown this deal. */
export function shownSuitCount(
  context: PlayDecisionContext,
  seat: Seat,
  suit: Suit,
): number {
  return observedPlays(context).filter(
    (play) => play.seat === seat && cardSuit(play.card) === suit,
  ).length;
}

/**
 * True when the seat has publicly declined to follow `suit`, either in a
 * completed trick or in the current partial trick. This is enough to treat the
 * seat as void for a concrete play route; it does not infer the exact hand.
 */
export function shownVoidIn(
  context: PlayDecisionContext,
  seat: Seat,
  suit: Suit,
): boolean {
  const plays = observedPlays(context);
  const completed = plays.length - (plays.length % 4);
  for (let index = 0; index + 3 < completed; index += 4) {
    const trick = plays.slice(index, index + 4);
    const leadSuit = cardSuit(trick[0].card);
    if (leadSuit !== suit) continue;
    if (trick.some((play) => play.seat === seat && cardSuit(play.card) !== suit)) {
      return true;
    }
  }
  if (context.currentTrick.length > 1) {
    const leadSuit = cardSuit(context.currentTrick[0].card);
    if (leadSuit === suit && context.currentTrick.some(
      (play) => play.seat === seat && cardSuit(play.card) !== suit,
    )) {
      return true;
    }
  }
  return false;
}

/**
 * A diamond strictly above the sheep that is still the highest unseen diamond.
 * Such a card is a live control: wasting it while the lit sheep is unclaimed
 * throws away the only guaranteed way to overtake the sheep later.
 */
export function isSheepCaptureControl(
  card: CardCode,
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  const lit = new Set(context.litCards);
  if (!lit.has(SHEEP)) return false;
  if (knownPlayed.has(SHEEP)) return false;
  if (context.hand.includes(SHEEP)) return false;
  if (cardSuit(card) !== '♦') return false;
  if (cardRank(card) <= cardRank(SHEEP)) return false;
  return isHighestRemaining(card, context.hand, knownPlayed);
}
