import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  createFallbackStrategySession,
  type CardCode,
  type Seat,
  type StrategySession,
} from '@card-platform/pig-domain';
import {
  aggregateDealMirrors,
  buildDealMirrorReport,
  formatDealMirrorReport,
  runDealMirror,
} from '../src';

function sequentialHands(): Record<Seat, CardCode[]> {
  const cards = [...ALL_CARDS];
  return {
    S: cards.slice(0, 13),
    E: cards.slice(13, 26),
    N: cards.slice(26, 39),
    W: cards.slice(39, 52),
  };
}

function freshSession() {
  return createFallbackStrategySession();
}

describe('deal mirror', () => {
  it('zeroes ΔDeal when both systems play identically', async () => {
    const result = await runDealMirror({
      pairId: 'pair-1',
      context: {
        dealId: 'deal-1',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: -120, B: 80 },
        totalPigHeads: { A: 1, B: 2 },
        wins: { A: 1.5, B: 1 },
        roundNumber: 2,
        dealNumber: 1,
        dealLimit: 20,
      },
      systemA: freshSession,
      systemB: freshSession,
      lightingMode: 'NONE',
      fastFinish: false,
    });

    expect(result.runs[0].seating).toEqual({ SN: 'A', EW: 'B' });
    expect(result.runs[1].seating).toEqual({ SN: 'B', EW: 'A' });
    expect(result.runs[0].result.playedCards).toHaveLength(52);
    expect(result.runs[1].result.playedCards).toHaveLength(52);
    expect(result.deltaDeal).toBe(0);
    expect(result.systemAScores.total).toBe(result.systemBScores.total);
  });

  it('creates fresh sessions for every seat and every mirrored run', async () => {
    const created: StrategySession[] = [];
    const factory = () => {
      const session = createFallbackStrategySession();
      created.push(session);
      return session;
    };
    await runDealMirror({
      pairId: 'pair-fresh',
      context: {
        dealId: 'deal-fresh',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
        dealLimit: 20,
      },
      systemA: factory,
      systemB: factory,
      lightingMode: 'NONE',
    });

    expect(created).toHaveLength(8);
    expect(new Set(created).size).toBe(8);
  });

  it('is deterministic for the same deal and configuration', async () => {
    const context = {
      dealId: 'deal-deterministic',
      hands: sequentialHands(),
      leaderSeat: 'S' as const,
      leaderSource: 'SPADE_3' as const,
      scoresBefore: { A: -50, B: 120 },
      totalPigHeads: { A: 1, B: 0 },
      wins: { A: 0.5, B: 1.5 },
      roundNumber: 3,
      dealNumber: 1,
      dealLimit: 20,
    };
    const options = {
      pairId: 'pair-deterministic',
      context,
      systemA: freshSession,
      systemB: freshSession,
      lightingMode: 'SYSTEM' as const,
      fastFinish: false,
    };
    const first = await runDealMirror(options);
    const second = await runDealMirror(options);

    expect(first.runs[0].result.playedCards).toEqual(second.runs[0].result.playedCards);
    expect(first.runs[1].result.playedCards).toEqual(second.runs[1].result.playedCards);
    expect(first.deltaDeal).toBe(second.deltaDeal);
  });

  it('reports both mirrored runs through the progress hook', async () => {
    const started: number[] = [];
    await runDealMirror({
      pairId: 'pair-progress',
      context: {
        dealId: 'deal-progress',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 0, B: 0 },
        roundNumber: 1,
        dealNumber: 1,
        dealLimit: 20,
      },
      systemA: freshSession,
      systemB: freshSession,
      lightingMode: 'NONE',
      onRunStart: (runIndex) => started.push(runIndex),
    });

    expect(started).toEqual([0, 1]);
  });

  it('aggregates paired scores and outcome counters', async () => {
    const results = await Promise.all([
      runDealMirror({
        pairId: 'pair-a',
        context: {
          dealId: 'deal-a',
          hands: sequentialHands(),
          leaderSeat: 'S',
          leaderSource: 'SPADE_3',
          scoresBefore: { A: 0, B: 0 },
          roundNumber: 1,
          dealNumber: 1,
          dealLimit: 20,
        },
        systemA: freshSession,
        systemB: freshSession,
        lightingMode: 'NONE',
      }),
      runDealMirror({
        pairId: 'pair-b',
        context: {
          dealId: 'deal-b',
          hands: sequentialHands(),
          leaderSeat: 'S',
          leaderSource: 'SPADE_3',
          scoresBefore: { A: 0, B: 0 },
          roundNumber: 1,
          dealNumber: 1,
          dealLimit: 20,
        },
        systemA: freshSession,
        systemB: freshSession,
        lightingMode: 'NONE',
      }),
    ]);

    const aggregate = aggregateDealMirrors(results);
    expect(aggregate.pairs).toBe(2);
    expect(aggregate.deltaDealTotal).toBe(0);
    expect(aggregate.deltaDealMean).toBe(0);
    expect(aggregate.systemAScoreTotal).toBe(aggregate.systemBScoreTotal);
    expect(aggregate.aDecisions + aggregate.bDecisions).toBe(4 * 52);
  });

  it('includes both mirrored runs in the markdown report', async () => {
    const result = await runDealMirror({
      pairId: 'pair-markdown',
      context: {
        dealId: 'deal-markdown',
        hands: sequentialHands(),
        leaderSeat: 'S',
        leaderSource: 'SPADE_3',
        scoresBefore: { A: 40, B: -40 },
        roundNumber: 2,
        dealNumber: 3,
        dealLimit: 20,
      },
      systemA: freshSession,
      systemB: freshSession,
      lightingMode: 'NONE',
    });

    const markdown = formatDealMirrorReport(
      buildDealMirrorReport('pair-markdown', [result]),
    );

    expect(markdown).toContain('## Paired deals');
    expect(markdown).toContain('| 1 | 3 | 1 | A SN / B EW |');
    expect(markdown).toContain('| 1 | 3 | 2 | B SN / A EW |');
    expect(markdown).toContain('| 52 |');
  });
});
