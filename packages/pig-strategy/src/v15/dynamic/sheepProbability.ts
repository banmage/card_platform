import {
  SEATS,
  SHEEP,
  cardRank,
  cardSuit,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import { knownTrickWinner } from '../evaluate';
import type { WeightedWorld } from './types';

type SheepHands = Record<Seat, CardCode[]>;
type Trick = { seat: Seat; card: CardCode }[];

function teamOf(seat: Seat): 'A' | 'B' {
  return seat === 'S' || seat === 'N' ? 'A' : 'B';
}

function nextSeat(seat: Seat): Seat {
  return SEATS[(SEATS.indexOf(seat) + 1) % SEATS.length]!;
}

function cardsOfSuit(cards: readonly CardCode[], suit: Suit): CardCode[] {
  return cards.filter((card) => cardSuit(card) === suit);
}

function legalCardsFor(hand: readonly CardCode[], trick: Trick): CardCode[] {
  if (trick.length === 0) return [...hand];
  const leadSuit = cardSuit(trick[0]!.card);
  const follow = cardsOfSuit(hand, leadSuit);
  return follow.length > 0 ? follow : [...hand];
}

function lowestCard(cards: readonly CardCode[]): CardCode {
  return [...cards].sort((left, right) => cardRank(left) - cardRank(right))[0]!;
}

function lowestWinningCard(
  cards: readonly CardCode[],
  leadSuit: Suit,
  currentRank: number,
): CardCode | null {
  const winners = cards
    .filter(
      (card) => cardSuit(card) === leadSuit && cardRank(card) > currentRank,
    )
    .sort((left, right) => cardRank(left) - cardRank(right));
  return winners[0] ?? null;
}

function currentWinningPlay(trick: Trick): { seat: Seat; card: CardCode } {
  const leadSuit = cardSuit(trick[0]!.card);
  let winner = trick[0]!;
  for (const play of trick.slice(1)) {
    if (
      cardSuit(play.card) === leadSuit &&
      cardRank(play.card) > cardRank(winner.card)
    ) {
      winner = play;
    }
  }
  return winner;
}

function pendingSeatsAfter(seat: Seat, trick: Trick): Seat[] {
  const played = new Set(trick.map((play) => play.seat));
  played.add(seat);
  const result: Seat[] = [];
  let cursor = nextSeat(seat);
  while (result.length < 4 - played.size) {
    if (!played.has(cursor)) result.push(cursor);
    cursor = nextSeat(cursor);
  }
  return result;
}

/**
 * Very small reactive policy used only to predict how the rest of the current
 * trick finishes after a candidate card. It is deliberately shallow: it sees
 * the table and the sampled world's hands, never a full game search.
 */
function reactiveCard(
  seat: Seat,
  hands: SheepHands,
  trick: Trick,
): CardCode {
  const legal = legalCardsFor(hands[seat], trick);
  if (legal.length === 1) return legal[0]!;
  const leadSuit = cardSuit(trick[0]!.card);
  const current = currentWinningPlay(trick);
  const currentRank = cardRank(current.card);
  const currentTeam = teamOf(current.seat);
  const myTeam = teamOf(seat);
  const sheepInTrick = trick.some((play) => play.card === SHEEP);
  const pending = pendingSeatsAfter(seat, trick);
  const hasSheep = hands[seat].includes(SHEEP) && !sheepInTrick;

  if (hasSheep && leadSuit === '♦' && legal.includes(SHEEP)) {
    const safeForSheep = (rank: number): boolean => {
      const maxPendingOpponent = Math.max(
        0,
        ...pending
          .filter((other) => teamOf(other) !== myTeam)
          .map((other) =>
            cardsOfSuit(hands[other], '♦')
              .filter((card) => card !== SHEEP)
              .reduce((max, card) => Math.max(max, cardRank(card)), 0),
          ),
      );
      return rank > maxPendingOpponent;
    };
    if (currentTeam === myTeam && currentRank > cardRank(SHEEP)) {
      if (safeForSheep(currentRank)) return SHEEP;
    } else if (cardRank(SHEEP) > currentRank && safeForSheep(cardRank(SHEEP))) {
      return SHEEP;
    }
    const other = legal.filter((card) => card !== SHEEP);
    if (other.length > 0) return lowestCard(other);
    return SHEEP;
  }

  if (currentTeam !== myTeam) {
    const winning = lowestWinningCard(legal, leadSuit, currentRank);
    if (winning !== null) {
      const maxPendingOpponent = Math.max(
        0,
        ...pending
          .filter((other) => teamOf(other) !== myTeam)
          .map((other) =>
            cardsOfSuit(hands[other], leadSuit).reduce(
              (max, card) => Math.max(max, cardRank(card)),
              0,
            ),
          ),
      );
      if (maxPendingOpponent > currentRank) {
        const cover = legal
          .filter(
            (card) =>
              cardSuit(card) === leadSuit &&
              cardRank(card) > maxPendingOpponent,
          )
          .sort((left, right) => cardRank(left) - cardRank(right))[0];
        if (cover !== undefined) return cover;
      }
      return winning;
    }
  }

  if (currentTeam === myTeam) {
    const maxPendingOpponent = Math.max(
      0,
      ...pending
        .filter((other) => teamOf(other) !== myTeam)
        .map((other) =>
          cardsOfSuit(hands[other], leadSuit).reduce(
            (max, card) => Math.max(max, cardRank(card)),
            0,
          ),
        ),
    );
    /*
     * When a partner currently holds the trick that contains the sheep, a
     * seat still prefers to take the sheep itself if it can do so without
     * exposing the trick to a pending opponent. This is what makes a lit
     * sheep held by North flow to South's higher diamond instead of being
     * treated as North's permanent possession.
     */
    const sheepInCompletedTrick = trick.some((play) => play.card === SHEEP);
    const safestRank = Math.max(currentRank, maxPendingOpponent);
    if (sheepInCompletedTrick) {
      const overtake = legal
        .filter(
          (card) =>
            cardSuit(card) === leadSuit && cardRank(card) > safestRank,
        )
        .sort((left, right) => cardRank(left) - cardRank(right))[0];
      if (overtake !== undefined) return overtake;
    } else if (maxPendingOpponent > currentRank) {
      const cover = legal
        .filter(
          (card) =>
            cardSuit(card) === leadSuit &&
            cardRank(card) > maxPendingOpponent,
        )
        .sort((left, right) => cardRank(left) - cardRank(right))[0];
      if (cover !== undefined) return cover;
    }
  }

  return lowestCard(legal);
}

function predictTrickWinner(
  seat: Seat,
  card: CardCode,
  hands: SheepHands,
  trick: Trick,
): { winner: Seat; trick: Trick } {
  const completed: Trick = [...trick, { seat, card }];
  const pending = pendingSeatsAfter(seat, trick);
  for (const next of pending) {
    if (legalCardsFor(hands[next], completed).length === 0) continue;
    const nextCard = reactiveCard(next, hands, completed);
    completed.push({ seat: next, card: nextCard });
  }
  return { winner: knownTrickWinner(completed), trick: completed };
}

function predictedTeamCapturesSheep(
  seat: Seat,
  card: CardCode,
  hands: SheepHands,
  trick: Trick,
): boolean {
  const prediction = predictTrickWinner(seat, card, hands, trick);
  return (
    prediction.trick.some((play) => play.card === SHEEP) &&
    teamOf(prediction.winner) === teamOf(seat)
  );
}

function chooseWhenSheepInTrick(
  seat: Seat,
  hands: SheepHands,
  trick: Trick,
  legal: readonly CardCode[],
): CardCode {
  const leadSuit = cardSuit(trick[0]!.card);
  const current = currentWinningPlay(trick);
  const currentRank = cardRank(current.card);
  const myTeam = teamOf(seat);
  const currentTeam = teamOf(current.seat);
  const pending = pendingSeatsAfter(seat, trick);
  const maxPendingOpponent = Math.max(
    0,
    ...pending
      .filter((other) => teamOf(other) !== myTeam)
      .map((other) =>
        cardsOfSuit(hands[other], leadSuit).reduce(
          (max, card) => Math.max(max, cardRank(card)),
          0,
        ),
      ),
  );

  if (currentTeam !== myTeam) {
    const candidates = legal
      .filter(
        (card) =>
          cardSuit(card) === leadSuit && cardRank(card) > currentRank,
      )
      .sort((left, right) => cardRank(left) - cardRank(right));
    if (candidates.length > 0) {
      if (maxPendingOpponent > currentRank) {
        const cover = candidates.find(
          (card) => cardRank(card) > maxPendingOpponent,
        );
        if (cover !== undefined) return cover;
      }
      return candidates[0]!;
    }
    return lowestCard(legal);
  }

  const safeRank = Math.max(currentRank, maxPendingOpponent);
  if (current.seat !== seat) {
    const overtake = legal
      .filter(
        (card) =>
          cardSuit(card) === leadSuit && cardRank(card) > safeRank,
      )
      .sort((left, right) => cardRank(left) - cardRank(right))[0];
    if (overtake !== undefined) return overtake;
  }
  if (maxPendingOpponent > currentRank) {
    const cover = legal
      .filter(
        (card) =>
          cardSuit(card) === leadSuit && cardRank(card) > maxPendingOpponent,
      )
      .sort((left, right) => cardRank(left) - cardRank(right))[0];
    if (cover !== undefined) return cover;
  }
  return lowestCard(legal);
}

function chooseHolderCard(
  seat: Seat,
  hands: SheepHands,
  trick: Trick,
  legal: readonly CardCode[],
): CardCode {
  const myTeam = teamOf(seat);
  if (trick.length === 0) {
    if (predictedTeamCapturesSheep(seat, SHEEP, hands, trick)) {
      return SHEEP;
    }
    const nonSheep = legal.filter((card) => card !== SHEEP);
    if (nonSheep.length === 0) return SHEEP;
    const nonDiamond = nonSheep.filter((card) => cardSuit(card) !== '♦');
    return lowestCard(nonDiamond.length > 0 ? nonDiamond : nonSheep);
  }

  const leadSuit = cardSuit(trick[0]!.card);
  if (legal.includes(SHEEP)) {
    if (predictedTeamCapturesSheep(seat, SHEEP, hands, trick)) {
      return SHEEP;
    }
    const nonSheep = legal.filter((card) => card !== SHEEP);
    if (nonSheep.length > 0) {
      if (leadSuit !== '♦') {
        const nonDiamond = nonSheep.filter(
          (card) => cardSuit(card) !== '♦',
        );
        return lowestCard(nonDiamond.length > 0 ? nonDiamond : nonSheep);
      }
      return lowestCard(nonSheep);
    }
    return SHEEP;
  }

  const current = currentWinningPlay(trick);
  if (teamOf(current.seat) === myTeam) return lowestCard(legal);
  const winning = lowestWinningCard(
    legal,
    leadSuit,
    cardRank(current.card),
  );
  return winning ?? lowestCard(legal);
}

function chooseTeammateCard(
  seat: Seat,
  hands: SheepHands,
  trick: Trick,
  legal: readonly CardCode[],
): CardCode {
  const myTeam = teamOf(seat);

  if (trick.length === 0) {
    // Prefer a diamond lead that lets the lit-sheep holder dump ♦J to us.
    const diamonds = legal
      .filter((card) => cardSuit(card) === '♦')
      .sort((left, right) => cardRank(left) - cardRank(right));
    for (const card of diamonds) {
      const prediction = predictTrickWinner(seat, card, hands, trick);
      if (
        prediction.trick.some((play) => play.card === SHEEP) &&
        prediction.winner === seat
      ) {
        return card;
      }
    }
    for (const card of diamonds) {
      if (predictedTeamCapturesSheep(seat, card, hands, trick)) {
        return card;
      }
    }
    const nonDiamond = legal.filter((card) => cardSuit(card) !== '♦');
    return lowestCard(nonDiamond.length > 0 ? nonDiamond : legal);
  }

  const leadSuit = cardSuit(trick[0]!.card);
  const current = currentWinningPlay(trick);
  const currentRank = cardRank(current.card);
  const currentTeam = teamOf(current.seat);

  if (legal.includes(SHEEP)) {
    // The holder is never the teammate, but a merged branch keeps this safe.
    return lowestCard(legal);
  }

  // If any legal diamond card can create a winning trick that includes the
  // sheep, prefer taking it ourselves; otherwise let the partner take it.
  if (leadSuit === '♦' || legal.some((card) => cardSuit(card) === '♦')) {
    const diamondOptions = legal
      .filter((card) => cardSuit(card) === '♦')
      .sort((left, right) => cardRank(left) - cardRank(right));
    for (const card of diamondOptions) {
      const prediction = predictTrickWinner(seat, card, hands, trick);
      if (
        prediction.trick.some((play) => play.card === SHEEP) &&
        prediction.winner === seat
      ) {
        return card;
      }
    }
    for (const card of diamondOptions) {
      const prediction = predictTrickWinner(seat, card, hands, trick);
      if (
        prediction.trick.some((play) => play.card === SHEEP) &&
        teamOf(prediction.winner) === myTeam
      ) {
        return card;
      }
    }
  }

  if (currentTeam !== myTeam) {
    const winning = lowestWinningCard(legal, leadSuit, currentRank);
    if (winning !== null) return winning;
  }
  if (leadSuit !== '♦') {
    const nonDiamond = legal.filter((card) => cardSuit(card) !== '♦');
    if (nonDiamond.length > 0 && currentTeam === myTeam) {
      return lowestCard(nonDiamond);
    }
  }
  return lowestCard(legal);
}

function chooseOpponentCard(
  seat: Seat,
  hands: SheepHands,
  trick: Trick,
  legal: readonly CardCode[],
): CardCode {
  const myTeam = teamOf(seat);

  if (trick.length === 0) {
    const diamonds = legal
      .filter((card) => cardSuit(card) === '♦')
      .sort((left, right) => cardRank(right) - cardRank(left));
    for (const card of diamonds) {
      const prediction = predictTrickWinner(seat, card, hands, trick);
      const forcedSheep = prediction.trick.some(
        (play) => play.card === SHEEP,
      );
      if (forcedSheep && teamOf(prediction.winner) === myTeam) {
        return card;
      }
      if (cardRank(card) > cardRank(SHEEP)) {
        return card;
      }
    }
    // A low diamond lead can strip the holder when our side controls the top.
    const teammateTop = Math.max(
      0,
      ...SEATS.filter(
        (other) => other !== seat && teamOf(other) === myTeam,
      ).map((other) =>
        cardsOfSuit(hands[other], '♦').reduce(
          (max, card) => Math.max(max, cardRank(card)),
          0,
        ),
      ),
    );
    const holder = SEATS.find((other) => hands[other].includes(SHEEP));
    const holderTop =
      holder === undefined
        ? 0
        : cardsOfSuit(hands[holder], '♦').reduce(
            (max, card) => Math.max(max, cardRank(card)),
            0,
          );
    if (
      teammateTop > holderTop &&
      diamonds.length > 0 &&
      teammateTop > cardRank(SHEEP)
    ) {
      return diamonds[diamonds.length - 1]!;
    }
    const nonDiamond = legal.filter((card) => cardSuit(card) !== '♦');
    return lowestCard(nonDiamond.length > 0 ? nonDiamond : legal);
  }

  const leadSuit = cardSuit(trick[0]!.card);
  const current = currentWinningPlay(trick);
  const currentRank = cardRank(current.card);
  const currentTeam = teamOf(current.seat);

  if (legal.includes(SHEEP)) {
    return lowestCard(legal);
  }
  if (currentTeam !== myTeam) {
    const winning = lowestWinningCard(legal, leadSuit, currentRank);
    if (winning !== null) return winning;
  }
  if (leadSuit !== '♦' && currentTeam === myTeam) {
    const nonDiamond = legal.filter((card) => cardSuit(card) !== '♦');
    if (nonDiamond.length > 0) return lowestCard(nonDiamond);
  }
  return lowestCard(legal);
}

function chooseCard(
  seat: Seat,
  hands: SheepHands,
  trick: Trick,
): CardCode {
  const legal = legalCardsFor(hands[seat], trick);
  if (legal.length === 1) return legal[0]!;
  const sheepInTrick = trick.some((play) => play.card === SHEEP);
  if (sheepInTrick) {
    return chooseWhenSheepInTrick(seat, hands, trick, legal);
  }
  const sheepHolder = SEATS.find((other) => hands[other].includes(SHEEP));
  if (sheepHolder === undefined) return lowestCard(legal);
  if (seat === sheepHolder) {
    return chooseHolderCard(seat, hands, trick, legal);
  }
  if (teamOf(seat) === teamOf(sheepHolder)) {
    return chooseTeammateCard(seat, hands, trick, legal);
  }
  return chooseOpponentCard(seat, hands, trick, legal);
}

/**
 * Roll a sampled world forward to the end of the deal with a sheep-aware
 * policy and report which seat finally owns ♦J.
 *
 * The rollout is deterministic and only reads public state plus the sampled
 * world. It deliberately tracks the real seat order, follow-suit legality,
 * ♦K location and each seat's diamond length, so a teammate lit sheep can be
 * transferred to the partner's ♦A instead of being pinned to the current
 * holder.
 */
export function rolloutSheepOwner(
  context: PlayDecisionContext,
  world: WeightedWorld,
): Seat {
  for (const seat of SEATS) {
    if ((context.capturedCards[seat] ?? []).includes(SHEEP)) return seat;
  }

  const hands = Object.fromEntries(
    SEATS.map((seat) => [
      seat,
      [...(world.world.hands[seat] ?? (seat === context.seat ? context.hand : []))],
    ]),
  ) as SheepHands;
  let trick: Trick = [...context.currentTrick];
  let next: Seat =
    trick.length > 0
      ? nextSeat(trick[trick.length - 1]!.seat)
      : (context.leaderSeat ?? context.seat);
  let lastWinner: Seat = SEATS[0];

  for (let step = 0; step < 120; step += 1) {
    const hand = hands[next];
    if (hand.length === 0) {
      next = nextSeat(next);
      continue;
    }
    const card = chooseCard(next, hands, trick);
    const handIndex = hands[next].indexOf(card);
    if (handIndex >= 0) hands[next].splice(handIndex, 1);
    trick.push({ seat: next, card });
    if (trick.length === 4) {
      const winner = knownTrickWinner(trick);
      lastWinner = winner;
      if (trick.some((play) => play.card === SHEEP)) return winner;
      trick = [];
      next = winner;
    } else {
      next = nextSeat(next);
    }
  }
  return lastWinner;
}

export function estimateFinalSheepShares(
  context: PlayDecisionContext,
  worlds: readonly WeightedWorld[],
): Record<Seat, number> {
  const shares = Object.fromEntries(
    SEATS.map((seat) => [seat, 0]),
  ) as Record<Seat, number>;

  for (const seat of SEATS) {
    if ((context.capturedCards[seat] ?? []).includes(SHEEP)) {
      shares[seat] = 1;
      return shares;
    }
  }

  const totals = Object.fromEntries(
    SEATS.map((seat) => [seat, 0]),
  ) as Record<Seat, number>;
  let weightedTotal = 0;
  for (const entry of worlds) {
    if (entry.weight <= 0) continue;
    const owner = rolloutSheepOwner(context, entry);
    totals[owner] += entry.weight;
    weightedTotal += entry.weight;
  }
  if (weightedTotal <= 0) {
    const holder = context.hand.includes(SHEEP)
      ? context.seat
      : context.revealedLights?.find((light) => light.card === SHEEP)?.seat;
    if (holder !== undefined) {
      shares[holder] = 1;
    } else {
      for (const seat of SEATS) shares[seat] = 1 / SEATS.length;
    }
    return shares;
  }

  for (const seat of SEATS) {
    shares[seat] = totals[seat]! / weightedTotal;
  }
  return shares;
}
