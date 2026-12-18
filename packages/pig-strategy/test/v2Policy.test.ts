import { describe, expect, it } from 'vitest';
import {
  EMPTY_FIRST_LED_STATUS,
  encodeCard,
  type CardCode,
  type Seat,
} from '@card-platform/pig-domain';
import {
  defaultV2ParameterValues,
  policyActionDistribution,
  policyObservationFromContext,
  policyObservationFromState,
  validateV2ParameterValues,
  type DealSimState,
} from '../src/v2';
import { initialContext, simulateFirstLegalUntilHands } from './v2TestFixtures';

function midgameState(): DealSimState {
  return simulateFirstLegalUntilHands(4);
}

function reverseHands(state: DealSimState): DealSimState {
  return {
    ...state,
    hands: {
      S: [...state.hands.S].reverse(),
      E: [...state.hands.E].reverse(),
      N: [...state.hands.N].reverse(),
      W: [...state.hands.W].reverse(),
    },
  };
}

describe('V2 public policy models (P2)', () => {
  it('projects only the acting hand and public facts into the observation', () => {
    const state = midgameState();
    const observation = policyObservationFromState(state);
    expect(observation.seat).toBe(state.turnSeat);
    expect(observation.hand).toEqual(
      [...state.hands[state.turnSeat]].sort((left, right) => left - right),
    );
    expect(observation.handCounts).toEqual({
      S: state.hands.S.length,
      E: state.hands.E.length,
      N: state.hands.N.length,
      W: state.hands.W.length,
    });
    expect(Object.keys(observation)).not.toContain('hands');
    const serialized = JSON.stringify(observation);
    for (const seat of ['S', 'E', 'N', 'W'] as const) {
      if (seat === observation.seat) continue;
      const hidden = state.hands[seat].find(
        (card) => !observation.playedCards.some((play) => play.card === card) &&
          !observation.capturedCards[seat].includes(card),
      );
      if (hidden !== undefined) {
        expect(serialized).not.toContain(`"hands":{"${seat}"`);
      }
    }
  });

  it('returns deterministic normalized top-k legal distributions', () => {
    const observation = policyObservationFromState(midgameState());
    const single = policyActionDistribution(
      observation,
      'SAME_PACKAGE',
      defaultV2ParameterValues(),
    );
    expect(single.length).toBe(1);
    expect(single[0]!.probability).toBe(1);
    expect(single[0]!.modelId).toBe('SAME_PACKAGE');
    expect(observation.legalCards).toContain(single[0]!.card);

    const parameters = validateV2ParameterValues({
      'policy.branching': 2,
      'policy.altActionWeight': 0.25,
    });
    const pair = policyActionDistribution(observation, 'MIXED_BASELINE', parameters);
    expect(pair.length).toBe(Math.min(2, observation.legalCards.length));
    expect(pair.reduce((sum, action) => sum + action.probability, 0)).toBeCloseTo(1, 12);
    expect(pair[0]!.probability).toBeCloseTo(0.8, 12);
    if (pair.length === 2) {
      expect(pair[1]!.probability).toBeCloseTo(0.2, 12);
      expect(pair[1]!.card).not.toBe(pair[0]!.card);
    }
    expect(pair.every((action) => action.modelId === 'MIXED_BASELINE')).toBe(true);
    expect(policyActionDistribution(observation, 'MIXED_BASELINE', parameters)).toEqual(pair);

    const noAlt = policyActionDistribution(
      observation,
      'SAME_PACKAGE',
      validateV2ParameterValues({
        'policy.branching': 3,
        'policy.altActionWeight': 0,
      }),
    );
    expect(noAlt.length).toBe(1);
    expect(noAlt[0]!.probability).toBe(1);
  });

  it('is invariant to hidden hand assignment and own hand ordering', () => {
    const state = midgameState();
    const parameters = validateV2ParameterValues({
      'policy.branching': 2,
      'policy.altActionWeight': 0.4,
    });
    const observation = policyObservationFromState(state);
    const original = policyActionDistribution(observation, 'SAME_PACKAGE', parameters);
    const reversed = policyActionDistribution(
      policyObservationFromState(reverseHands(state)),
      'SAME_PACKAGE',
      parameters,
    );
    expect(reversed).toEqual(original);
    const shuffledLegal = {
      ...observation,
      legalCards: [...observation.legalCards].reverse(),
      hand: [...observation.hand].reverse(),
    };
    expect(
      policyActionDistribution(shuffledLegal, 'SAME_PACKAGE', parameters),
    ).toEqual(original);
  });

  it('uses plan preference only as a same-score ordering tie-break', () => {
    const low = encodeCard('♠', 3);
    const high = encodeCard('♠', 4);
    const observation = {
      seat: 'S' as const,
      hand: [low, high],
      legalCards: [low, high],
      currentTrick: [],
      playedCards: [],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [],
      revealedLights: [],
      firstLedSuitStatus: { ...EMPTY_FIRST_LED_STATUS },
    };
    const parameters = validateV2ParameterValues({ 'policy.branching': 2 });
    const normal = policyActionDistribution(observation, 'SAME_PACKAGE', parameters);
    const preferred = policyActionDistribution(
      observation,
      'SAME_PACKAGE',
      parameters,
      [high],
    );
    expect(normal.length).toBe(2);
    expect(normal[0]!.heuristicScore).toBe(normal[1]!.heuristicScore);
    expect(normal[0]!.card).toBe(low);
    expect(preferred[0]!.card).toBe(high);
    expect(preferred.reduce((sum, action) => sum + action.probability, 0)).toBeCloseTo(1, 12);
  });

  it('projects a decision context without inventing optional public facts', () => {
    const hands = { S: [encodeCard('♠', 3)], E: [], N: [], W: [] };
    const context = initialContext(hands, 'S');
    const observation = policyObservationFromContext(context);
    expect(observation.seat).toBe('S');
    expect(observation.hand).toEqual([encodeCard('♠', 3)]);
    expect(observation.firstLedSuitStatus).toEqual(EMPTY_FIRST_LED_STATUS);
    const minimal = {
      ...context,
      teamScores: undefined,
      totalPigHeads: undefined,
      wins: undefined,
      roundNumber: undefined,
      dealNumber: undefined,
      trickNumber: undefined,
      handCounts: undefined,
      playedCards: undefined,
      firstLedSuitStatus: undefined,
      revealedLights: undefined,
    };
    const minimalObservation = policyObservationFromContext(minimal);
    expect('teamScores' in minimalObservation).toBe(false);
    expect('handCounts' in minimalObservation).toBe(false);
    expect('roundNumber' in minimalObservation).toBe(false);
    expect(minimalObservation.playedCards).toEqual([]);
    expect(minimalObservation.revealedLights).toEqual([]);
  });

  it('rejects illegal observations', () => {
    const observation = policyObservationFromState(midgameState());
    const bad = {
      ...observation,
      hand: observation.hand.slice(1),
    };
    expect(() =>
      policyActionDistribution(bad, 'SAME_PACKAGE', defaultV2ParameterValues()),
    ).toThrow();
  });
});
