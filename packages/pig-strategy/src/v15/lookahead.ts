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
import {
  hasCriticalPigTransformerRisk,
  hasLitSheepPigRoute,
  snapshotKeyCards,
} from './keyCards';

/**
 * Fixed-depth tactical lookahead and deterministic endgame MCTS for the
 * V1.5-lite play core.
 *
 * All search is deliberately bounded and public-information only:
 *  - hidden cards are reconstructed from own hand, played/captured cards,
 *    current trick, public hand counts, revealed lights and observed voids;
 *  - extra deterministic worlds deliberately place unresolved key cards in
 *    different seats so the route comparison sees both the average and the
 *    worst key-card placement;
 *  - flat rollout is used for short tactical lines; endgame positions use a
 *    determinized UCT tree over the remaining tricks, comparing both expected
 *    team value and worst-world outcome.
 *
 * Every heuristic outcome is explicitly marked `heuristic=true`,
 * `calibrated=false` and `lowSample=true`; it is a route comparison, not a
 * formal `ΔUtility`.
 */

export type PolicyChooser = (context: PlayDecisionContext) => CardCode;
export type LookaheadMode = 'ROLLOUT' | 'MCTS';

export interface LookaheadOptions {
  /** Number of tricks to roll forward, including the current one. */
  readonly depthTricks?: number;
  /** Number of deterministic public-information worlds to average. */
  readonly worlds?: number;
  /** Force flat rollout or deterministic endgame MCTS. */
  readonly mode?: LookaheadMode;
  /** MCTS iterations per world (each iteration expands at most one node). */
  readonly iterations?: number;
}

export interface LookaheadResult {
  /** Change in the acting team's projected score at the leaf (mean). */
  readonly value: number;
  /** Worst world estimate: the route's downside under an adverse key placement. */
  readonly worstValue: number;
  /** Best world estimate. */
  readonly bestValue: number;
  /** Per-world estimates used to derive worst/determinism. */
  readonly values: readonly number[];
  /** Population standard deviation across worlds. */
  readonly stdDev: number;
  readonly worlds: number;
  readonly simulations: number;
  readonly mode: LookaheadMode;
  /** Always a bounded heuristic route comparison, not a calibrated estimate. */
  readonly heuristic: true;
  readonly calibrated: false;
  readonly lowSample: true;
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
  /**
   * 0 keeps the original plain deterministic shuffle; 1..3 actively pin the
   * unresolved key cards to different seats to expose worst-case placements.
   */
  readonly pinKeyCards: number;
}

const WORLDS: readonly WorldSpec[] = [
  { order: ['S', 'E', 'N', 'W'], likelyVoids: true, pinKeyCards: 0 },
  { order: ['W', 'N', 'E', 'S'], likelyVoids: false, pinKeyCards: 0 },
  { order: ['S', 'N', 'E', 'W'], likelyVoids: true, pinKeyCards: 1 },
  { order: ['E', 'S', 'W', 'N'], likelyVoids: false, pinKeyCards: 1 },
  { order: ['N', 'W', 'S', 'E'], likelyVoids: true, pinKeyCards: 2 },
  { order: ['W', 'E', 'S', 'N'], likelyVoids: false, pinKeyCards: 2 },
  { order: ['S', 'W', 'N', 'E'], likelyVoids: true, pinKeyCards: 3 },
  { order: ['E', 'W', 'N', 'S'], likelyVoids: false, pinKeyCards: 3 },
];

const MCTS_MAX_WORLDS = 4;
const MCTS_DEFAULT_ITERATIONS = 10;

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
  /*
   * Compare the acting team's projected score against the opponents' pile,
   * not the acting team's pile alone. Giving the pig or negative hearts to an
   * opponent does not change our captured cards, but it does change the score
   * margin and the round result; a one-sided leaf value would make "sell the
   * pig to the enemy" look identical to keeping it.
   */
  const own = teamSeats(team).reduce(
    (total, seat) => total + projectedSeatScore(captured[seat], lit, redDoubled),
    0,
  );
  const opponentTeam: Team = team === 'A' ? 'B' : 'A';
  const opponents = teamSeats(opponentTeam).reduce(
    (total, seat) => total + projectedSeatScore(captured[seat], lit, redDoubled),
    0,
  );
  return own - opponents;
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

