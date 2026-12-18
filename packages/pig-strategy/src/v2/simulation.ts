import {
  SEATS,
  assertDeckComplete,
  calculateDealScore,
  cardSuit,
  getLegalCards,
  resolveTrickWinner,
  settleMatch,
  settleRoundAfterDeal,
  slamRoundScores,
  teamForSeat,
  type CardCode,
  type DealScore,
  type FirstLedStatus,
  type MatchSettlement,
  type PlayDecisionContext,
  type RevealedLight,
  type RoundSettlement,
  type Seat,
  type Team,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';

export const V2_MATCH_ROUND_LIMIT = 5;
export const V2_DEFAULT_DEAL_LIMIT = 20;

export type DealSimPhase = 'PLAYING' | 'DEAL_END' | 'MATCH_END';

export interface DealEndOutcome {
  readonly score: DealScore;
  readonly roundSettlement: RoundSettlement | null;
  readonly matchResult: MatchSettlement | null;
  readonly nextRoundNumber: number;
  readonly nextDealNumber: number;
}

/**
 * Pure, complete deal simulation state. Hands are a sampled world (or an
 * explicit test fixture); strategy code must only construct this from public
 * information plus that world.
 */
export interface DealSimState {
  readonly phase: DealSimPhase;
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly originalHands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly currentTrick: readonly TrickPlay[];
  readonly playedCards: readonly TrickPlay[];
  readonly litCards: readonly CardCode[];
  readonly revealedLights: readonly RevealedLight[];
  readonly firstLedSuitStatus: FirstLedStatus;
  readonly leaderSeat: Seat;
  readonly turnSeat: Seat;
  readonly trickNumber: number;
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly dealLimit: number;
  readonly teamScores: TeamValues;
  readonly totalPigHeads: TeamValues;
  readonly wins: TeamValues;
  readonly outcome: DealEndOutcome | null;
}

export interface CreateDealSimOptions {
  readonly dealLimit?: number;
}

function nextSeat(seat: Seat): Seat {
  return SEATS[(SEATS.indexOf(seat) + 1) % SEATS.length] as Seat;
}

function addTeamValues(left: TeamValues, right: TeamValues): TeamValues {
  return { A: left.A + right.A, B: left.B + right.B };
}

function addWins(wins: TeamValues, result: RoundSettlement['result']): TeamValues {
  if (result === 'A_WIN') return { A: wins.A + 1, B: wins.B };
  if (result === 'B_WIN') return { A: wins.A, B: wins.B + 1 };
  return { A: wins.A + 0.5, B: wins.B + 0.5 };
}

function copyHands(
  hands: Readonly<Record<Seat, readonly CardCode[]>>,
): Record<Seat, CardCode[]> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, [...hands[seat]]]),
  ) as Record<Seat, CardCode[]>;
}

function copyCaptured(
  captured: Readonly<Record<Seat, readonly CardCode[]>>,
): Record<Seat, CardCode[]> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, [...captured[seat]]]),
  ) as Record<Seat, CardCode[]>;
}

/**
 * Build a simulation state from a play decision context and an explicit world
 * hand assignment. The public context supplies all scoring progress facts.
 */
