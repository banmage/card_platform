import { describe, expect, it } from 'vitest';
import type { CardCode, Seat } from '@card-platform/pig-domain';
import {
  defaultV2ParameterValues,
  policyActionDistribution,
  policyObservationFromState,
  validateV2ParameterValues,
  type DealSimState,
} from '../src/v2';
import { simulateFirstLegalUntilHands } from './v2TestFixtures';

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
