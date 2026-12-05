import { describe, expect, it } from 'vitest';
import {
  MatchController,
  SEATS,
  createFallbackStrategySession,
  type MatchControllerSnapshot,
  type Seat,
  type StrategySession,
} from '../src';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

function strategies(): Record<Seat, StrategySession> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, createFallbackStrategySession()]),
  ) as Record<Seat, StrategySession>;
}

function tamper(snapshot: MatchControllerSnapshot): MatchControllerSnapshot {
  return structuredClone(snapshot);
}

describe('match controller snapshots', () => {
  it('restores a partially played match and finishes it deterministically', async () => {
    const original = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });

    for (let step = 0; step < 6; step += 1) {
      if (original.state.currentTrick.length === 4) {
        await original.settleCurrentTrick();
      } else {
        await original.advanceAi();
      }
    }

    const snapshot = original.snapshot();
    const restored = MatchController.restore(snapshot, { strategies: strategies() });

    expect(restored.state).toEqual(original.state);
    expect('hands' in restored.state).toBe(false);

    const originalResult = await original.automateMatch();
    const restoredResult = await restored.automateMatch();
    expect(restoredResult).toEqual(originalResult);

    const finalRestored = MatchController.restore(original.snapshot(), {
      strategies: strategies(),
    });
    expect(finalRestored.state).toEqual(original.state);
  });

  it('rejects a snapshot whose hidden hands no longer form a full deck', async () => {
    const original = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
    });
    const snapshot = tamper(original.snapshot());
    const corrupted = snapshot as unknown as {
      state: { hands: Record<Seat, number[]> };
    };
    corrupted.state.hands.S[0] = corrupted.state.hands.E[0];

    expect(() => MatchController.restore(snapshot, { strategies: strategies() })).toThrow(
      /deck|duplicate/i,
    );
  });
});
