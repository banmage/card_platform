import {
  ALL_CARDS,
  EMPTY_FIRST_LED_STATUS,
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  getLegalCards,
  teamForSeat,
  type CardCode,
  type FirstLedStatus,
  type PlayDecisionContext,
  type Seat,
  type Suit,
  type Team,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  knownPlayedSet,
  knownTrickWinner,
  observedPlays,
  projectedSeatScore,
} from './evaluate';

/**
 * Fixed-depth tactical lookahead for the V1.5-lite play core.
 *
 * The search is deliberately narrow:
 *  - only the acting seat's *current* candidate is enumerated;
 *  - every later decision (including the acting seat's future turns) uses the
 *    ordinary heuristic policy, so branching stays bounded;
 *  - hidden cards are reconstructed from public information only, with
 *    deterministic determinisations.
 *
 * This is enough to see short, concrete task completions such as "win this
 * trick, then lead the boss club so partner can discard the lit sheep" and
 * "keep the boss diamond instead of dumping it under an already-lost trick".
 */

export type PolicyChooser = (context: PlayDecisionContext) => CardCode;

export interface LookaheadOptions {
  /** Number of tricks to roll forward, including the current one. */
  readonly depthTricks?: number;
  /** Number of deterministic public-information worlds to average. */
  readonly worlds?: number;
}

export interface LookaheadResult {
  /** Change in the acting team's projected score at the leaf. */
  readonly value: number;
  readonly worlds: number;
}

interface SimState {
  hands: Record<Seat, CardCode[]>;
  captured: Record<Seat, CardCode[]>;
  trick: TrickPlay[];
  leader: Seat;
  played: TrickPlay[];
  firstLed: FirstLedStatus;
  trickNumber: number;
  revealedLights: NonNullable<PlayDecisionContext['revealedLights']>;
}

interface WorldSpec {
  readonly order: readonly Seat[];
  readonly likelyVoids: boolean;
}

const WORLDS: readonly WorldSpec[] = [
  { order: ['S', 'E', 'N', 'W'], likelyVoids: true },
  { order: ['W', 'N', 'E', 'S'], likelyVoids: false },
];

function nextSeat(seat: Seat): Seat {
  const index = SEATS.indexOf(seat);
  return SEATS[(index + 1) % SEATS.length] as Seat;
}

function teamSeats(team: Team): readonly Seat[] {
  return SEATS.filter((seat) => teamForSeat(seat) === team);
}

function teamProjected(
  captured: Readonly<Record<Seat, readonly CardCode[]>>,
  lit: ReadonlySet<CardCode>,
  redDoubled: boolean,
  team: Team,
): number {
  return teamSeats(team).reduce(
    (total, seat) => total + projectedSeatScore(captured[seat], lit, redDoubled),
    0,
  );
}

function observedVoids(context: PlayDecisionContext): Record<Seat, Set<Suit>> {
  const voids = Object.fromEntries(
    SEATS.map((seat) => [seat, new Set<Suit>()]),
  ) as Record<Seat, Set<Suit>>;

  const plays = observedPlays(context);
  const completed = plays.length - (plays.length % 4);
  for (let index = 0; index + 3 < completed; index += 4) {
    const trick = plays.slice(index, index + 4);
    const leadSuit = cardSuit(trick[0].card);
    for (const play of trick.slice(1)) {
      if (cardSuit(play.card) !== leadSuit) voids[play.seat].add(leadSuit);
    }
  }
  // The current partial trick carries the same information.
  if (context.currentTrick.length > 1) {
    const leadSuit = cardSuit(context.currentTrick[0].card);
    for (const play of context.currentTrick.slice(1)) {
      if (cardSuit(play.card) !== leadSuit) voids[play.seat].add(leadSuit);
    }
  }
  return voids;
}

function shownCards(
  context: PlayDecisionContext,
  seat: Seat,
  suit: Suit,
): number {
  return observedPlays(context).filter(
    (play) => play.seat === seat && cardSuit(play.card) === suit,
  ).length;
}

function remainingCounts(context: PlayDecisionContext): Record<Seat, number> {
  const counts = {} as Record<Seat, number>;
  for (const seat of SEATS) {
    if (seat === context.seat) {
      counts[seat] = context.hand.length;
      continue;
    }
    const configured = context.handCounts?.[seat];
    if (configured !== undefined) {
      counts[seat] = configured;
      continue;
    }
    const played = observedPlays(context).filter((play) => play.seat === seat).length;
    counts[seat] = Math.max(0, 13 - played);
  }
  return counts;
}

