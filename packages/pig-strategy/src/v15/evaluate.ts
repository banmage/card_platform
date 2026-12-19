import {
  ALL_CARDS,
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

/**
 * Probability-weighted value of the transformer alone in a candidate trick.
 *
 * The planner must not price a transformer donation by the single most likely
 * winner: e.g. a low club may leave the transformer with a solo opponent 75%
 * of the time and with a heavily negative opponent 25% of the time. The point
 * estimate sees only the solo branch and penalises the donation, while the
 * expected outcome is strongly positive. This helper prices only the
 * transformer's multiplier effect (`withTransformer - withoutTransformer` on
 * the winner's pile), so callers can compare it with the base expected trick
 * value without pretending every future card is already known.
 */
export function expectedTransformerTeamValue(
  context: PlayDecisionContext,
  trick: readonly TrickPlay[],
  actingSeat: Seat,
  knownPlayed: ReadonlySet<CardCode>,
): number {
  if (!trick.some(({ card }) => card === TRANSFORMER)) return 0;
  const probabilities = projectTrickWinner(context, trick, knownPlayed).probabilities;
  const lit = new Set(context.litCards);
  return SEATS.reduce((total, winner) => {
    const captured = context.capturedCards[winner];
    const withTransformer = projectedSeatScore(
      [...captured, ...trick.map(({ card }) => card)],
      lit,
      context.redDoubled,
    );
    const withoutTransformer = projectedSeatScore(
      [...captured, ...trick.filter(({ card }) => card !== TRANSFORMER).map(({ card }) => card)],
      lit,
      context.redDoubled,
    );
    const delta = withTransformer - withoutTransformer;
    return total + probabilities[winner] * (isTeammate(actingSeat, winner) ? delta : -delta);
  }, 0);
}

export function isHeart(card: CardCode): boolean {
  return cardSuit(card) === '♥';
}

/**
 * Rough value of the scoring cards that are still unresolved. The estimate
 * treats the whole remaining pool as if the acting team captures it, which is
 * exactly the "if we can take the positive target, how much is left on the
 * table?" question used by P-52/P-34 endgame keep/shed decisions.
 *
 * This is a strategy estimate, not a scoring-engine result: it never changes
 * legality or multipliers, and ownership is handled by the caller's task plan.
 */
export function remainingGoodsValue(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode> = knownPlayedSet(
    context.playedCards ?? [],
    context.capturedCards,
  ),
): number {
  const seen = new Set(knownPlayed);
  for (const play of context.currentTrick) seen.add(play.card);
  const lit = new Set(context.litCards);
  return ALL_CARDS.reduce(
    (total, card) =>
      seen.has(card) ? total : total + cardValue(card, lit, context.redDoubled),
    0,
  );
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

/**
 * Count a seat's original spades. The acting seat knows its own current hand
 * and every card it has already played, so its original hand (and therefore
 * the single-spade 窝猪 exception) is public to itself even though hidden from
 * the other seats.
 */
export function originalHandSpadeCount(
  context: PlayDecisionContext,
  seat: Seat,
): number {
  const seen = new Set<CardCode>();
  let count = 0;
  const add = (card: CardCode): void => {
    if (cardSuit(card) === '♠' && !seen.has(card)) {
      seen.add(card);
      count += 1;
    }
  };
  for (const card of context.hand) add(card);
  for (const play of context.playedCards ?? []) {
    if (play.seat === seat) add(play.card);
  }
  for (const play of context.currentTrick) {
    if (play.seat === seat) add(play.card);
  }
  return count;
}

/**
 * Probability-weighted version of `trickTeamValue`.
 *
 * `projectTrickWinner(...).winner` is only the single most likely final
 * winner. Multiplying the whole trick value by that point estimate makes a
 * 54%/46% split look like a certain opponent win, which is exactly how a lit
 * pig gets dumped onto the opponent in the 54% branch and self-captured
 * (窝猪, -400) in the 46% branch. Weighting each possible winner by its public
 * probability keeps both branches priced into the base score.
 */
export function expectedTrickTeamValue(
  context: PlayDecisionContext,
  trick: readonly TrickPlay[],
  actingSeat: Seat,
  knownPlayed: ReadonlySet<CardCode>,
): number {
  const probabilities = projectTrickWinner(context, trick, knownPlayed).probabilities;
  const lit = new Set(context.litCards);
  /*
   * `projectedSeatScore` only prices the lit pig at -200. When the lighter
   * itself ends up with the pig and its original hand had more than one spade,
   * the scoring engine adds another -200 (窝猪), so the true self-capture cost
   * is -400. Price that tail here; otherwise the expected value still looks
   * mildly attractive exactly when the catastrophe is possible.
   */
  const pigLighter = context.revealedLights?.find(({ card }) => card === PIG)?.seat ??
    (lit.has(PIG) && context.hand.includes(PIG) ? actingSeat : null);
  const selfStuckPig =
    pigLighter === actingSeat &&
    context.hand.includes(PIG) &&
    originalHandSpadeCount(context, actingSeat) !== 1;
  const pigInTrick = trick.some(({ card }) => card === PIG);
  return SEATS.reduce((total, winner) => {
    let value = trickTeamValue(
      trick,
      winner,
      actingSeat,
      context.capturedCards,
      lit,
      context.redDoubled,
    );
    if (selfStuckPig && pigInTrick && winner === actingSeat) {
      value -= 200;
    }
    return total + probabilities[winner] * value;
  }, 0);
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

/**
 * True when no still-unaccounted card of the same suit outranks `card`.
 *
 * Unlike `isHighestRemaining`, this deliberately ignores the acting seat's own
 * higher unplayed cards: the partner cannot see them, so a card is only
 * "publicly boss" when every higher card of the suit has already been played,
 * captured, or otherwise publicly accounted for. Goal-oriented leads (catching
 * a lit sheep, selling goods, clearing a throw-in threat) must use this view.
 */
export function isPubliclyHighestRemaining(
  card: CardCode,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  const suit = cardSuit(card);
  const rank = cardRank(card);
  return unseenSuitCards(suit, [], knownPlayed)
    .every((unseen) => cardRank(unseen) <= rank);
}

export function suitLength(hand: readonly CardCode[], suit: Suit): number {
  return hand.filter((card) => cardSuit(card) === suit).length;
}

/**
 * Off-suit throw-in threats (投入威胁) visible from public information.
 *
 * A suit is a threat when we still hold cards there, at least one card of that
 * suit is still unseen outside our hand, and the lowest such unseen card is
 * below our lowest card. An opponent holding that lowest card can lead it; we
 * must follow with our lowest card, which still wins the trick, and are then
 * forced to lead again with our remaining cards (typically the pig or hearts).
 *
 * Hearts are excluded: with ♥A plus low hearts, hearts are the intended exit
 * suit, not a threat. Clearing the returned suits before cashing a heart exit
 * is the "no throw-in risk before shedding" requirement.
 */
export function offSuitThrowInThreats(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): Suit[] {
  const threats: Suit[] = [];
  for (const suit of ['♠', '♦', '♣'] as const) {
    const own = context.hand.filter((card) => cardSuit(card) === suit);
    if (own.length === 0) continue;
    const unseen = unseenSuitCards(suit, context.hand, knownPlayed);
    if (unseen.length === 0) continue;
    const ownLowest = Math.min(...own.map((card) => cardRank(card)));
    const unseenLowest = Math.min(...unseen.map((card) => cardRank(card)));
    if (unseenLowest < ownLowest) threats.push(suit);
  }
  return threats;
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

export interface TrickWinnerProjection {
  readonly winner: Seat;
  readonly probability: number;
  readonly probabilities: Readonly<Record<Seat, number>>;
}

function combinations(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  const m = Math.min(k, n - k);
  let result = 1;
  for (let index = 1; index <= m; index += 1) {
    result = (result * (n - m + index)) / index;
  }
  return result;
}

/**
 * Project the final winner of the current trick when seats are still to act.
 *
 * The old core fed `knownTrickWinner` a partial trick and treated the current
 * leader as the final winner. That is only correct for the last player of a
 * trick. With one or more seats still to act we must judge the *risk* that a
 * pending opponent beats the current winning card.
 *
 * The estimate uses public information only:
 * - cards already in the trick, played cards, captures and our own hand;
 * - publicly shown voids in the lead suit;
 * - remaining hand sizes from `handCounts`;
 * - owners of revealed (lit) cards when that card is a beating card.
 *
 * For each pending seat we estimate the probability that its hand contains at
 * least one unseen lead-suit card above the current winning rank, using the
 * hypergeometric share of the beating cards among the unknown hand slots. The
 * seat with the largest final-win probability becomes the projection. This is
 * deliberately a projection, not a hidden-hand assumption: it only shifts the
 * score when the public evidence says the current winner is unlikely to hold.
 */
export function projectTrickWinner(
  context: PlayDecisionContext,
  candidateTrick: readonly TrickPlay[],
  knownPlayed: ReadonlySet<CardCode>,
): TrickWinnerProjection {
  const probabilities = Object.fromEntries(
    SEATS.map((seat) => [seat, 0]),
  ) as Record<Seat, number>;

  if (candidateTrick.length === 0) {
    throw new Error('Cannot project the winner of an empty trick');
  }
  const currentWinner = knownTrickWinner(candidateTrick);
  if (candidateTrick.length >= 4) {
    probabilities[currentWinner] = 1;
    return { winner: currentWinner, probability: 1, probabilities };
  }

  const leadSuit = cardSuit(candidateTrick[0].card);
  const seen = new Set(knownPlayed);
  for (const play of candidateTrick) seen.add(play.card);
  const unseenLead = unseenSuitCards(leadSuit, context.hand, seen);
  const winRank = Math.max(
    ...candidateTrick
      .filter((play) => cardSuit(play.card) === leadSuit)
      .map((play) => cardRank(play.card)),
  );
  /*
   * 亮猪者的♠Q 不是“自愿”的可压牌。谁亮猪谁持♠Q，用它在黑桃墩上赢牌就是自己收
   * 亮猪（−400 窝猪，单张例外除外），公开信息（亮牌者 + 原始黑桃数）足以判断。
   * 若把它算成 guaranteed beater，投影会认定亮猪者 100% 反超，从而把“本轮赢家”
   * 从同伴错判成敌方：亮猪者明明可以用更小的同门牌让过，旧投影却让队友以为它
   * 必胜，于是把大红桃垫给已经收下变压器（×2）的同伴。
   */
  const pigLighter = (context.revealedLights ?? []).find((light) => light.card === PIG)?.seat;
  /*
   * If the pig is the only spade still unseen outside our hand, the lighter
   * has no smaller spade to duck with and must follow a spade lead with ♠Q.
   * Excluding the pig from the beaters is only correct while the lighter may
   * still hold another spade to duck with; once public counting proves ♠Q is
   * the last spade, it is a guaranteed winner for the lighter. Missing this
   * made the projection treat an opponent as the winner of East's ♠J lead,
   * so North donated ♣10 to South's forced ♠Q and multiplied South's lit pig
   * by ×4 (deal 1_3_1-2 trick 7).
   */
  const pigIsLastUnseenSpade = leadSuit === '♠' &&
    unseenLead.length === 1 &&
    unseenLead[0] === PIG;
  const pigCanDuck = pigLighter !== undefined &&
    originalHandSpadeCount(context, pigLighter) !== 1 &&
    !pigIsLastUnseenSpade;
  const beating = unseenLead.filter(
    (card) => cardRank(card) > winRank && !(card === PIG && pigCanDuck),
  );
  const ducking = unseenLead.filter((card) => cardRank(card) < winRank);

  const lastSeat = candidateTrick[candidateTrick.length - 1].seat;
  const lastIndex = SEATS.indexOf(lastSeat);
  const pending = Array.from(
    { length: 4 - candidateTrick.length },
    (_, offset) => SEATS[(lastIndex + 1 + offset) % SEATS.length] as Seat,
  );
  if (pending.length === 0) {
    probabilities[currentWinner] = 1;
    return { winner: currentWinner, probability: 1, probabilities };
  }

  const counts = {} as Record<Seat, number>;
  const observed = observedPlays(context);
  for (const seat of SEATS) {
    if (seat === context.seat) {
      counts[seat] = context.hand.length;
      continue;
    }
    const configured = context.handCounts?.[seat];
    counts[seat] = configured ?? Math.max(
      0,
      13 - observed.filter((play) => play.seat === seat).length,
    );
  }

  /*
   * A beating card with a public owner is a hard fact: it can only help that
   * owner. Remove it from the anonymous pool so it does not inflate every
   * pending seat's probability.
   */
  const revealedOwner = new Map<CardCode, Seat>(
    (context.revealedLights ?? []).map((light) => [light.card, light.seat]),
  );
  const hiddenBeating: CardCode[] = [];
  const guaranteed: Seat[] = [];
  for (const card of beating) {
    const owner = revealedOwner.get(card);
    if (owner === undefined) {
      hiddenBeating.push(card);
      continue;
    }
    if (pending.includes(owner) && !shownVoidIn(context, owner, leadSuit)) {
      guaranteed.push(owner);
    }
  }

  const nonVoid = SEATS.filter(
    (seat) => seat !== context.seat &&
      !shownVoidIn(context, seat, leadSuit) &&
      counts[seat] > 0,
  );
  const totalSlots = nonVoid.reduce((sum, seat) => sum + counts[seat], 0);
  /*
   * In the forced-beat (pig) branch only pending seats can still act. Seats
   * that already played are out of the decision even though they still hold
   * unknown cards; counting their slots in the anonymous pool overstates a
   * pending opponent's chance of being forced to take the pig.
   */
  const pendingTotalSlots = pending
    .filter(
      (seat) => seat !== context.seat &&
        !shownVoidIn(context, seat, leadSuit) &&
        counts[seat] > 0,
    )
    .reduce((sum, seat) => sum + counts[seat], 0);
  const beatingCount = hiddenBeating.length;

  /*
   * The pig changes the incentive to win for everyone. A seat that overtakes
   * would take the pig itself, so it ducks unless it is forced to follow with
   * a higher card. The generic "who can beat the current winner" projection
   * ignores that: when our side is winning it makes the pig look safely sold
   * to an opponent (the pig holder can then dump the lit ♠Q and self-capture
   * the 窝猪), and when an opponent is winning it gives our own partner a
   * phantom chance to "rescue" the pig that a rational partner would never
   * take. Model the forced-beat branch in both directions: every pending seat
   * outside the current winner's team stays out when it is void or holds any
   * lower lead-suit card, and is forced only when every lead-suit card it
   * holds outranks the current winner. Pending seats on the winner's team are
   * left with the current winner, since beating their own partner would not
   * change which team takes the pig.
   */
  const pigInTrick = candidateTrick.some(({ card }) => card === PIG);
  if (pigInTrick) {
    const forced = new Map<Seat, number>();
    let staysWithCurrentWinner = 1;
    for (const seat of pending) {
      if (isTeammate(currentWinner, seat)) continue;
      let probability = 0;
      if (
        !shownVoidIn(context, seat, leadSuit) &&
        counts[seat] > 0 &&
        pendingTotalSlots > 0
      ) {
        const handSize = counts[seat];
        const denominator = combinations(pendingTotalSlots, handSize);
        if (denominator > 0) {
          const noDuck = combinations(pendingTotalSlots - ducking.length, handSize);
          const noLead = combinations(
            pendingTotalSlots - ducking.length - beating.length,
            handSize,
          );
          probability = Math.max(0, Math.min(1, (noDuck - noLead) / denominator));
        }
      }
      forced.set(seat, probability);
      staysWithCurrentWinner *= 1 - probability;
    }
    probabilities[currentWinner] = staysWithCurrentWinner;
    const forcedTotal = [...forced.values()].reduce((sum, value) => sum + value, 0);
    if (forcedTotal > 0) {
      for (const [seat, probability] of forced) {
        probabilities[seat] =
          (1 - staysWithCurrentWinner) * (probability / forcedTotal);
      }
    }
    const winner = SEATS.reduce(
      (best, seat) => (probabilities[seat] > probabilities[best] ? seat : best),
      currentWinner,
    );
    return {
      winner,
      probability: probabilities[winner],
      probabilities,
    };
  }

  let noBeat = 1;
  const beat = new Map<Seat, number>();
  for (const seat of pending) {
    let probability = 0;
    if (guaranteed.includes(seat)) {
      probability = 1;
    } else if (
      !shownVoidIn(context, seat, leadSuit) &&
      counts[seat] > 0 &&
      beatingCount > 0 &&
      totalSlots > 0
    ) {
      const denominator = combinations(totalSlots, beatingCount);
      const numerator = combinations(totalSlots - counts[seat], beatingCount);
      probability = denominator > 0 ? 1 - numerator / denominator : 0;
      probability = Math.max(0, Math.min(1, probability));
    }
    beat.set(seat, probability);
    noBeat *= 1 - probability;
  }

  probabilities[currentWinner] = noBeat;
  const beatTotal = [...beat.values()].reduce((sum, value) => sum + value, 0);
  if (beatTotal > 0) {
    for (const [seat, probability] of beat) {
      probabilities[seat] = (1 - noBeat) * (probability / beatTotal);
    }
  }

  const winner = SEATS.reduce(
    (best, seat) => (probabilities[seat] > probabilities[best] ? seat : best),
    currentWinner,
  );
  return {
    winner,
    probability: probabilities[winner],
    probabilities,
  };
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

export type SuitParity = 'EVEN' | 'ODD' | 'UNKNOWN';

export interface PartnerShortSuitProfile {
  /** Suit of partner's first lead when it was not a spade lead. */
  readonly suit: Suit;
  readonly firstLead: CardCode;
  /** Public cards partner has shown in `suit`, in play order. */
  readonly shownCards: readonly CardCode[];
  readonly shownCount: number;
  /** 先大后小 = EVEN, 先小后大 = ODD. */
  readonly parity: SuitParity;
  /** Short-suit estimate: even -> 2, odd -> 3; 2 when not yet readable. */
  readonly inferredLength: number;
  /** Partner has publicly emptied the short suit. */
  readonly emptied: boolean;
  /** Public discard / expected-shortest other suit for the big-card route. */
  readonly secondShortSuit: Suit | null;
  readonly secondShortEmptied: boolean;
}

/** Completed and current leads in public play order. */
export function publicLeads(context: PlayDecisionContext): readonly TrickPlay[] {
  return observedPlays(context).filter((_, index) => index % 4 === 0);
}

/** Public plays by one seat in one suit, in chronological order. */
export function seatSuitPlays(
  context: PlayDecisionContext,
  seat: Seat,
  suit: Suit,
): readonly TrickPlay[] {
  return observedPlays(context).filter(
    (play) => play.seat === seat && cardSuit(play.card) === suit,
  );
}

/**
 * Count-parity signal from the first two public cards of a suit: leading or
 * playing the larger card first signals an even count, the smaller first an
 * odd count. It is a public read, not a hidden-hand assumption.
 */
export function suitCountParity(cards: readonly CardCode[]): SuitParity {
  if (cards.length < 2) return 'UNKNOWN';
  const first = cardRank(cards[0]);
  const second = cardRank(cards[1]);
  if (first === second) return 'UNKNOWN';
  return first > second ? 'EVEN' : 'ODD';
}

/**
 * Public plays by `seat` in `suit`, paired with whether the play was a lead
 * or follow in that suit (as opposed to an off-suit discard). A 2 discarded
 * off-suit is not evidence that the discarded suit itself is now empty.
 */
function seatSuitObservations(
  context: PlayDecisionContext,
  seat: Seat,
  suit: Suit,
): readonly { readonly card: CardCode; readonly inSuit: boolean }[] {
  const plays = observedPlays(context);
  const observations: { card: CardCode; inSuit: boolean }[] = [];
  for (let index = 0; index < plays.length; index += 1) {
    const play = plays[index];
    if (play.seat !== seat || cardSuit(play.card) !== suit) continue;
    const trickStart = index - (index % 4);
    const lead = plays[trickStart];
    const inSuit = lead !== undefined && cardSuit(lead.card) === suit;
    observations.push({ card: play.card, inSuit });
  }
  return observations;
}

/**
 * True when public facts prove (or, for the short-suit convention, strongly
 * signal) that `seat` has emptied `suit`: a shown void, a 2 as the last
 * in-suit public card, or the shown in-suit count reaching the
 * parity-inferred length.
 */
export function seatEmptiedSuit(
  context: PlayDecisionContext,
  seat: Seat,
  suit: Suit,
): boolean {
  if (shownVoidIn(context, seat, suit)) return true;
  const observations = seatSuitObservations(context, seat, suit);
  const inSuit = observations.filter((entry) => entry.inSuit);
  if (inSuit.length === 0) return false;
  if (cardRank(inSuit[inSuit.length - 1].card) === 2) return true;
  const parity = suitCountParity(inSuit.map((entry) => entry.card));
  if (parity === 'EVEN' && inSuit.length >= 2) return true;
  if (parity === 'ODD' && inSuit.length >= 3) return true;
  return inSuit.length >= 3;
}

/** True when an unseen card outside our hand can still beat `card`. */
export function canUnseenCardBeat(
  card: CardCode,
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  const suit = cardSuit(card);
  const rank = cardRank(card);
  return unseenSuitCards(suit, context.hand, knownPlayed)
    .some((unseen) => cardRank(unseen) > rank);
}

/**
 * P-71 同伴首次上手非黑桃首引：读取同伴短套、张数奇偶、是否打光以及
 * 次短花色。只读取公开出牌，不查看隐藏手牌。
 */
export function partnerShortSuitProfile(
  context: PlayDecisionContext,
  partner: Seat,
): PartnerShortSuitProfile | null {
  const leads = observedPlays(context).filter(
    (play, index) => index % 4 === 0 && play.seat === partner,
  );
  const first = leads[0];
  if (first === undefined) return null;
  const suit = cardSuit(first.card);
  if (suit === '♠') return null;

  const plays = seatSuitPlays(context, partner, suit);
  const cards = plays.map((play) => play.card);
  const inSuitCards = seatSuitObservations(context, partner, suit)
    .filter((entry) => entry.inSuit)
    .map((entry) => entry.card);
  const parity = suitCountParity(inSuitCards);
  const inferredLength = parity === 'ODD' ? 3 : parity === 'EVEN' ? 2 : 2;
  const emptied = seatEmptiedSuit(context, partner, suit);

  /*
   * Prefer a suit partner has actually discarded while void: that is the
   * public second-short signal created after the first short suit is emptied.
   * Otherwise estimate the shortest remaining suit from unseen cards and our
   * own hand without assuming any hidden distribution.
   */
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const voidDiscardCounts = new Map<Suit, number>();
  const observed = observedPlays(context);
  for (let index = 0; index + 1 < observed.length; index += 4) {
    const leadSuit = cardSuit(observed[index].card);
    for (let offset = 1; offset < 4 && index + offset < observed.length; offset += 1) {
      const play = observed[index + offset];
      if (play.seat !== partner) continue;
      if (cardSuit(play.card) === leadSuit) continue;
      const discardSuit = cardSuit(play.card);
      if (discardSuit === suit) continue;
      voidDiscardCounts.set(
        discardSuit,
        (voidDiscardCounts.get(discardSuit) ?? 0) + 1,
      );
    }
  }
  let secondShortSuit: Suit | null = null;
  let bestDiscardCount = 0;
  for (const [candidate, count] of voidDiscardCounts) {
    if (count > bestDiscardCount) {
      secondShortSuit = candidate;
      bestDiscardCount = count;
    }
  }
  if (secondShortSuit === null) {
    const partnerShown = observed.filter((play) => play.seat === partner).length;
    const partnerRemaining =
      context.handCounts?.[partner] ?? Math.max(0, 13 - partnerShown);
    const totalUnseen = (['♠', '♥', '♦', '♣'] as const).reduce(
      (total, entry) => total + unseenSuitCards(entry, context.hand, knownPlayed).length,
      0,
    );
    let shortestEstimate = Number.POSITIVE_INFINITY;
    for (const candidate of ['♠', '♥', '♦', '♣'] as const) {
      if (candidate === suit) continue;
      const shown = seatSuitPlays(context, partner, candidate).length;
      const unseen = unseenSuitCards(candidate, context.hand, knownPlayed).length;
      const estimate = shown + (
        totalUnseen <= 0 ? 0 : (partnerRemaining * unseen) / totalUnseen
      );
      if (estimate < shortestEstimate) {
        shortestEstimate = estimate;
        secondShortSuit = candidate;
      }
    }
  }

  return {
    suit,
    firstLead: first.card,
    shownCards: cards,
    shownCount: cards.length,
    parity,
    inferredLength,
    emptied,
    secondShortSuit,
    secondShortEmptied: secondShortSuit !== null &&
      seatEmptiedSuit(context, partner, secondShortSuit),
  };
}

/**
 * Shown void or publicly emptied short suit: safe void-like target for
 * shedding. Only the partner's first-lead short suit (or its publicly emptied
 * second-short suit) is treated as emptied here; a bare 2 discard in another
 * suit remains a soft signal handled by partnerIntentBias.
 */
export function partnerPubliclyVoidOrEmptied(
  context: PlayDecisionContext,
  partner: Seat,
  suit: Suit,
): boolean {
  if (shownVoidIn(context, partner, suit)) return true;
  const profile = partnerShortSuitProfile(context, partner);
  if (profile === null) return false;
  if (profile.suit === suit) return profile.emptied;
  if (profile.secondShortSuit === suit) return profile.secondShortEmptied;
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
