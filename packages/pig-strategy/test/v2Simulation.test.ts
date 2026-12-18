import { describe, expect, it } from 'vitest';
import {
  DealRunner,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
} from '@card-platform/pig-domain';
import {
  applySimPlay,
  createDealSimState,
  getSimLegalCards,
  type DealSimState,
} from '../src/v2/simulation';
import {
  firstLegalSession,
  initialContext,
  roundRobinHands,
} from './v2TestFixtures';

function firstLegalStrategies() {
  return {
    S: firstLegalSession(),
    E: firstLegalSession(),
    N: firstLegalSession(),
    W: firstLegalSession(),
  };
}

describe('V2 official pure simulation (P1)', () => {
  it('matches DealRunner official score and round settlement for a full deal', async () => {
    const hands = roundRobinHands();
    const leaderSeat: Seat = 'E'; // round-robin puts ♠3 (code 1) in East's hand.
    const runner = await DealRunner.run({
      setup: {
        dealId: 'v2-simulation-check',
        hands,
        leaderSeat,
        scoresBefore: { A: 0, B: 0 },
        totalPigHeads: { A: 0, B: 0 },
        wins: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
      },
      strategies: firstLegalStrategies(),
      lightingMode: 'NONE',
    });

    let state: DealSimState = createDealSimState(
      initialContext(hands, leaderSeat),
      hands,
    );
    const initialSnapshot = JSON.stringify(state);
    let guard = 0;
    while (state.phase === 'PLAYING') {
      guard += 1;
      if (guard > 100) throw new Error('simulation guard exceeded');
      const legal = getSimLegalCards(state);
      state = applySimPlay(state, state.turnSeat, legal[0] as CardCode);
    }
    expect(JSON.parse(initialSnapshot)).toEqual(JSON.parse(JSON.stringify(
      createDealSimState(initialContext(hands, leaderSeat), hands),
    )));
    expect(state.phase).toBe('DEAL_END');
    expect(state.outcome).not.toBeNull();
    const outcome = state.outcome!;
    expect(outcome.score.teams).toEqual(runner.score.teams);
    expect(outcome.score.isSlam).toBe(runner.score.isSlam);
    expect(outcome.score.slamSeat).toBe(runner.score.slamSeat);
    expect(outcome.score.players).toEqual(runner.score.players);
    expect(outcome.roundSettlement).toEqual(runner.roundSettlement);
    expect(state.teamScores).toEqual(runner.teamScoresAfter);
    expect(state.capturedCards).toEqual(runner.capturedCards);
    expect(state.playedCards).toEqual(runner.playedCards);
  });

  it('never mutates the input state and rejects illegal transitions', () => {
    const hands = roundRobinHands();
    const context = initialContext(hands, 'E');
    const state = createDealSimState(context, hands);
    const before = JSON.stringify(state);
    const legal = getSimLegalCards(state);
    const next = applySimPlay(state, state.turnSeat, legal[0] as CardCode);
    expect(JSON.stringify(state)).toBe(before);
    expect(next).not.toBe(state);
    expect(next.playedCards.length).toBe(1);
    expect(next.hands[state.turnSeat].length).toBe(12);
    expect(() =>
      applySimPlay(state, state.turnSeat, legal[1] as CardCode),
    ).not.toThrow();
    const notInHand = hands.S.find((card) => !hands.E.includes(card)) as CardCode;
    expect(() => applySimPlay(state, 'E', notInHand)).toThrow();
  });

  it('settles a final-round threshold deal with the official match outcome', () => {
    const hands = roundRobinHands();
    const context: PlayDecisionContext = initialContext(hands, 'E', {
      roundNumber: 5,
      dealNumber: 1,
      teamScores: { A: 900, B: -900 },
      wins: { A: 5, B: 0 },
      totalPigHeads: { A: 0, B: 0 },
    });
    let state = createDealSimState(context, hands);
    let guard = 0;
    while (state.phase === 'PLAYING') {
      guard += 1;
      if (guard > 100) throw new Error('simulation guard exceeded');
      const legal = getSimLegalCards(state);
      state = applySimPlay(state, state.turnSeat, legal[0] as CardCode);
    }
    expect(state.phase).toBe('MATCH_END');
    expect(state.outcome?.matchResult).not.toBeNull();
    expect(state.outcome?.matchResult?.winner).toBe('A');
  });
});
