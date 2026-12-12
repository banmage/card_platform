import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  DealRunner,
  HEART_A,
  MatchController,
  PIG,
  SEATS,
  createFallbackStrategySession,
  type CardCode,
  type LightingContext,
  type PlayDecisionContext,
  type Seat,
  type StrategySession,
} from '../src';

function seedFor(value: number): string {
  return value.toString(16).padStart(64, '0');
}

/** Four deterministic 13-card hands; S holds ♠3 and the pig. */
function sequentialHands(): Record<Seat, CardCode[]> {
  const cards = [...ALL_CARDS];
  return {
    S: cards.slice(0, 13),
    E: cards.slice(13, 26),
    N: cards.slice(26, 39),
    W: cards.slice(39, 52),
  };
}

function fallbackStrategies(): Record<Seat, StrategySession> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, createFallbackStrategySession()]),
  ) as Record<Seat, StrategySession>;
}

function recordingSession(
  id: string,
  calls: { lighting: LightingContext[]; play: PlayDecisionContext[] },
): StrategySession {
  const base = createFallbackStrategySession();
  return {
    ...base,
    strategyId: id,
    chooseLighting(hand, context) {
      if (context) calls.lighting.push(context);
      return { cards: [], reasons: [id] };
    },
    choosePlay(context) {
      calls.play.push(context);
      return base.choosePlay(context);
    },
  };
}

describe('per-seat strategies', () => {
  it('honours FOUR_AI per-seat overrides', async () => {
    const calls = {
      s: { lighting: [] as LightingContext[], play: [] as PlayDecisionContext[] },
      e: { lighting: [] as LightingContext[], play: [] as PlayDecisionContext[] },
      n: { lighting: [] as LightingContext[], play: [] as PlayDecisionContext[] },
      w: { lighting: [] as LightingContext[], play: [] as PlayDecisionContext[] },
    };
    const strategies: Record<Seat, StrategySession> = {
      S: recordingSession('seat-s', calls.s),
      E: recordingSession('seat-e', calls.e),
      N: recordingSession('seat-n', calls.n),
      W: recordingSession('seat-w', calls.w),
    };

    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: seedFor(11),
      dealLimit: 1,
      fastFinish: false,
      strategies,
    });
    const final = await match.automateMatch();

    expect(['DEAL_END', 'MATCH_END']).toContain(final.phase);
    expect(final.deals.length).toBeGreaterThan(0);
    expect(calls.s.play.length).toBeGreaterThan(0);
    expect(calls.e.play.length).toBeGreaterThan(0);
    expect(calls.n.play.length).toBeGreaterThan(0);
    expect(calls.w.play.length).toBeGreaterThan(0);
    expect(calls.s.play.every((context) => context.seat === 'S')).toBe(true);
    expect(calls.e.play.every((context) => context.seat === 'E')).toBe(true);
    expect(calls.n.play.every((context) => context.seat === 'N')).toBe(true);
    expect(calls.w.play.every((context) => context.seat === 'W')).toBe(true);
    expect(match.strategyFor('S').strategyId).toBe('seat-s');
    expect(match.strategyFor('N').strategyId).toBe('seat-n');
  });

  it('keeps the shared strategy for callers that only pass `strategy`', async () => {
    const shared = createFallbackStrategySession();
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: seedFor(12),
      dealLimit: 1,
      strategy: shared,
    });
    for (const seat of SEATS) expect(match.strategyFor(seat)).toBe(shared);
  });

  it('gives each seat its own fallback when no strategy is supplied', async () => {
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: seedFor(13),
      dealLimit: 1,
    });
    const sessions = SEATS.map((seat) => match.strategyFor(seat));
    expect(new Set(sessions).size).toBe(4);
  });
});