function pinKeyCardsForWorld(
  context: PlayDecisionContext,
  spec: WorldSpec,
  pool: CardCode[],
  hands: Record<Seat, CardCode[]>,
  slots: Record<Seat, number>,
  voids: Record<Seat, Set<Suit>>,
): void {
  if (spec.pinKeyCards <= 0) return;
  const seats = SEATS.filter((seat) => seat !== context.seat);
  const cards = [PIG, TRANSFORMER, SHEEP, HEART_A] as const;
  const publiclyPinned = new Set(
    (context.revealedLights ?? [])
      .filter((light) => light.seat !== context.seat)
      .map((light) => light.card),
  );
  cards.forEach((card, cardIndex) => {
    if (publiclyPinned.has(card)) return;
    const poolIndex = pool.indexOf(card);
    if (poolIndex === -1) return;
    const suit = cardSuit(card);
    for (let attempt = 0; attempt < seats.length; attempt += 1) {
      const seat = seats[(spec.pinKeyCards - 1 + cardIndex + attempt) % seats.length] as Seat;
      if (hands[seat].length >= slots[seat]) continue;
      if (voids[seat].has(suit)) continue;
      if (hands[seat].includes(card)) continue;
      hands[seat].push(card);
      pool.splice(poolIndex, 1);
      return;
    }
  });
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
      if (seat === context.seat) continue;
      for (const suit of ['♠', '♥', '♦', '♣'] as const) {
        if (voids[seat].has(suit)) continue;
        const unseen = pool.filter((card) => cardSuit(card) === suit).length;
        if (shownCards(context, seat, suit) >= 3 && unseen <= 1) {
          voids[seat].add(suit);
        }
      }
    }
  }

  // Extra adversarial worlds place unresolved key cards in different seats,
  // respecting public lights, hand counts and observed voids.
  pinKeyCardsForWorld(context, spec, pool, hands, slots, voids);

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

function createSimState(
  context: PlayDecisionContext,
  world: Record<Seat, CardCode[]>,
): SimState {
  const firstLed: FirstLedStatus = {
    ...EMPTY_FIRST_LED_STATUS,
    ...(context.firstLedSuitStatus ?? {}),
  };
  const initialTrick = [...context.currentTrick];
  if (initialTrick.length > 0) firstLed[cardSuit(initialTrick[0]!.card)] = 'LED';

  return {
    hands: Object.fromEntries(
      SEATS.map((seat) => [seat, [...world[seat]]]),
    ) as Record<Seat, CardCode[]>,
    captured: Object.fromEntries(
      SEATS.map((seat) => [seat, [...context.capturedCards[seat]]]),
    ) as Record<Seat, CardCode[]>,
    trick: initialTrick,
    leader: initialTrick[0]?.seat ?? context.leaderSeat ?? context.seat,
    played: [...observedPlays(context)],
    firstLed,
    trickNumber: context.trickNumber ?? 1,
    revealedLights: context.revealedLights ?? [],
  };
}

function cloneState(state: SimState): SimState {
  return {
    hands: Object.fromEntries(
      SEATS.map((seat) => [seat, [...state.hands[seat]]]),
    ) as Record<Seat, CardCode[]>,
    captured: Object.fromEntries(
      SEATS.map((seat) => [seat, [...state.captured[seat]]]),
    ) as Record<Seat, CardCode[]>,
    trick: state.trick.map((play) => ({ ...play })),
    leader: state.leader,
    played: state.played.map((play) => ({ ...play })),
    firstLed: { ...state.firstLed },
    trickNumber: state.trickNumber,
    revealedLights: state.revealedLights,
  };
}

