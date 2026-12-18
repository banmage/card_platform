import { describe, expect, it } from 'vitest';
import { ALL_CARDS, SEATS, SHEEP } from '@card-platform/pig-domain';
import { defaultV2ParameterValues } from '../src/v2/parameters';
import {
  publicV2Seed,
  sampleV2DecisionWorlds,
  sampleV2Worlds,
} from '../src/v2/world';
import { contextForState } from './v2TestFixtures';
import { simulateFirstLegalUntilHands } from './v2TestFixtures';

function fixedEndgameContext() {
  const state = simulateFirstLegalUntilHands(2);
  return { state, context: contextForState(state) };
}

describe('V2 public-information world sampler (P1)', () => {
  it('is deterministic, preserves own hand and public hand counts, and partitions the unseen pool', () => {
    const { context } = fixedEndgameContext();
    const first = sampleV2Worlds(context, { sampleCount: 8, maxAttempts: 256 });
    const second = sampleV2Worlds(context, { sampleCount: 8, maxAttempts: 256 });
    expect(second).toEqual(first);
    expect(first.seed).toBe(publicV2Seed(context));
    expect(first.worlds.length).toBe(8);
    const publicCards = new Set(ALL_CARDS.filter((card) => {
      if (context.hand.includes(card)) return true;
      if (context.playedCards?.some((play) => play.card === card)) return true;
      if (context.currentTrick.some((play) => play.card === card)) return true;
      return SEATS.some((seat) => context.capturedCards[seat].includes(card));
    }));
    for (const world of first.worlds) {
      expect(world.consistent).toBe(true);
      expect(world.hands[context.seat]).toEqual(context.hand);
      const all = SEATS.flatMap((seat) => world.hands[seat]);
      const expectedRemaining = new Set([...context.hand, ...first.unseenCards]);
      expect(new Set(all).size).toBe(expectedRemaining.size);
      expect(all.length).toBe(expectedRemaining.size);
      expect(all.every((card) => expectedRemaining.has(card))).toBe(true);
      for (const seat of SEATS) {
        expect(world.hands[seat].length).toBe(stateSeatHandCount(context, seat));
        if (seat !== context.seat) {
          expect(world.hands[seat].some((card) => publicCards.has(card))).toBe(false);
        }
      }
    }
  });

  it('pins revealed lights to their public owner', () => {
    const { context } = fixedEndgameContext();
    const unseen = ALL_CARDS.find(
      (card) =>
        !context.hand.includes(card) &&
        !context.playedCards?.some((play) => play.card === card) &&
        !context.currentTrick.some((play) => play.card === card) &&
        !SEATS.some((seat) => context.capturedCards[seat].includes(card)),
    )!;
    const owner = SEATS.find((seat) => seat !== context.seat)!;
    const pinnedContext = {
      ...context,
      litCards: [unseen],
      revealedLights: [{ card: unseen, seat: owner, isAuto: false }],
    };
    const result = sampleV2Worlds(pinnedContext, { sampleCount: 4, maxAttempts: 256 });
    for (const world of result.worlds) {
      expect(world.hands[owner]).toContain(unseen);
    }
  });

  it('marks lowSample from the registry threshold without reading hidden input', () => {
    const { context } = fixedEndgameContext();
    const parameters = defaultV2ParameterValues();
    const low = sampleV2DecisionWorlds(context, parameters, 2);
    expect(low.lowSample).toBe(true);
    const enough = sampleV2DecisionWorlds(context, parameters, 6);
    expect(enough.lowSample).toBe(false);
    const withHidden = {
      ...context,
      hiddenHands: { S: [SHEEP], E: [SHEEP], N: [SHEEP], W: [SHEEP] },
      dealSeed: 'should-never-be-read',
    } as typeof context;
    expect(sampleV2Worlds(withHidden, { sampleCount: 4, maxAttempts: 256 })).toEqual(
      sampleV2Worlds(context, { sampleCount: 4, maxAttempts: 256 }),
    );
  });
});

function stateSeatHandCount(
  context: ReturnType<typeof fixedEndgameContext>['context'],
  seat: keyof typeof context.capturedCards,
): number {
  return context.handCounts?.[seat] ?? 0;
}