describe('DealRunner', () => {
  it('runs a complete deal through the authoritative controller', async () => {
    const result = await DealRunner.run({
      setup: {
        dealId: 'runner-1',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: -120, B: 80 },
        totalPigHeads: { A: 1, B: 2 },
        wins: { A: 1, B: 1.5 },
        roundNumber: 2,
        dealNumber: 1,
        dealLimit: 20,
      },
      strategies: fallbackStrategies(),
      lightingMode: 'NONE',
      fastFinish: false,
    });

    expect(result.dealId).toBe('runner-1');
    expect(result.playedCards).toHaveLength(52);
    expect(result.decisions).toBe(52);
    expect(result.teamScoresBefore).toEqual({ A: -120, B: 80 });
    expect(result.score.teams.A + result.score.teams.B).toBe(0);
    expect(result.flags.slam).toBe(result.score.isSlam);
    expect(result.flags.slamAllLit).toBe(result.score.slamAllLit);
    expect(result.flags.threshold).toBe(result.roundSettlement?.reason === 'THRESHOLD');
    const expectedAfter = result.score.isSlam
      ? (() => {
          const slamTeam = result.score.slamSeat === 'S' || result.score.slamSeat === 'N' ? 'A' : 'B';
          const winning = result.score.slamAllLit ? 1000 : 990;
          const losing = result.score.slamAllLit ? -990 : -1000;
          return slamTeam === 'A'
            ? { A: winning, B: losing }
            : { A: losing, B: winning };
        })()
      : { A: -120 + result.score.teams.A, B: 80 + result.score.teams.B };
    expect(result.teamScoresAfter).toEqual(expectedAfter);
  });

  it('lets system lighting decide during the deal', async () => {
    const strategies = fallbackStrategies();
    const lighting: Record<Seat, CardCode[]> = { S: [PIG], E: [], N: [], W: [] };
    const withLighting: Record<Seat, StrategySession> = {
      S: { ...strategies.S, chooseLighting: () => ({ cards: lighting.S, reasons: ['test'] }) },
      E: { ...strategies.E, chooseLighting: () => ({ cards: lighting.E, reasons: ['test'] }) },
      N: { ...strategies.N, chooseLighting: () => ({ cards: lighting.N, reasons: ['test'] }) },
      W: { ...strategies.W, chooseLighting: () => ({ cards: lighting.W, reasons: ['test'] }) },
    };

    const result = await DealRunner.run({
      setup: {
        dealId: 'runner-light',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
      },
      strategies: withLighting,
      lightingMode: 'SYSTEM',
    });

    expect(result.litCards).toEqual([{ card: PIG, seat: 'S', isAuto: false }]);
  });

  it('applies fixed preset lights without asking the strategy', async () => {
    const result = await DealRunner.run({
      setup: {
        dealId: 'runner-fixed',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
        presetLights: [{ card: PIG, seat: 'S', isAuto: false }],
      },
      strategies: fallbackStrategies(),
      lightingMode: 'FIXED',
    });

    expect(result.litCards).toEqual([{ card: PIG, seat: 'S', isAuto: false }]);
  });

  it('rejects a fixed light that the seat does not hold', async () => {
    await expect(DealRunner.run({
      setup: {
        dealId: 'runner-fixed-illegal',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
        presetLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      },
      strategies: fallbackStrategies(),
      lightingMode: 'FIXED',
    })).rejects.toThrow();
  });

  it('rejects an illegal first-deal leader', async () => {
    await expect(DealRunner.run({
      setup: {
        dealId: 'runner-bad-leader',
        hands: sequentialHands(),
        leaderSeat: 'E',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
      },
      strategies: fallbackStrategies(),
    })).rejects.toThrow(/♠3/);
  });

  it('rejects a score that would already have ended the round', async () => {
    await expect(DealRunner.run({
      setup: {
        dealId: 'runner-bad-score',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 1000, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
      },
      strategies: fallbackStrategies(),
    })).rejects.toThrow(/strictly inside/);
  });

  it('rejects a deal number outside the deal limit', async () => {
    await expect(DealRunner.run({
      setup: {
        dealId: 'runner-bad-number',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'INJECTED',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 21,
        dealLimit: 20,
      },
      strategies: fallbackStrategies(),
    })).rejects.toThrow(/dealNumber/);
  });
});
