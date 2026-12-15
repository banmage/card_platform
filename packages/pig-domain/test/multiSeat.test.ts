import { describe, expect, it } from 'vitest';
import { getLegalCards } from '../src/legality';
import { MatchController } from '../src/game';
import { createFallbackStrategySession, type StrategySession } from '../src/strategy';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

function baseline(): StrategySession {
  return createFallbackStrategySession();
}

async function playHumanSeatsToEnd(match: MatchController): Promise<void> {
  let guard = 0;
  while (match.state.phase !== 'MATCH_END') {
    if (guard++ > 4_000) throw new Error('multi-seat match did not terminate');
    const state = match.state;
    if (state.phase === 'DEAL_END') {
      await match.advanceToNextDeal();
      continue;
    }
    if (state.phase === 'LIGHTING') {
      for (const seat of match.humanSeatList) {
        if (!match.hasSubmittedLighting(seat)) match.submitLighting(seat, []);
      }
      continue;
    }
    if (state.currentTrick.length === 4) {
      await match.settleCurrentTrick();
      continue;
    }
    const seat = state.turnSeat;
    if (match.humanSeatList.includes(seat)) {
      const legal = getLegalCards(
        match.handFor(seat),
        state.currentTrick,
        state.litCards.map(({ card }) => card),
        state.firstLedSuitStatus,
      );
      const card = legal[0];
      if (card === undefined) throw new Error(`No legal card for seat ${seat}`);
      await match.playCard(seat, card);
    } else {
      await match.advanceAi();
    }
  }
}

describe('multi-seat match controller', () => {
  it('supports two human seats with per-seat strategies and hidden hands', async () => {
    const strategies = { S: baseline(), E: baseline() };
    const match = await MatchController.create({
      mode: 'MULTI_SEAT',
      seed: SEED,
      dealLimit: 1,
      humanSeats: ['S', 'E'],
      strategies,
    });

    expect(match.humanSeatList).toEqual(['S', 'E']);
    expect(match.state.phase).toBe('LIGHTING');
    expect(match.state.hand).toEqual(match.handFor('S'));
    expect(match.handFor('S')).toHaveLength(13);
    expect(match.handFor('E')).toHaveLength(13);
    expect(match.authoritativeHands().N).toHaveLength(13);

    // AI seats submit before the humans, but the shared state must not reveal
    // whether any other seat has lit while lighting is still hidden.
    const lighting = match.state.lightingStatus;
    expect(lighting.every((entry) => entry.submitted === false && entry.count === 0)).toBe(true);

    match.submitLighting('S', []);
    expect(match.state.phase).toBe('LIGHTING');
    expect(match.state.lightingStatus.every((entry) => !entry.submitted)).toBe(true);
    match.submitLighting('E', []);
    expect(match.state.phase).toBe('PLAYING');
    expect(match.state.lightingStatus.every((entry) => entry.submitted)).toBe(true);

    await playHumanSeatsToEnd(match);
    const final = match.state;
    expect(final.phase).toBe('MATCH_END');
    expect(final.rounds).toHaveLength(5);
    expect(final.deals).toHaveLength(5);
    expect(final.matchResult).not.toBeNull();
    expect(final.hand).toEqual([]);
  });

  it('does not let AI act for a human seat and rejects wrong-seat actions', async () => {
    const match = await MatchController.create({
      mode: 'MULTI_SEAT',
      seed: SEED,
      dealLimit: 1,
      humanSeats: ['S', 'E'],
      strategies: { S: baseline(), E: baseline() },
    });
    match.submitLighting('S', []);
    match.submitLighting('E', []);

    // Advance AI turns until a human decision point.
    let guard = 0;
    while (!match.humanSeatList.includes(match.state.turnSeat)) {
      if (guard++ > 100) throw new Error('did not reach a human turn');
      if (match.state.currentTrick.length === 4) await match.settleCurrentTrick();
      else await match.advanceAi();
    }
    const humanSeat = match.state.turnSeat;
    const before = match.state;
    const after = await match.advanceAi();
    expect(after).toEqual(before);

    const otherHuman = match.humanSeatList.find((seat) => seat !== humanSeat);
    if (otherHuman === undefined) throw new Error('Expected two human seats');
    await expect(match.playCard(otherHuman, match.handFor(otherHuman)[0]!)).rejects.toThrow(
      /not seat/,
    );

    const lightingMatch = await MatchController.create({
      mode: 'MULTI_SEAT',
      seed: SEED,
      dealLimit: 1,
      humanSeats: ['S', 'E'],
    });
    expect(() => lightingMatch.submitLighting('N', [])).toThrow(/not controlled by a human/);
  });

  it('recommends a legal card for each human seat and rejects automation', async () => {
    const match = await MatchController.create({
      mode: 'MULTI_SEAT',
      seed: SEED,
      dealLimit: 1,
      humanSeats: ['S', 'E'],
      strategies: { S: baseline(), E: baseline() },
    });
    match.submitLighting('S', []);
    match.submitLighting('E', []);

    let guard = 0;
    while (!match.humanSeatList.includes(match.state.turnSeat)) {
      if (guard++ > 100) throw new Error('did not reach a human turn');
      if (match.state.currentTrick.length === 4) await match.settleCurrentTrick();
      else await match.advanceAi();
    }
    const seat = match.state.turnSeat;
    const legal = getLegalCards(
      match.handFor(seat),
      match.state.currentTrick,
      match.state.litCards.map(({ card }) => card),
      match.state.firstLedSuitStatus,
    );
    const recommendation = match.recommendCard(seat);
    expect(recommendation).not.toBeNull();
    expect(legal).toContain(recommendation);

    await expect(match.automateMatch()).rejects.toThrow(/all seats are AI/);
  });

  it('requires at least one human seat in MULTI_SEAT mode', async () => {
    await expect(
      MatchController.create({
        mode: 'MULTI_SEAT',
        seed: SEED,
        humanSeats: [],
      }),
    ).rejects.toThrow(/at least one human seat/);
    await expect(
      MatchController.create({
        mode: 'MULTI_SEAT',
        seed: SEED,
        humanSeats: ['S', 'S'],
      }),
    ).rejects.toThrow(/duplicates/);
  });
});