function deterministicShuffle<T>(values: readonly T[], seed: number): T[] {
  const result = [...values];
  let state = seed >>> 0;
  for (let index = result.length - 1; index > 0; index -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const swap = state % (index + 1);
    const current = result[index] as T;
    result[index] = result[swap] as T;
    result[swap] = current;
  }
  return result;
}

function buildWorld(
  context: PlayDecisionContext,
  spec: WorldSpec,
  seed: number,
): Record<Seat, CardCode[]> {
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  for (const play of context.currentTrick) known.add(play.card);
  for (const card of context.hand) known.add(card);

  const pool = deterministicShuffle(
    ALL_CARDS.filter((card) => !known.has(card)),
    seed,
  );
  const hands = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  const slots = remainingCounts(context);
  const voids = observedVoids(context);
  const unseenAtStart = pool.length;

  // Lit cards with a public owner are hard constraints, not random draws.
  for (const light of context.revealedLights ?? []) {
    if (light.seat === context.seat) continue;
    const index = pool.indexOf(light.card);
    if (index === -1 || hands[light.seat].length >= slots[light.seat]) continue;
    hands[light.seat].push(light.card);
    pool.splice(index, 1);
  }

  if (spec.likelyVoids) {
    for (const seat of SEATS) {
      for (const suit of ['♠', '♥', '♦', '♣'] as const) {
        if (voids[seat].has(suit)) continue;
        const unseen = pool.filter((card) => cardSuit(card) === suit).length;
        if (shownCards(context, seat, suit) >= 3 && unseen <= 1) {
          voids[seat].add(suit);
        }
      }
    }
  }

  // Root's hand is exact and already excluded from the pool.
  for (const seat of spec.order) {
    if (seat === context.seat) {
      hands[seat] = [...context.hand];
      continue;
    }
    while (hands[seat].length < slots[seat] && pool.length > 0) {
      let index = pool.findIndex((card) => !voids[seat].has(cardSuit(card)));
      if (index === -1) index = 0;
      hands[seat].push(pool.splice(index, 1)[0] as CardCode);
    }
  }

  // Any leftover cards (normally none) go to the seats with the largest gap.
  while (pool.length > 0) {
    const seat = [...SEATS].sort(
      (left, right) =>
        (slots[right] - hands[right].length) - (slots[left] - hands[left].length),
    )[0] as Seat;
    if (hands[seat].length >= slots[seat]) break;
    hands[seat].push(pool.pop() as CardCode);
  }

  // Defensive guard: a malformed public count must never produce duplicate or
  // missing cards across the simulated world.
  const assigned = SEATS.reduce((total, seat) => total + hands[seat].length, 0);
  if (assigned !== unseenAtStart + context.hand.length) {
    // Fall back to a plain round-robin fill; this path only triggers when the
    // caller supplied inconsistent public counts.
    const fallbackPool = deterministicShuffle(ALL_CARDS.filter((card) => !known.has(card)), seed);
    for (const seat of SEATS) hands[seat] = seat === context.seat ? [...context.hand] : [];
    let cursor = 0;
    for (const card of fallbackPool) {
      const seat = SEATS[cursor % SEATS.length] as Seat;
      if (seat !== context.seat) hands[seat].push(card);
      cursor += 1;
    }
  }

  return hands;
}

function buildSimContext(
  state: SimState,
  root: PlayDecisionContext,
  seat: Seat,
): PlayDecisionContext {
  const hand = state.hands[seat];
  const legalCards = getLegalCards(hand, state.trick, root.litCards, state.firstLed);
  const handCounts = Object.fromEntries(
    SEATS.map((entry) => [entry, state.hands[entry].length]),
  ) as Record<Seat, number>;
  return {
    seat,
    hand,
    legalCards,
    currentTrick: state.trick,
    capturedCards: state.captured,
    litCards: root.litCards,
    redDoubled: root.redDoubled,
    teamScores: root.teamScores ?? { A: 0, B: 0 },
    totalPigHeads: root.totalPigHeads ?? { A: 0, B: 0 },
    wins: root.wins ?? { A: 0, B: 0 },
    roundNumber: root.roundNumber ?? 1,
    dealNumber: root.dealNumber ?? 1,
    trickNumber: state.trickNumber,
    firstLedSuitStatus: state.firstLed,
    playedCards: state.played,
    handCounts,
    leaderSeat: state.leader,
    lightingStatus: root.lightingStatus,
    revealedLights: state.revealedLights,
  };
}

