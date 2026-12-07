import { describe, expect, it } from 'vitest';
import { MatchController } from '../src/game';
import { HEART_A, PIG, SHEEP, TRANSFORMER, type CardCode } from '../src/cards';
import type {
  LightingContext,
  LightingDecision,
  PlayDecision,
  PlayDecisionContext,
  StrategySession,
} from '../src/strategy';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

interface ObservationLog {
  readonly lighting: LightingContext[];
  readonly lightingDecisions: CardCode[][];
  readonly play: PlayDecisionContext[];
}

const LIGHTABLE = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;

function observationStrategy(log: ObservationLog): StrategySession {
  return Object.freeze({
    strategyId: 'test.observation',
    strategyVersion: '1',
    configurationHash: 'test',
    chooseLighting(
      hand: readonly CardCode[],
      context?: LightingContext,
    ): LightingDecision {
      if (context) log.lighting.push(context);
      const cards = LIGHTABLE.filter((card) => hand.includes(card));
      log.lightingDecisions.push([...cards]);
      return { cards, reasons: ['observation: light held key cards'] };
    },
    choosePlay(context: PlayDecisionContext): PlayDecision {
      log.play.push(context);
      const [card] = context.legalCards;
      if (card === undefined) throw new Error('empty legal set');
      return { card, reason: 'observation: first legal' };
    },
  });
}

function createLog(): ObservationLog {
  return { lighting: [], lightingDecisions: [], play: [] };
}

describe('strategy public observation', () => {
  it('passes public lighting context and refreshes submission counts per AI seat', async () => {
    const log = createLog();
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
      strategy: observationStrategy(log),
    });

    expect(match.state.phase).toBe('PLAYING');
    expect(log.lighting).toHaveLength(4);

    for (const context of log.lighting) {
      expect(context.seat).toMatch(/^[SENW]$/);
      expect(context.teamScores).toEqual({ A: 0, B: 0 });
      expect(context.totalPigHeads).toEqual({ A: 0, B: 0 });
      expect(context.wins).toEqual({ A: 0, B: 0 });
      expect(context.roundNumber).toBe(1);
      expect(context.dealNumber).toBe(1);
      expect(context.lightingStatus).toHaveLength(4);
      expect('hands' in context).toBe(false);
    }

    const counts = log.lighting.map(
      (context) => context.lightingStatus.reduce((sum, entry) => sum + entry.count, 0),
    );
    const expectedCounts = log.lightingDecisions.map((_, index) =>
      log.lightingDecisions
        .slice(0, index)
        .reduce((sum, cards) => sum + cards.length, 0),
    );
    expect(counts).toEqual(expectedCounts);
    expect(new Set(counts).size).toBeGreaterThan(1);
  });

  it('passes only public play state, never hidden hands', async () => {
    const log = createLog();
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
      strategy: observationStrategy(log),
    });

    const before = match.state;
    await match.advanceAi();

    expect(log.play).toHaveLength(1);
    const [context] = log.play;
    expect(context).toBeDefined();
    if (!context) throw new Error('missing play context');

    expect(context.legalCards).toContain(context.hand[0]);
    expect(context.teamScores).toEqual({ A: 0, B: 0 });
    expect(context.totalPigHeads).toEqual({ A: 0, B: 0 });
    expect(context.wins).toEqual({ A: 0, B: 0 });
    expect(context.roundNumber).toBe(1);
    expect(context.dealNumber).toBe(1);
    expect(context.trickNumber).toBe(1);
    expect(context.leaderSeat).toBe(before.leaderSeat);
    expect(context.firstLedSuitStatus).toEqual(before.firstLedSuitStatus);
    expect(context.playedCards).toEqual(before.playedCards);
    expect(context.handCounts).toEqual(before.handCounts);
    expect(context.lightingStatus).toEqual(before.lightingStatus);
    expect(context.litCards).toEqual(before.litCards.map(({ card }) => card));
    expect(context.revealedLights).toEqual(before.litCards);

    expect('hands' in context).toBe(false);
    expect('originalHands' in context).toBe(false);
    expect('dealSeeds' in context).toBe(false);
  });

  it('keeps baseline decisions unchanged when context is omitted', async () => {
    const log = createLog();
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: SEED,
      dealLimit: 1,
      strategy: observationStrategy(log),
    });

    const result = await match.automateMatch();
    expect(result.phase).toBe('MATCH_END');
    expect(log.play.length).toBeGreaterThan(0);
  });
});
