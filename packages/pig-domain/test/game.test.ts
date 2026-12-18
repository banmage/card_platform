import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type Seat,
} from '../src/cards';
import { MatchController, detectFastFinish } from '../src/game';
import { getLegalCards } from '../src/legality';
import type { PlayDecisionContext, StrategySession } from '../src/strategy';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

describe('match controller', () => {
  it('runs a full five-round four-AI match using the shared rules engine', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });

    expect(match.state.phase).toBe('PLAYING');
    const result = await match.automateMatch();

    expect(result.phase).toBe('MATCH_END');
    expect(result.rounds).toHaveLength(5);
    expect(result.deals).toHaveLength(5);
    expect(result.matchResult).not.toBeNull();
    expect(result.deals.every(({ score }) => score.players !== undefined)).toBe(true);
    expect(result.hand).toEqual([]);
    expect('hands' in result).toBe(false);
    expect('originalHands' in result).toBe(false);
    expect('dealSeeds' in result).toBe(false);
  });

  it('plays all five rounds even after a team reaches three round wins', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });

    let guard = 0;
    while (match.state.rounds.length < 4) {
      if (guard++ > 2_000) throw new Error('match did not reach four rounds');
      if (match.state.phase === 'DEAL_END') {
        await match.advanceToNextDeal();
        continue;
      }
      if (match.state.currentTrick.length === 4) await match.settleCurrentTrick();
      else await match.advanceAi();
    }
    if (match.state.phase === 'DEAL_END') await match.advanceToNextDeal();

    expect(match.state.rounds).toHaveLength(4);
    expect(match.state.phase).toBe('PLAYING');
    expect(match.state.roundNumber).toBe(5);
    expect(match.state.wins.A >= 3 || match.state.wins.B >= 3).toBe(true);

    const final = await match.automateMatch();
    expect(final.phase).toBe('MATCH_END');
    expect(final.rounds).toHaveLength(5);
    expect(final.matchResult).not.toBeNull();
  });

  it('keeps completed deal snapshots for the review dialog', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });

    const result = await match.automateMatch();
    const deal = result.deals[0];

    expect(deal.originalHands.S).toHaveLength(13);
    expect(deal.originalHands.E).toHaveLength(13);
    expect(deal.originalHands.N).toHaveLength(13);
    expect(deal.originalHands.W).toHaveLength(13);
    expect(deal.playedCards).toHaveLength(52);
    expect(
      deal.capturedCards.S.length +
        deal.capturedCards.E.length +
        deal.capturedCards.N.length +
        deal.capturedCards.W.length,
    ).toBe(52);
    expect(deal.litCards.every(({ seat }) => ['S', 'E', 'N', 'W'].includes(seat))).toBe(true);
  });

  it('requires a valid human lighting submission before play begins', async () => {
    const match = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      seed: SEED,
      dealLimit: 1,
    });

    expect(match.state.phase).toBe('LIGHTING');
    const unheld = [PIG, SHEEP, TRANSFORMER, HEART_A].find((card) => !match.state.hand.includes(card));
    if (unheld === undefined) throw new Error('Expected an unheld lightable card');
    expect(() => match.submitHumanLighting([unheld])).toThrow('does not hold');
    expect(match.submitHumanLighting([]).phase).toBe('PLAYING');
  });

  it('uses the legality module for human actions and exposes all legal lead cards', async () => {
    const match = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      seed: SEED,
      dealLimit: 1,
    });
    match.submitHumanLighting([]);
    const state = match.state;

    if (state.turnSeat === 'S') {
      const legal = getLegalCards(
        state.hand,
        state.currentTrick,
        state.litCards.map(({ card }) => card),
        state.firstLedSuitStatus,
      );
      await match.playHumanCard(legal[0]);
      expect(match.state.playedCards).toHaveLength(1);
    } else {
      await expect(match.playHumanCard(state.hand[0])).rejects.toThrow(
        /not the human player turn|not seat S's turn/,
      );
    }
  });

  it('keeps the complete trick visible until explicitly settled', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });

    for (let index = 0; index < 4; index += 1) {
      await match.advanceAi();
      expect(match.state.currentTrick).toHaveLength(index + 1);
    }

    expect(match.state.trickNumber).toBe(1);
    await match.settleCurrentTrick();
    expect(match.state.currentTrick).toHaveLength(0);
    expect(match.state.trickNumber).toBe(2);
  });

  it('recommends a legal card only on the human south turn', async () => {
    const match = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      seed: SEED,
      dealLimit: 1,
    });
    match.submitHumanLighting([]);

    while (match.state.turnSeat !== 'S') await match.advanceAi();

    const legalCards = getLegalCards(
      match.state.hand,
      match.state.currentTrick,
      match.state.litCards.map(({ card }) => card),
      match.state.firstLedSuitStatus,
    );
    expect(legalCards).toContain(match.recommendHumanCard());
    await match.playHumanCard(legalCards[0]);
    expect(match.recommendHumanCard()).toBeNull();
  });

  it('exposes strategy reasons for human lighting and play recommendations', async () => {
    const match = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      seed: SEED,
      dealLimit: 1,
    });

    const lighting = match.recommendHumanLighting();
    expect(lighting).not.toBeNull();
    expect(lighting?.reasons.length).toBeGreaterThan(0);
    for (const card of lighting?.cards ?? []) {
      expect(match.state.hand).toContain(card);
    }

    match.submitHumanLighting(lighting?.cards ?? []);
    let guard = 0;
    while (match.state.turnSeat !== 'S') {
      if (guard++ > 200) throw new Error('did not reach the human turn');
      if (match.state.currentTrick.length === 4) await match.settleCurrentTrick();
      else await match.advanceAi();
    }

    const play = match.recommendHumanPlayDecision();
    expect(play).not.toBeNull();
    expect(play?.reason.length).toBeGreaterThan(0);
    expect(match.recommendHumanCard()).toBe(play?.card);

    await match.playHumanCard(play!.card);
    expect(match.recommendHumanPlayDecision()).toBeNull();
    expect(match.recommendHumanLighting()).toBeNull();
  });

  it('shares recommendation context with a trace-capable strategy session', async () => {
    const trace = { packageId: 'v2-team-search', marker: 'trace-only' };
    let seenContext: PlayDecisionContext | null = null;
    const traceSession: StrategySession = {
      strategyId: 'trace-test',
      strategyVersion: '1',
      configurationHash: 'trace-test',
      chooseLighting: () => ({ cards: [], reasons: ['test: no lighting'] }),
      choosePlay: (context) => ({
        card: context.legalCards[0] as CardCode,
        reason: 'test: plain',
      }),
      choosePlayWithTrace: (context) => {
        seenContext = context;
        return {
          decision: {
            card: context.legalCards[0] as CardCode,
            reason: 'test: traced',
          },
          trace,
        };
      },
    };
    const match = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      seed: SEED,
      dealLimit: 1,
      strategies: { S: traceSession },
    });
    match.submitHumanLighting([]);

    while (match.state.turnSeat !== 'S') {
      if (match.state.currentTrick.length === 4) await match.settleCurrentTrick();
      else await match.advanceAi();
    }

    const traced = match.recommendHumanPlayWithTrace();
    const capturedContext = seenContext as PlayDecisionContext | null;
    expect(capturedContext).not.toBeNull();
    expect(traced?.decision.card).toBe(capturedContext?.legalCards[0]);
    expect(traced?.trace).toEqual(trace);
    expect(match.recommendHumanPlayDecision()).toEqual(traced?.decision);
    expect(match.recommendHumanPlayDecisionWithTrace()).toEqual(traced);
  });
});