export function createDealSimState(
  context: PlayDecisionContext,
  worldHands: Readonly<Record<Seat, readonly CardCode[]>>,
  options: CreateDealSimOptions = {},
): DealSimState {
  if (context.litCards.length > 0 && context.revealedLights === undefined) {
    throw new Error(
      'V2 simulation requires revealedLights to know lit-card owners when litCards is non-empty',
    );
  }
  const firstLedSuitStatus: FirstLedStatus = {
    '♠': 'NOT_LED',
    '♥': 'NOT_LED',
    '♦': 'NOT_LED',
    '♣': 'NOT_LED',
    ...(context.firstLedSuitStatus ?? {}),
  };
  const currentTrick = context.currentTrick.map((play) => ({ ...play }));
  const hands = copyHands(worldHands);
  if (hands[context.seat].length !== context.hand.length) {
    throw new Error('World hand for the acting seat must match context.hand');
  }
  const sameHand = hands[context.seat].length === context.hand.length &&
    context.hand.every((card) => hands[context.seat].includes(card));
  if (!sameHand) {
    throw new Error('World hand for the acting seat must match context.hand');
  }
  const playedCards = (context.playedCards ?? []).map((play) => ({ ...play }));
  const allPlays = [...playedCards];
  for (const play of currentTrick) {
    const alreadyRecorded = allPlays.some(
      (entry) => entry.seat === play.seat && entry.card === play.card,
    );
    if (!alreadyRecorded) allPlays.push({ ...play });
  }
  const playedByCard = new Map<CardCode, Seat>();
  for (const play of allPlays) {
    const previousSeat = playedByCard.get(play.card);
    if (previousSeat !== undefined && previousSeat !== play.seat) {
      throw new Error(`Played card ${play.card} appears for two seats in simulation setup`);
    }
    playedByCard.set(play.card, play.seat);
  }
  const playedSeen = new Set<CardCode>(playedByCard.keys());
  for (const seat of SEATS) {
    if (hands[seat].some((card) => playedSeen.has(card))) {
      throw new Error(`World hand for seat ${seat} contains an already played card`);
    }
  }
  const originalHands = Object.fromEntries(
    SEATS.map((seat) => {
      const playedBySeat = allPlays
        .filter((play) => play.seat === seat)
        .map((play) => play.card);
      if (new Set(playedBySeat).size !== playedBySeat.length) {
        throw new Error(`Seat ${seat} has duplicate played cards in simulation setup`);
      }
      return [seat, [...playedBySeat, ...hands[seat]]];
    }),
  ) as Record<Seat, CardCode[]>;
  assertDeckComplete(SEATS.flatMap((seat) => originalHands[seat]));
  for (const seat of SEATS) {
    if (originalHands[seat].length !== 13) {
      throw new Error(`Original hand for seat ${seat} must contain 13 cards`);
    }
  }
  const dealLimit = options.dealLimit ?? V2_DEFAULT_DEAL_LIMIT;
  return {
    phase: 'PLAYING',
    hands,
    originalHands,
    capturedCards: copyCaptured(context.capturedCards),
    currentTrick,
    playedCards,
    litCards: [...context.litCards],
    revealedLights: (context.revealedLights ?? []).map((light) => ({ ...light })),
    firstLedSuitStatus,
    leaderSeat: currentTrick[0]?.seat ?? context.leaderSeat ?? context.seat,
    turnSeat: context.seat,
    trickNumber: context.trickNumber ?? 1,
    roundNumber: context.roundNumber ?? 1,
    dealNumber: context.dealNumber ?? 1,
    dealLimit,
    teamScores: { ...(context.teamScores ?? { A: 0, B: 0 }) },
    totalPigHeads: { ...(context.totalPigHeads ?? { A: 0, B: 0 }) },
    wins: { ...(context.wins ?? { A: 0, B: 0 }) },
    outcome: null,
  };
}

export function getSimLegalCards(state: DealSimState): readonly CardCode[] {
  if (state.phase !== 'PLAYING') return [];
  return getLegalCards(
    state.hands[state.turnSeat],
    state.currentTrick,
    state.litCards,
    state.firstLedSuitStatus,
  );
}

