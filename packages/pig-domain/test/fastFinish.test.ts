import { describe, expect, it } from 'vitest';
import {
  MatchController,
  SEATS,
  createFallbackStrategySession,
  detectFastFinish,
  type MatchControllerSnapshot,
  type MatchGameState,
  type Seat,
  type StrategySession,
} from '../src';

function seedFor(value: number): string {
  return value.toString(16).padStart(64, '0');
}

function strategies(): Record<Seat, StrategySession> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, createFallbackStrategySession()]),
  ) as Record<Seat, StrategySession>;
}

function detection(state: MatchGameState, match: MatchController) {
  return detectFastFinish({
    phase: state.phase,
    hands: match.authoritativeHands(),
    leaderSeat: state.leaderSeat,
    currentTrick: state.currentTrick,
  });
}

async function advanceUntilFastFinishWindow(match: MatchController): Promise<void> {
  for (let guard = 0; guard < 2_000; guard += 1) {
    const state = match.state;
    if (state.phase !== 'PLAYING' || state.deals.length > 0) return;
    if (state.currentTrick.length === 4) {
      await match.settleCurrentTrick();
      continue;
    }
    if (detection(state, match) !== null) return;
    await match.advanceAi();
  }
  throw new Error('no fast-finish window reached');
}

async function playMatch(
  seed: string,
  fastFinish: boolean,
): Promise<{ readonly state: MatchGameState; readonly plays: number }> {
  const base = createFallbackStrategySession();
  const counter = { plays: 0 };
  const strategy: StrategySession = {
    ...base,
    choosePlay(context) {
      counter.plays += 1;
      return base.choosePlay(context);
    },
  };
  const match = await MatchController.create({
    mode: 'FOUR_AI',
    seed,
    dealLimit: 1,
    fastFinish,
    strategy,
  });
  const state = await match.automateMatch();
  return { state, plays: counter.plays };
}

function outcome(state: MatchGameState) {
  return {
    deals: state.deals.map(({ score }) => score),
    rounds: state.rounds,
    wins: state.wins,
    totalPigHeads: state.totalPigHeads,
    matchResult: state.matchResult,
  };
}

describe('fast finish', () => {
  it('completes the remaining tricks without changing the scoring outcome', async () => {
    const seed = seedFor(1);
    const normal = await playMatch(seed, false);
    const fast = await playMatch(seed, true);

    expect(fast.state.deals).toHaveLength(normal.state.deals.length);
    expect(fast.state.deals.every(({ playedCards }) => playedCards.length === 52)).toBe(true);
    expect(outcome(fast.state)).toEqual(outcome(normal.state));
    // Fast finish must bypass at least one strategy decision.
    expect(fast.plays).toBeLessThan(normal.plays);
  });

  it('leaves the match untouched when fast finish is disabled', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: seedFor(1),
      dealLimit: 1,
      fastFinish: false,
    });
    await advanceUntilFastFinishWindow(match);

    const state = match.state;
    expect(state.phase).toBe('PLAYING');
    expect(state.playedCards.length).toBeLessThan(52);
    const snapshot = match.snapshot();

    await match.completeFastFinish();

    expect(match.snapshot()).toEqual(snapshot);
    expect(match.state.fastFinish).toBeNull();
  });

  it('can advance an AUTO_PLAY window explicitly after restoring a snapshot', async () => {
    const seed = seedFor(1);
    const original = await MatchController.create({
      mode: 'FOUR_AI',
      seed,
      dealLimit: 1,
      fastFinish: false,
    });
    await advanceUntilFastFinishWindow(original);

    const state = original.state;
    expect(detection(state, original)).toMatchObject({
      mode: 'AUTO_PLAY',
      reason: 'UNBEATABLE_LEADER',
    });

    const snapshot: MatchControllerSnapshot = original.snapshot();
    const enabled = structuredClone(snapshot);
    (enabled.state as { fastFinishEnabled?: boolean }).fastFinishEnabled = true;
    const restored = MatchController.restore(enabled, { strategies: strategies() });

    expect(restored.state.fastFinish).toMatchObject({ mode: 'AUTO_PLAY' });
    await restored.completeFastFinish();
    const restoredState = await restored.automateMatch();

    const normalState = await original.automateMatch();
    expect(outcome(restoredState)).toEqual(outcome(normalState));
  });

  it('can step through a fast-finish trick without auto-completing the deal', async () => {
    const seed = seedFor(1);
    const original = await MatchController.create({
      mode: 'FOUR_AI',
      seed,
      dealLimit: 1,
      fastFinish: false,
    });
    await advanceUntilFastFinishWindow(original);

    const snapshot = original.snapshot();
    (snapshot.state as { fastFinishEnabled?: boolean }).fastFinishEnabled = true;
    const stepped = MatchController.restore(snapshot, {
      strategies: strategies(),
      autoCompleteFastFinish: false,
    });

    expect(stepped.state.fastFinish).not.toBeNull();
    const playedBefore = stepped.state.playedCards.length;

    for (let index = 0; index < 4; index += 1) {
      await stepped.advanceFastFinishCard();
      expect(stepped.state.playedCards.length).toBe(playedBefore + index + 1);
      expect(stepped.state.currentTrick).toHaveLength(index + 1);
    }

    await stepped.settleCurrentTrick();

    expect(stepped.state.playedCards.length).toBe(playedBefore + 4);
    expect(stepped.state.currentTrick).toHaveLength(0);
    if (stepped.state.playedCards.length < 52) {
      expect(stepped.state.phase).toBe('PLAYING');
    }
  });

  it('stepping the whole fast-finish window matches one-shot completion', async () => {
    const seed = seedFor(1);
    const original = await MatchController.create({
      mode: 'FOUR_AI',
      seed,
      dealLimit: 1,
      fastFinish: false,
    });
    await advanceUntilFastFinishWindow(original);

    const snapshot = original.snapshot();
    (snapshot.state as { fastFinishEnabled?: boolean }).fastFinishEnabled = true;
    const stepped = MatchController.restore(structuredClone(snapshot), {
      strategies: strategies(),
      autoCompleteFastFinish: false,
    });
    const completed = MatchController.restore(structuredClone(snapshot), {
      strategies: strategies(),
    });

    let guard = 0;
    while (stepped.state.phase === 'PLAYING') {
      if (guard++ > 20) throw new Error('stepped fast finish did not terminate');
      expect(stepped.state.fastFinish).not.toBeNull();
      for (let index = 0; index < 4; index += 1) await stepped.advanceFastFinishCard();
      expect(stepped.state.currentTrick).toHaveLength(4);
      await stepped.settleCurrentTrick();
    }

    await completed.completeFastFinish();
    expect(outcome(stepped.state)).toEqual(outcome(completed.state));
  });
});