function stateActor(state: SimState): Seat {
  if (state.trick.length === 0) return state.leader;
  return nextSeat(state.trick[state.trick.length - 1]!.seat);
}

function applySimCard(
  state: SimState,
  seat: Seat,
  card: CardCode,
): void {
  const hand = state.hands[seat];
  const index = hand.indexOf(card);
  if (index === -1) throw new Error('Lookahead chose a card outside the seat hand');
  hand.splice(index, 1);
  state.trick.push({ seat, card });
  state.played.push({ seat, card });
  if (state.trick.length !== 4) return;
  const winner = knownTrickWinner(state.trick);
  for (const play of state.trick) state.captured[winner].push(play.card);
  state.firstLed[cardSuit(state.trick[0]!.card)] = 'LED';
  state.trick = [];
  state.leader = winner;
  state.trickNumber += 1;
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
  const state = createSimState(context, world);
  const lastTrick = startTrick + depthTricks;
  let rootPlayed = false;
  let guard = 0;

  while (state.trickNumber < lastTrick && guard < 200) {
    guard += 1;
    if (SEATS.every((seat) => state.hands[seat].length === 0)) break;
    const seat = stateActor(state);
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
    applySimCard(state, seat, card);
  }

  return teamProjected(state.captured, lit, context.redDoubled, team) - baseValue;
}

function rolloutValueFromState(
  context: PlayDecisionContext,
  startState: SimState,
  policy: PolicyChooser,
  lastTrick: number,
  lit: ReadonlySet<CardCode>,
  team: Team,
  baseValue: number,
): number {
  const state = cloneState(startState);
  let guard = 0;
  while (state.trickNumber < lastTrick && guard < 200) {
    guard += 1;
    if (SEATS.every((seat) => state.hands[seat].length === 0)) break;
    const seat = stateActor(state);
    const simContext = buildSimContext(state, context, seat);
    let card = policy(simContext);
    if (!simContext.legalCards.includes(card)) {
      card = simContext.legalCards[0] as CardCode;
    }
    applySimCard(state, seat, card);
  }
  return teamProjected(state.captured, lit, context.redDoubled, team) - baseValue;
}

interface MctsNode {
  readonly state: SimState;
  readonly actor: Seat;
  readonly terminal: boolean;
  readonly untried: CardCode[];
  readonly children: Map<CardCode, MctsNode>;
  visits: number;
  total: number;
}

function createMctsNode(
  state: SimState,
  context: PlayDecisionContext,
  lastTrick: number,
): MctsNode {
  const terminal =
    state.trickNumber >= lastTrick ||
    SEATS.every((seat) => state.hands[seat].length === 0);
  if (terminal) {
    return {
      state,
      actor: context.seat,
      terminal: true,
      untried: [],
      children: new Map(),
      visits: 0,
      total: 0,
    };
  }
  const actor = stateActor(state);
  const simContext = buildSimContext(state, context, actor);
  return {
    state,
    actor,
    terminal: false,
    untried: [...simContext.legalCards],
    children: new Map(),
    visits: 0,
    total: 0,
  };
}

function selectMctsChild(
  node: MctsNode,
  rootSeat: Seat,
): MctsNode {
  const maximize = rootSeat === node.actor ||
    teamForSeat(rootSeat) === teamForSeat(node.actor);
  let best: MctsNode | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const child of node.children.values()) {
    if (child.visits === 0) return child;
    const mean = child.total / child.visits;
    const exploration =
      1.25 * Math.sqrt(Math.log(Math.max(1, node.visits)) / child.visits);
    const ucb = maximize ? mean + exploration : -mean + exploration;
    if (ucb > bestScore) {
      bestScore = ucb;
      best = child;
    }
  }
  return best ?? node;
}

