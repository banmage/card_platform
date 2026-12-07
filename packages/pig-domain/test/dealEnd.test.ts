import { describe, expect, it } from 'vitest';
import {
  MatchController,
  SEATS,
  createFallbackStrategySession,
  type Seat,
  type StrategySession,
} from '../src';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

function strategies(): Record<Seat, StrategySession> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, createFallbackStrategySession()]),
  ) as Record<Seat, StrategySession>;
}

async function playUntilDealEnd(match: MatchController): Promise<void> {
  for (let guard = 0; guard < 2_000; guard += 1) {
    const state = match.state;
    if (state.phase === 'DEAL_END') return;
    if (state.phase === 'LIGHTING') {
      throw new Error('four-AI match unexpectedly needs manual lighting');
    }
    if (state.currentTrick.length === 4) await match.settleCurrentTrick();
    else await match.advanceAi();
  }
  throw new Error('match did not reach DEAL_END');
}

describe('deal end pause', () => {
  it('waits for an explicit next-deal request before starting the following deal', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 3,
    });

    await playUntilDealEnd(match);
    const paused = match.state;

    expect(paused.phase).toBe('DEAL_END');
    expect(paused.roundNumber).toBe(1);
    expect(paused.dealNumber).toBe(1);
    expect(paused.deals).toHaveLength(1);
    expect(paused.deals[0]?.playedCards).toHaveLength(52);
    expect(paused.playedCards).toHaveLength(52);
    expect('pendingDeal' in paused).toBe(false);

    const next = await match.advanceToNextDeal();
    expect(next.phase).toBe('PLAYING');
    expect(next.roundNumber).toBe(1);
    expect(next.dealNumber).toBe(2);
    expect(next.deals).toHaveLength(1);
    expect(next.playedCards).toHaveLength(0);
  });

  it('starts a new round after the last deal of a round', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });

    await playUntilDealEnd(match);
    expect(match.state.phase).toBe('DEAL_END');
    expect(match.state.rounds).toHaveLength(1);

    const next = await match.advanceToNextDeal();
    expect(next.phase).toBe('PLAYING');
    expect(next.roundNumber).toBe(2);
    expect(next.dealNumber).toBe(1);
    expect(next.rounds).toHaveLength(1);
    expect(next.teamScores).toEqual({ A: 0, B: 0 });
  });

  it('rejects next-deal requests outside the deal-end pause', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 3,
    });

    await expect(match.advanceToNextDeal()).rejects.toThrow(/deal has ended/i);
    await playUntilDealEnd(match);
    await match.advanceToNextDeal();
    await expect(match.advanceToNextDeal()).rejects.toThrow(/deal has ended/i);
  });

  it('preserves the pause and pending next deal across snapshot restore', async () => {
    const original = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 3,
    });
    await playUntilDealEnd(original);

    const snapshot = original.snapshot();
    const restored = MatchController.restore(snapshot, { strategies: strategies() });

    expect(restored.state).toEqual(original.state);
    const next = await restored.advanceToNextDeal();
    expect(next.phase).toBe('PLAYING');
    expect(next.roundNumber).toBe(1);
    expect(next.dealNumber).toBe(2);
  });
});