describe('fast finish detection', () => {
  function hands(overrides: Partial<Record<Seat, CardCode[]>>): Record<Seat, CardCode[]> {
    return { S: [], E: [], N: [], W: [], ...overrides };
  }

  function detect(overrides: Partial<Record<Seat, CardCode[]>>, leaderSeat: Seat = 'S') {
    return detectFastFinish({
      phase: 'PLAYING',
      hands: hands(overrides),
      leaderSeat,
      currentTrick: [],
    });
  }

  it('ends the deal when only non-scoring cards remain', () => {
    expect(
      detect({
        S: [encodeCard('♠', 2)],
        E: [encodeCard('♥', 5), PIG, SHEEP, TRANSFORMER],
      }),
    ).toBeNull();

    expect(
      detect({
        S: [encodeCard('♠', 2)],
        E: [encodeCard('♦', 2)],
        N: [encodeCard('♣', 3)],
      }),
    ).toEqual({ mode: 'DEAL_END', reason: 'NO_SCORING_CARDS', leaderSeat: 'S' });
  });

  it('auto-plays when the leader holds every top remaining card', () => {
    expect(
      detect({
        S: [encodeCard('♠', 14), encodeCard('♥', 14)],
        E: [encodeCard('♠', 13), encodeCard('♥', 13)],
        N: [encodeCard('♦', 2)],
      }),
    ).toEqual({ mode: 'AUTO_PLAY', reason: 'UNBEATABLE_LEADER', leaderSeat: 'S' });

    expect(
      detect({
        S: [encodeCard('♠', 14), encodeCard('♥', 12)],
        E: [encodeCard('♥', 13)],
      }),
    ).toBeNull();
  });

  it('does not fast-finish in the middle of a trick', () => {
    expect(
      detectFastFinish({
        phase: 'PLAYING',
        hands: hands({ S: [encodeCard('♠', 2)], E: [encodeCard('♦', 2)] }),
        leaderSeat: 'S',
        currentTrick: [{ seat: 'S', card: encodeCard('♠', 2) }],
      }),
    ).toBeNull();
  });
});
