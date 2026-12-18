import { describe, expect, it } from 'vitest';
import {
  DealRunner,
  SEATS,
  type CardCode,
} from '@card-platform/pig-domain';
import {
  applySimPlay,
  choosePlayV2WithTrace,
  createDealSimState,
  createV2CoreSession,
  getSimLegalCards,
  type DealSimState,
} from '../src/v2';
import {
  cloneContext,
  contextForState,
  initialContext,
  roundRobinHands,
  simulateFirstLegalUntilHands,
} from './v2TestFixtures';

describe('V2 P1 endgame integration and information boundary', () => {
  it('stays legal and deterministic across every endgame decision in a full deal', () => {
    const hands = roundRobinHands();
    let state: DealSimState = createDealSimState(initialContext(hands, 'E'), hands);
    let endgameDecisions = 0;
    let exactDecisions = 0;
    while (state.phase === 'PLAYING') {
      if (state.hands[state.turnSeat].length <= 3) {
        const context = contextForState(state);
        const first = choosePlayV2WithTrace(context, { worlds: 2 });
        expect(context.legalCards).toContain(first.decision.card);
        const second = choosePlayV2WithTrace(cloneContext(context), { worlds: 2 });
        expect(second.decision).toEqual(first.decision);
        expect(second.trace.candidates).toEqual(first.trace.candidates);
        if (context.legalCards.length === 1) {
          expect(first.trace.search.degradedMode).toBe('UNIQUE_LEGAL');
        } else {
          expect(first.trace.search.mode).toBe('EXACT_ENDGAME');
          exactDecisions += 1;
        }
        endgameDecisions += 1;
      }
      const legal = getSimLegalCards(state);
      state = applySimPlay(state, state.turnSeat, legal[0] as CardCode);
    }
    expect(state.phase).toBe('DEAL_END');
    expect(endgameDecisions).toBeGreaterThan(5);
    expect(exactDecisions).toBeGreaterThan(2);
  });

  it('is invariant when hidden teammate/opponent cards are swapped', () => {
    const state = simulateFirstLegalUntilHands(2);
    const context = contextForState(state);
    const hiddenSeats = SEATS.filter((seat) => seat !== context.seat);
    const left = hiddenSeats[0]!;
    const right = hiddenSeats[1]!;
    const swappedHands = {
      S: [...state.hands.S],
      E: [...state.hands.E],
      N: [...state.hands.N],
      W: [...state.hands.W],
    };
    const leftCard = swappedHands[left][0] as CardCode;
    const rightCard = swappedHands[right][0] as CardCode;
    swappedHands[left][0] = rightCard;
    swappedHands[right][0] = leftCard;
    const swappedState: DealSimState = {
      ...state,
      hands: swappedHands,
    };
    const swappedContext = contextForState(swappedState);
    expect(swappedContext).toEqual(context);
    expect(choosePlayV2WithTrace(swappedContext)).toEqual(
      choosePlayV2WithTrace(context),
    );
  });

  it('runs a complete deal through the V2 session with official settlement', async () => {
    const hands = roundRobinHands();
    const strategies = {
      S: createV2CoreSession(null, 'v2-s', { worlds: 2 }),
      E: createV2CoreSession(null, 'v2-e', { worlds: 2 }),
      N: createV2CoreSession(null, 'v2-n', { worlds: 2 }),
      W: createV2CoreSession(null, 'v2-w', { worlds: 2 }),
    };
    const result = await DealRunner.run({
      setup: {
        dealId: 'v2-session-full-deal',
        hands,
        leaderSeat: 'E',
        scoresBefore: { A: 0, B: 0 },
        totalPigHeads: { A: 0, B: 0 },
        wins: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
      },
      strategies,
      lightingMode: 'NONE',
    });
    expect(result.dealId).toBe('v2-session-full-deal');
    expect(result.playedCards.length).toBe(52);
    expect(result.score.players.S.finalScore).toBeTypeOf('number');
    expect(result.decisions).toBeGreaterThan(0);

    let simulated = createDealSimState(initialContext(hands, 'E'), hands);
    let guard = 0;
    while (simulated.phase === 'PLAYING') {
      guard += 1;
      if (guard > 100) throw new Error('V2 replay guard exceeded');
      const context = contextForState(simulated);
      const decision = strategies[simulated.turnSeat].choosePlay(context);
      simulated = applySimPlay(simulated, simulated.turnSeat, decision.card);
    }
    expect(simulated.outcome?.score.teams).toEqual(result.score.teams);
    expect(simulated.outcome?.roundSettlement).toEqual(result.roundSettlement);
  });
});
