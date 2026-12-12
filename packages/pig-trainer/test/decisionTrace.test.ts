import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  createFallbackStrategySession,
  type CardCode,
  type Seat,
  type StrategySession,
} from '@card-platform/pig-domain';
import {
  collectEndgameCounterfactuals,
  isEndgameDecision,
  playPosition,
  runCounterfactualDecision,
  runDealWithTrace,
  scorePressureBand,
  summarizeEndgameObservations,
  type SeatSessionFactories,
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

function sessions(): SeatSessionFactories {
  return {
    S: () => createFallbackStrategySession(),
    E: () => createFallbackStrategySession(),
    N: () => createFallbackStrategySession(),
    W: () => createFallbackStrategySession(),
  };
}

const setup = {
  dealId: 'trace-test',
  hands: sequentialHands(),
  leaderSeat: 'S' as const,
  leaderSource: 'INJECTED' as const,
  scoresBefore: { A: -120, B: 80 },
  roundNumber: 2,
  dealNumber: 2,
  dealLimit: 20,
};

describe('decision trace', () => {
  it('records every play decision with its legal set and chosen card', async () => {
    const trace = await runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
    });

    expect(trace.decisions).toHaveLength(52);
    expect(trace.result.decisions).toBe(52);
    expect(trace.decisions[0]?.seat).toBe('S');
    expect(trace.decisions[0]?.team).toBe('A');
    expect(trace.decisions[0]?.legalCards).toContain(trace.decisions[0]?.card);
    expect(trace.decisions[0]?.wasForced).toBe(false);
    for (const decision of trace.decisions) {
      expect(decision.legalCards).toContain(decision.card);
    }
  });

  it('can force a legal card without changing the rule path', async () => {
    const baseline = await runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
    });
    const first = baseline.decisions[0]!;
    const alternative = first.legalCards.find((card) => card !== first.card)!;

    const forced = await runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
      forcedPlays: [{ decisionIndex: first.index, card: alternative }],
    });

    expect(forced.decisions).toHaveLength(52);
    expect(forced.decisions[0]?.card).toBe(alternative);
    expect(forced.decisions[0]?.wasForced).toBe(true);
    expect(forced.result.playedCards[0]?.card).toBe(alternative);
  });

  it('rejects forcing an illegal card', async () => {
    const baseline = await runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
    });
    const first = baseline.decisions[0]!;
    const illegal = ALL_CARDS.find((card) => !first.legalCards.includes(card))!;

    await expect(runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
      forcedPlays: [{ decisionIndex: first.index, card: illegal }],
    })).rejects.toThrow(/not legal/);
  });
});

describe('counterfactual comparison', () => {
  it('replays one alternative and reports score deltas', async () => {
    const baseline = await runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
    });
    const first = baseline.decisions[0]!;
    const alternative = first.legalCards.find((card) => card !== first.card)!;

    const comparisons = await runCounterfactualDecision({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
      baseline,
      decisionIndex: first.index,
      alternatives: [alternative],
    });

    expect(comparisons).toHaveLength(1);
    const comparison = comparisons[0]!;
    expect(comparison.baselineCard).toBe(first.card);
    expect(comparison.alternativeCard).toBe(alternative);
    expect(Number.isFinite(comparison.deltaTeamScore)).toBe(true);
    expect(Number.isFinite(comparison.deltaOpponentScore)).toBe(true);
    expect(comparison.baselineOutcome.teamScore).toBe(
      baseline.result.teamScoresAfter.A,
    );
  });

  it('rejects an alternative that is not legal', async () => {
    const baseline = await runDealWithTrace({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
    });
    const first = baseline.decisions[0]!;
    const illegal = ALL_CARDS.find((card) => !first.legalCards.includes(card))!;

    await expect(runCounterfactualDecision({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
      baseline,
      decisionIndex: first.index,
      alternatives: [illegal],
    })).rejects.toThrow(/not legal/);
  });
});

describe('endgame analysis', () => {
  it('classifies position, score pressure and endgame decisions', () => {
    expect(playPosition([])).toBe('LEAD');
    expect(playPosition([{ seat: 'S', card: 0 }])).toBe('SECOND');
    expect(playPosition([{ seat: 'S', card: 0 }, { seat: 'E', card: 1 }])).toBe('THIRD');
    expect(playPosition([
      { seat: 'S', card: 0 },
      { seat: 'E', card: 1 },
      { seat: 'N', card: 2 },
    ])).toBe('FOURTH');

    expect(scorePressureBand({ A: 0, B: 0 })).toBe('LOW');
    expect(scorePressureBand({ A: 400, B: -100 })).toBe('MEDIUM');
    expect(scorePressureBand({ A: -800, B: 300 })).toBe('HIGH');
  });

  it('collects counterfactuals only for endgame decisions', async () => {
    const collection = await collectEndgameCounterfactuals({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
      criteria: { maxHandCards: 3 },
      maxAlternatives: 1,
    });

    expect(collection.observations.length).toBeGreaterThan(0);
    for (const observation of collection.observations) {
      expect(observation.handCards).toBeLessThanOrEqual(3);
      expect(observation.deltaTeamScore).toBe(
        observation.alternativeOutcome.teamScore -
          observation.baselineOutcome.teamScore,
      );
    }
    expect(
      collection.trace.decisions.some((decision) => isEndgameDecision(
        decision,
        { maxHandCards: 3 },
      )),
    ).toBe(true);
  });

  it('groups observations by cluster without treating every row as independent', async () => {
    const collection = await collectEndgameCounterfactuals({
      setup,
      sessions: sessions(),
      lightingMode: 'NONE',
      fastFinish: false,
      criteria: { maxHandCards: 3 },
      maxAlternatives: 1,
    });
    const summary = summarizeEndgameObservations(collection.observations, {
      bootstrap: { samples: 100, seed: 'test' },
    });

    expect(summary.overall.observations).toBe(collection.observations.length);
    expect(summary.overall.clusters).toBe(1);
    expect(summary.groups.some((group) => group.dimension === 'position')).toBe(true);
    expect(summary.overall.lower).toBeLessThanOrEqual(summary.overall.estimate);
    expect(summary.overall.upper).toBeGreaterThanOrEqual(summary.overall.estimate);
  });
});