function rollOut(
  context: PlayDecisionContext,
  candidate: CardCode,
  policy: PolicyChooser,
  depthTricks: number,
  world: Record<Seat, CardCode[]>,
): number {
  const lit = new Set(context.litCards);
  const team = teamForSeat(context.seat);
  const rootSeat = context.seat;
  const startTrick = context.trickNumber ?? 1;
  const baseValue = teamProjected(context.capturedCards, lit, context.redDoubled, team);

  const firstLed: FirstLedStatus = {
    ...EMPTY_FIRST_LED_STATUS,
    ...(context.firstLedSuitStatus ?? {}),
  };
  const initialTrick = [...context.currentTrick];
  if (initialTrick.length > 0) firstLed[cardSuit(initialTrick[0].card)] = 'LED';

  const state: SimState = {
    hands: Object.fromEntries(
      SEATS.map((seat) => [seat, [...world[seat]]]),
    ) as Record<Seat, CardCode[]>,
    captured: Object.fromEntries(
      SEATS.map((seat) => [seat, [...context.capturedCards[seat]]]),
    ) as Record<Seat, CardCode[]>,
    trick: [...initialTrick],
    leader: initialTrick[0]?.seat ?? context.leaderSeat ?? rootSeat,
    played: [...observedPlays(context)],
    firstLed,
    trickNumber: startTrick,
    revealedLights: context.revealedLights ?? [],
  };

  let rootPlayed = false;
  const lastTrick = startTrick + depthTricks;

  while (state.trickNumber < lastTrick) {
    const trickStart = state.trickNumber;
    const leader = state.leader;
    let seat = leader;
    let guard = 0;

    while (guard < 4) {
      guard += 1;
      const alreadyPlayed = state.trick.some((play) => play.seat === seat);
      if (!alreadyPlayed) {
        const simContext = buildSimContext(state, context, seat);
        let card: CardCode;
        if (!rootPlayed && seat === rootSeat) {
          card = candidate;
          rootPlayed = true;
        } else {
          card = policy(simContext);
        }
        if (!simContext.legalCards.includes(card)) {
          card = simContext.legalCards[0] as CardCode;
        }
        const hand = state.hands[seat];
        const index = hand.indexOf(card);
        if (index === -1) throw new Error('Lookahead policy chose a card outside the seat hand');
        hand.splice(index, 1);
        state.trick.push({ seat, card });
        state.played.push({ seat, card });
      }
      seat = nextSeat(seat);
      if (state.trick.length === 4) break;
    }

    if (state.trick.length !== 4) break;

    const winner = knownTrickWinner(state.trick);
    for (const play of state.trick) state.captured[winner].push(play.card);
    state.firstLed[cardSuit(state.trick[0]!.card)] = 'LED';
    state.trick = [];
    state.leader = winner;
    state.trickNumber = trickStart + 1;
  }

  return teamProjected(state.captured, lit, context.redDoubled, team) - baseValue;
}

/**
 * Returns the average projected-score gain of one candidate across a small set
 * of deterministic public-information worlds.
 */
export function evaluateCandidateWithLookahead(
  context: PlayDecisionContext,
  candidate: CardCode,
  policy: PolicyChooser,
  options: LookaheadOptions = {},
): LookaheadResult {
  const depthTricks = Math.max(1, options.depthTricks ?? 2);
  const worlds = Math.max(1, Math.min(options.worlds ?? WORLDS.length, WORLDS.length));
  let total = 0;
  for (let index = 0; index < worlds; index += 1) {
    const spec = WORLDS[index] as WorldSpec;
    const hands = buildWorld(context, spec, 0x9e3779b1 + index * 0x85ebca6b);
    total += rollOut(context, candidate, policy, depthTricks, hands);
  }
  return { value: total / worlds, worlds };
}

/** The lookahead is only worth its cost while an unclaimed lit key card lives. */
export function shouldUseLookahead(
  context: PlayDecisionContext,
  options: { readonly firstLead: boolean },
): boolean {
  if (options.firstLead) return false;
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  for (const play of context.currentTrick) known.add(play.card);
  const lit = new Set(context.litCards);
  for (const card of [SHEEP, PIG, TRANSFORMER, HEART_A] as const) {
    if (lit.has(card) && !known.has(card) && !context.hand.includes(card)) return true;
  }
  return false;
}