function runMctsForWorld(
  context: PlayDecisionContext,
  candidate: CardCode,
  policy: PolicyChooser,
  world: Record<Seat, CardCode[]>,
  depthTricks: number,
  iterations: number,
): number {
  const lit = new Set(context.litCards);
  const team = teamForSeat(context.seat);
  const baseValue = teamProjected(context.capturedCards, lit, context.redDoubled, team);
  const startTrick = context.trickNumber ?? 1;
  const lastTrick = startTrick + depthTricks;
  const initialState = createSimState(context, world);
  const rootSeat = context.seat;
  if (stateActor(initialState) !== rootSeat) {
    return rollOut(context, candidate, policy, depthTricks, world);
  }
  applySimCard(initialState, rootSeat, candidate);
  const root = createMctsNode(initialState, context, lastTrick);
  if (root.terminal) {
    return teamProjected(initialState.captured, lit, context.redDoubled, team) - baseValue;
  }

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const path: MctsNode[] = [root];
    let node = root;
    while (!node.terminal && node.untried.length === 0 && node.children.size > 0) {
      const next = selectMctsChild(node, rootSeat);
      if (next === node) break;
      node = next;
      path.push(node);
    }

    let value: number;
    if (node.terminal) {
      value = teamProjected(node.state.captured, lit, context.redDoubled, team) - baseValue;
    } else {
      const card = node.untried.shift() as CardCode;
      const childState = cloneState(node.state);
      applySimCard(childState, node.actor, card);
      const child = createMctsNode(childState, context, lastTrick);
      node.children.set(card, child);
      path.push(child);
      value = rolloutValueFromState(
        context,
        childState,
        policy,
        lastTrick,
        lit,
        team,
        baseValue,
      );
    }

    for (const entry of path) {
      entry.visits += 1;
      entry.total += value;
    }
  }

  if (root.visits === 0) {
    return rolloutValueFromState(
      context,
      initialState,
      policy,
      lastTrick,
      lit,
      team,
      baseValue,
    );
  }
  return root.total / root.visits;
}

function aggregateLooks(
  values: readonly number[],
  mode: LookaheadMode,
  simulations: number,
): LookaheadResult {
  const worlds = values.length;
  const mean = worlds === 0
    ? 0
    : values.reduce((total, value) => total + value, 0) / worlds;
  const variance = worlds === 0
    ? 0
    : values.reduce((total, value) => total + (value - mean) ** 2, 0) / worlds;
  return {
    value: mean,
    worstValue: worlds === 0 ? 0 : Math.min(...values),
    bestValue: worlds === 0 ? 0 : Math.max(...values),
    values: [...values],
    stdDev: Math.sqrt(variance),
    worlds,
    simulations,
    mode,
    heuristic: true,
    calibrated: false,
    lowSample: true,
  };
}

function defaultWorldCount(mode: LookaheadMode): number {
  return mode === 'MCTS' ? 3 : 2;
}

/**
 * A genuine endgame position: few cards remain in the acting hand AND the
 * public hand counts agree that the other seats are also near the end. A
 * synthetic unit-test position may hold 4 cards while `handCounts` still says
 * 13 everywhere; that is not an endgame and should keep the short rollout.
 */
export function isEndgameLookaheadContext(context: PlayDecisionContext): boolean {
  if (context.hand.length > 4) return false;
  const counts = context.handCounts;
  if (counts === undefined) return true;
  return SEATS.every(
    (seat) => seat === context.seat || counts[seat] <= context.hand.length,
  );
}

/**
 * Returns the expected and worst-world projected-score gain of one candidate
 * across deterministic public-information worlds.
 *
 * Endgame positions (<= 4 cards left in hand) use deterministic UCT search
 * over the remaining tricks. Other positions use the flat heuristic rollout;
 * callers can request more worlds to include adversarial key-card placements.
 */
