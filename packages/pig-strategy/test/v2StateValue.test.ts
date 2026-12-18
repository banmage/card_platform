import { describe, expect, it } from 'vitest';
import type { CardCode, Seat } from '@card-platform/pig-domain';
import {
  V2_DRAW_UTILITY,
  V2_STATE_VALUE_PORT_ID,
  createV2StateValuePort,
  defaultV2ParameterValues,
  estimateV2StateValue,
  officialMatchUtility,
  validateV2ParameterValues,
  type DealSimState,
} from '../src/v2';
import { applySimPlay } from '../src/v2/simulation';
import { createDealSimState, getSimLegalCards } from '../src/v2/simulation';
import {
  initialContext,
  roundRobinHands,
  simulateFirstLegalUntilHands,
} from './v2TestFixtures';

function playToEnd(state: DealSimState): DealSimState {
  let current = state;
  let guard = 0;
  while (current.phase === 'PLAYING') {
    guard += 1;
    if (guard > 100) throw new Error('state value replay guard exceeded');
    const legal = getSimLegalCards(current);
    current = applySimPlay(current, current.turnSeat, legal[0] as CardCode);
  }
  return current;
}

function endState(overrides: Parameters<typeof initialContext>[2] = {}) {
  const hands = roundRobinHands();
  const context = initialContext(hands, 'E', overrides);
  return playToEnd(createDealSimState(context, hands));
}

describe('V2 StateValue port (P2)', () => {
  it('uses official match utility at MATCH_END and marks it non-heuristic', () => {
    const state = endState({
      roundNumber: 5,
      dealNumber: 20,
      teamScores: { A: 950, B: -950 },
      wins: { A: 4, B: 0 },
    });
    expect(state.phase).toBe('MATCH_END');
    expect(state.outcome?.matchResult).not.toBeNull();
    const parameters = defaultV2ParameterValues();
    const estimate = estimateV2StateValue(state, 'A', parameters);
    expect(estimate.portId).toBe(V2_STATE_VALUE_PORT_ID);
    expect(estimate.source).toBe('OFFICIAL_MATCH');
    expect(estimate.official).toBe(true);
    expect(estimate.heuristic).toBe(false);
    expect(estimate.calibrated).toBe(false);
    expect(estimate.teamUtility).toBe(
      officialMatchUtility(state.outcome!.matchResult!, 'A'),
    );
    expect(estimate.teamUtility).toBe(1);
    expect(estimateV2StateValue(state, 'B', parameters).teamUtility).toBe(0);
  });

  it('uses the official round result for a settled round without match end', () => {
    const state = endState({ dealNumber: 20, roundNumber: 1 });
    expect(state.phase).toBe('DEAL_END');
    expect(state.outcome?.roundSettlement).not.toBeNull();
    expect(state.outcome?.matchResult).toBeNull();
    const estimate = estimateV2StateValue(state, 'A', defaultV2ParameterValues());
    expect(estimate.source).toBe('ROUND_RESULT');
    expect(estimate.official).toBe(false);
    expect(estimate.heuristic).toBe(true);
    const result = state.outcome!.roundSettlement!.result;
    const expected = result === 'DRAW'
      ? V2_DRAW_UTILITY
      : result === 'A_WIN' ? 1 : 0;
    expect(estimate.teamUtility).toBe(expected);
  });

  it('computes the registered provisional state utility and clamps to [0, 1]', () => {
    const base = simulateFirstLegalUntilHands(2);
    const parameters = validateV2ParameterValues({
      'stateValue.scoreScale': 2_000,
      'stateValue.winLeadWeight': 0.5,
    });
    const state: DealSimState = {
      ...base,
      teamScores: { A: 400, B: -400 },
      wins: { A: 3, B: 1 },
    };
    const estimate = estimateV2StateValue(state, 'A', parameters);
    expect(estimate.source).toBe('PROVISIONAL_STATE');
    expect(estimate.official).toBe(false);
    expect(estimate.heuristic).toBe(true);
    expect(estimate.components.scoreTerm).toBeCloseTo(0.2, 12);
    expect(estimate.components.winTerm).toBeCloseTo(0.2, 12);
    expect(estimate.teamUtility).toBeCloseTo(0.5 + 0.2 + 0.2, 12);

    const high = estimateV2StateValue(
      { ...state, teamScores: { A: 100_000, B: -100_000 } },
      'A',
      parameters,
    );
    expect(high.teamUtility).toBe(1);
    const low = estimateV2StateValue(
      { ...state, teamScores: { A: -100_000, B: 100_000 } },
      'A',
      parameters,
    );
    expect(low.teamUtility).toBe(0);
  });

  it('is deterministic, independent of hidden hand assignment, and exposed as a port', () => {
    const state = simulateFirstLegalUntilHands(3);
    const parameters = defaultV2ParameterValues();
    const swappedHands = {
      S: [...state.hands.S].reverse(),
      E: [...state.hands.E].reverse(),
      N: [...state.hands.N].reverse(),
      W: [...state.hands.W].reverse(),
    } as Record<Seat, readonly CardCode[]>;
    const first = estimateV2StateValue(state, 'A', parameters);
    const second = estimateV2StateValue(
      { ...state, hands: swappedHands },
      'A',
      parameters,
    );
    expect(second).toEqual(first);
    const port = createV2StateValuePort(parameters);
    expect(port.id).toBe(V2_STATE_VALUE_PORT_ID);
    expect(port.heuristic).toBe(true);
    expect(port.calibrated).toBe(false);
    expect(port.estimate(state, 'A')).toEqual(first);
  });
});