function settleDeal(state: DealSimState): DealSimState {
  const score = calculateDealScore(
    copyCaptured(state.capturedCards),
    state.originalHands,
    state.revealedLights,
  );
  if (score.isSlam && score.slamSeat === null) {
    throw new Error('Slam deal is missing its slam seat');
  }
  const nextTeamScores = score.isSlam
    ? slamRoundScores(score.slamSeat as Seat, score.slamAllLit)
    : addTeamValues(state.teamScores, score.teams);
  const roundSettlement = settleRoundAfterDeal(
    nextTeamScores,
    score.slamSeat,
    score.slamAllLit,
    state.dealNumber,
    state.dealLimit,
  );
  const nextTotalPigHeads = roundSettlement
    ? addTeamValues(state.totalPigHeads, roundSettlement.pigHeads)
    : state.totalPigHeads;
  const nextWins = roundSettlement
    ? addWins(state.wins, roundSettlement.result)
    : state.wins;
  const matchResult = roundSettlement && state.roundNumber >= V2_MATCH_ROUND_LIMIT
    ? settleMatch(nextWins, nextTotalPigHeads, roundSettlement.pigHeads, nextTeamScores)
    : null;
  const outcome: DealEndOutcome = {
    score,
    roundSettlement,
    matchResult,
    nextRoundNumber: roundSettlement ? state.roundNumber + 1 : state.roundNumber,
    nextDealNumber: roundSettlement ? 1 : state.dealNumber + 1,
  };
  const endedState: DealSimState = {
    ...state,
    phase: matchResult ? 'MATCH_END' : 'DEAL_END',
    teamScores: nextTeamScores,
    totalPigHeads: nextTotalPigHeads,
    wins: nextWins,
    outcome,
  };
  return endedState;
}

/**
 * Apply one legal action and settle a trick/deal through the official rule
 * functions. Never mutates the input state.
 */
export function applySimPlay(
  state: DealSimState,
  seat: Seat,
  card: CardCode,
): DealSimState {
  if (state.phase !== 'PLAYING') {
    throw new Error(`Cannot play in phase ${state.phase}`);
  }
  if (state.turnSeat !== seat) {
    throw new Error(`It is seat ${state.turnSeat}'s turn, not ${seat}`);
  }
  const legal = getSimLegalCards(state);
  if (!legal.includes(card)) {
    throw new Error(`Illegal card ${card} for seat ${seat}`);
  }
  if (!state.hands[seat].includes(card)) {
    throw new Error(`Seat ${seat} does not hold card ${card}`);
  }
  const hands = {
    ...state.hands,
    [seat]: state.hands[seat].filter((held) => held !== card),
  };
  const currentTrick = [...state.currentTrick, { seat, card }];
  const playedCards = [...state.playedCards, { seat, card }];
  if (currentTrick.length < 4) {
    return {
      ...state,
      hands,
      currentTrick,
      playedCards,
      turnSeat: nextSeat(seat),
    };
  }

  const winner = resolveTrickWinner(currentTrick);
  const leadSuit = cardSuit(currentTrick[0]!.card);
  const capturedCards = {
    ...state.capturedCards,
    [winner]: [
      ...state.capturedCards[winner],
      ...currentTrick.map((play) => play.card),
    ],
  };
  const firstLedSuitStatus: FirstLedStatus = {
    ...state.firstLedSuitStatus,
    [leadSuit]: 'LED',
  };
  const settledState: DealSimState = {
    ...state,
    hands,
    capturedCards,
    currentTrick: [],
    playedCards,
    firstLedSuitStatus,
    leaderSeat: winner,
    turnSeat: winner,
    trickNumber: state.trickNumber + 1,
  };
  if (SEATS.every((entry) => hands[entry].length === 0)) {
    return settleDeal(settledState);
  }
  return settledState;
}

export function officialMatchUtility(
  settlement: MatchSettlement,
  team: Team,
): number {
  if (settlement.winner === 'NONE') return 0.5;
  return settlement.winner === team ? 1 : 0;
}

export function teamOfSeat(seat: Seat): Team {
  return teamForSeat(seat);
}

export function defaultPurePolicy(state: DealSimState): CardCode {
  const legal = getSimLegalCards(state);
  if (legal.length === 0) throw new Error('No legal card in PLAYING state');
  // Deterministic legal fallback: preserve the acting hand order to avoid
  // introducing a hidden heuristic into exact-search overflow rollouts.
  return legal[0] as CardCode;
}
