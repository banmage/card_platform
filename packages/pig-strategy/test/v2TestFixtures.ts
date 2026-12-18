import {
  ALL_CARDS,
  EMPTY_FIRST_LED_STATUS,
  HEART_A,
  SEATS,
  getLegalCards,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type StrategySession,
  type TeamValues,
} from '@card-platform/pig-domain';
import {
  applySimPlay,
  createDealSimState,
  getSimLegalCards,
  type DealSimState,
} from '../src/v2/simulation';

export function emptyTeamValues(): TeamValues {
  return { A: 0, B: 0 };
}

export function roundRobinHands(): Record<Seat, CardCode[]> {
  const hands: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  ALL_CARDS.forEach((card, index) => {
    hands[SEATS[index % SEATS.length]!].push(card);
  });
  return hands;
}

export function firstLegalSession(): StrategySession {
  return {
    strategyId: 'test-first-legal',
    strategyVersion: '1',
    configurationHash: 'test',
    chooseLighting: () => ({ cards: [], reasons: ['test: no lighting'] }),
    choosePlay: (context) => ({
      card: context.legalCards[0] as CardCode,
      reason: 'test: first legal',
    }),
  };
}

export function initialContext(
  hands: Readonly<Record<Seat, readonly CardCode[]>>,
  leaderSeat: Seat,
  overrides: Partial<PlayDecisionContext> = {},
): PlayDecisionContext {
  const seat = leaderSeat;
  const hand = [...hands[seat]];
  return {
    seat,
    hand,
    legalCards: getLegalCards(hand, [], [], EMPTY_FIRST_LED_STATUS),
    currentTrick: [],
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [],
    redDoubled: false,
    teamScores: emptyTeamValues(),
    totalPigHeads: emptyTeamValues(),
    wins: emptyTeamValues(),
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 1,
    firstLedSuitStatus: { ...EMPTY_FIRST_LED_STATUS },
    playedCards: [],
    handCounts: Object.fromEntries(
      SEATS.map((entry) => [entry, hands[entry].length]),
    ) as Record<Seat, number>,
    leaderSeat,
    lightingStatus: SEATS.map((entry) => ({
      seat: entry,
      submitted: true,
      count: 0,
    })),
    revealedLights: [],
    ...overrides,
  };
}

export function simulateFirstLegalUntilHands(handCount: number): DealSimState {
  const hands = roundRobinHands();
  let state: DealSimState = createDealSimState(initialContext(hands, 'E'), hands);
  let guard = 0;
  while (guard < 100) {
    guard += 1;
    const allAtCount = SEATS.every((seat) => state.hands[seat].length === handCount);
    if (allAtCount && state.currentTrick.length === 0) return state;
    if (state.phase !== 'PLAYING') {
      throw new Error('Deal finished before desired remaining hand count');
    }
    const legal = getSimLegalCards(state);
    state = applySimPlay(state, state.turnSeat, legal[0] as CardCode);
  }
  throw new Error('Simulation guard exceeded');
}

export function contextForState(
  state: DealSimState,
  overrides: Partial<PlayDecisionContext> = {},
): PlayDecisionContext {
  const seat = state.turnSeat;
  const hand = [...state.hands[seat]];
  const litCards = [...state.litCards];
  return {
    seat,
    hand,
    legalCards: getSimLegalCards(state),
    currentTrick: state.currentTrick.map((play) => ({ ...play })),
    capturedCards: Object.fromEntries(
      SEATS.map((entry) => [entry, [...state.capturedCards[entry]]]),
    ) as Record<Seat, CardCode[]>,
    litCards,
    redDoubled: litCards.includes(HEART_A),
    teamScores: { ...state.teamScores },
    totalPigHeads: { ...state.totalPigHeads },
    wins: { ...state.wins },
    roundNumber: state.roundNumber,
    dealNumber: state.dealNumber,
    trickNumber: state.trickNumber,
    firstLedSuitStatus: { ...state.firstLedSuitStatus },
    playedCards: state.playedCards.map((play) => ({ ...play })),
    handCounts: Object.fromEntries(
      SEATS.map((entry) => [entry, state.hands[entry].length]),
    ) as Record<Seat, number>,
    leaderSeat: state.leaderSeat,
    lightingStatus: SEATS.map((entry) => ({
      seat: entry,
      submitted: true,
      count: state.revealedLights.filter((light) => light.seat === entry).length,
    })),
    revealedLights: state.revealedLights.map((light) => ({ ...light })),
    ...overrides,
  };
}

export function cloneContext(context: PlayDecisionContext): PlayDecisionContext {
  return JSON.parse(JSON.stringify(context)) as PlayDecisionContext;
}