export function evaluateCandidateWithLookahead(
  context: PlayDecisionContext,
  candidate: CardCode,
  policy: PolicyChooser,
  options: LookaheadOptions = {},
): LookaheadResult {
  const mode = options.mode ?? (isEndgameLookaheadContext(context) ? 'MCTS' : 'ROLLOUT');
  const maxWorlds = mode === 'MCTS' ? Math.min(WORLDS.length, MCTS_MAX_WORLDS) : WORLDS.length;
  const worlds = Math.max(1, Math.min(options.worlds ?? defaultWorldCount(mode), maxWorlds));
  const depthTricks = Math.max(
    1,
    options.depthTricks ?? (mode === 'MCTS' ? context.hand.length : 2),
  );
  const iterations = Math.max(1, options.iterations ?? MCTS_DEFAULT_ITERATIONS);
  const values: number[] = [];
  for (let index = 0; index < worlds; index += 1) {
    const spec = WORLDS[index] as WorldSpec;
    const hands = buildWorld(context, spec, 0x9e3779b1 + index * 0x85ebca6b);
    if (mode === 'MCTS') {
      values.push(runMctsForWorld(
        context,
        candidate,
        policy,
        hands,
        depthTricks,
        iterations,
      ));
    } else {
      values.push(rollOut(context, candidate, policy, depthTricks, hands));
    }
  }
  return aggregateLooks(values, mode, mode === 'MCTS' ? worlds * iterations : worlds);
}

/** Evaluate every candidate once, sharing deterministic worlds across routes. */
export function evaluateCandidatesWithLookahead(
  context: PlayDecisionContext,
  candidates: readonly CardCode[],
  policy: PolicyChooser,
  options: LookaheadOptions = {},
): Map<CardCode, LookaheadResult> {
  const result = new Map<CardCode, LookaheadResult>();
  const mode = options.mode ?? (isEndgameLookaheadContext(context) ? 'MCTS' : 'ROLLOUT');
  const maxWorlds = mode === 'MCTS' ? Math.min(WORLDS.length, MCTS_MAX_WORLDS) : WORLDS.length;
  const worlds = Math.max(1, Math.min(options.worlds ?? defaultWorldCount(mode), maxWorlds));
  const depthTricks = Math.max(
    1,
    options.depthTricks ?? (mode === 'MCTS' ? context.hand.length : 2),
  );
  const iterations = Math.max(1, options.iterations ?? MCTS_DEFAULT_ITERATIONS);
  const worldHands = Array.from({ length: worlds }, (_, index) => {
    const spec = WORLDS[index] as WorldSpec;
    return buildWorld(context, spec, 0x9e3779b1 + index * 0x85ebca6b);
  });

  for (const candidate of candidates) {
    const values = worldHands.map((hands) =>
      mode === 'MCTS'
        ? runMctsForWorld(context, candidate, policy, hands, depthTricks, iterations)
        : rollOut(context, candidate, policy, depthTricks, hands),
    );
    result.set(
      candidate,
      aggregateLooks(values, mode, mode === 'MCTS' ? worlds * iterations : worlds),
    );
  }
  return result;
}

/**
 * Whether the route search is worth its cost.
 *
 * It runs for unresolved public lights, live pig+transformer / lit-sheep
 * key-card routes, critical key-card leads, and every endgame position (<= 4
 * cards left), where determinized MCTS compares complete remaining lines.
 */
export function shouldUseLookahead(
  context: PlayDecisionContext,
  options: { readonly firstLead: boolean },
): boolean {
  const ledger = snapshotKeyCards(context);
  const endgame = isEndgameLookaheadContext(context);
  if (
    hasCriticalPigTransformerRisk(context) ||
    hasLitSheepPigRoute(context) ||
    (ledger.pigInHand && ledger.litSheepActive) ||
    (ledger.enemyLitTransformerThreat &&
      (ledger.pigInHand || ledger.pig.lit || ledger.jointPigTransformerRisk))
  ) {
    return true;
  }
  if (endgame && (options.firstLead || context.currentTrick.length > 0)) return true;
  if (options.firstLead) return false;
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  for (const play of context.currentTrick) known.add(play.card);
  const lit = new Set(context.litCards);
  for (const card of [SHEEP, PIG, TRANSFORMER, HEART_A] as const) {
    if (lit.has(card) && !known.has(card) && !context.hand.includes(card)) return true;
  }
  return false;
}
