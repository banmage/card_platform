import { describe, expect, it } from 'vitest';
import { teamForSeat, type CardCode, type PlayDecisionContext } from '@card-platform/pig-domain';
import {
  applySimPlay,
  choosePlayV2WithTrace,
  createV2Package,
  defaultV2ParameterValues,
  estimateV2StateValue,
  getSimLegalCards,
  policyActionDistribution,
  policyObservationFromState,
  searchBoundedWorld,
  type DealSimState,
} from '../src/v2';
import {
  cloneContext,
  contextForState,
  simulateFirstLegalUntilHands,
} from './v2TestFixtures';

function midgameFixture() {
  const state = simulateFirstLegalUntilHands(4);
  return { state, context: contextForState(state) };
}

function manualBoundedValue(
  state: DealSimState,
  rootTeam: ReturnType<typeof teamForSeat>,
  parameters: ReturnType<typeof defaultV2ParameterValues>,
  depthRemaining: number,
  rolloutMaxPlies: number,
): number {
  if (state.phase !== 'PLAYING') {
    return estimateV2StateValue(state, rootTeam, parameters).teamUtility;
  }
  const modelId = teamForSeat(state.turnSeat) === rootTeam
    ? 'SAME_PACKAGE'
    : 'MIXED_BASELINE';
  if (depthRemaining <= 0) {
    let current = state;
    let plies = 0;
    while (current.phase === 'PLAYING' && plies < rolloutMaxPlies) {
      const distribution = policyActionDistribution(
        policyObservationFromState(current),
        teamForSeat(current.turnSeat) === rootTeam ? 'SAME_PACKAGE' : 'MIXED_BASELINE',
        parameters,
      );
      current = applySimPlay(current, current.turnSeat, distribution[0]!.card);
      plies += 1;
    }
    return estimateV2StateValue(current, rootTeam, parameters).teamUtility;
  }
  const distribution = policyActionDistribution(
    policyObservationFromState(state),
    modelId,
    parameters,
  );
  return distribution.reduce(
    (sum, action) =>
      sum +
      action.probability *
        manualBoundedValue(
          applySimPlay(state, state.turnSeat, action.card),
          rootTeam,
          parameters,
          depthRemaining - 1,
          rolloutMaxPlies,
        ),
    0,
  );
}

describe('V2 bounded midgame search and rollout (P2)', () => {
  it('chooses deterministically and legally in the midgame with bounded trace', () => {
    const { context } = midgameFixture();
    const snapshot = cloneContext(context);
    const first = choosePlayV2WithTrace(context, { worlds: 2 });
    const second = choosePlayV2WithTrace(cloneContext(context), { worlds: 2 });
    expect(cloneContext(context)).toEqual(snapshot);
    expect(second).toEqual(first);
    expect(first.trace.search.mode).toBe('BOUNDED_SEARCH');
    expect(first.trace.search.worlds).toBe(2);
    expect(first.trace.search.lowSample).toBe(true);
    expect(first.trace.search.heuristic).toBe(true);
    expect(first.trace.search.calibrated).toBe(false);
    expect(first.trace.search.degradedMode).toBeUndefined();
    expect(first.trace.search.simulations).toBeGreaterThan(0);
    expect(context.legalCards).toContain(first.decision.card);
    expect(first.trace.candidates.length).toBe(context.legalCards.length);
    for (const candidate of first.trace.candidates) {
      expect(candidate.legal).toBe(true);
      expect(candidate.worldValues.length).toBe(2);
      expect(candidate.riskAdjustedValue).toBeLessThanOrEqual(candidate.expectedTeamValue);
      expect(candidate.expectedTeamValue).toBeGreaterThanOrEqual(0);
      expect(candidate.expectedTeamValue).toBeLessThanOrEqual(1);
    }
    expect(first.decision.reason).toContain('V2团队效用有界搜索');
    expect(first.decision.reason).toContain('heuristic=true');
    expect(first.decision.reason).not.toContain('TASK_SCORE');
    expect(first.decision.reason).not.toContain('PLAY_SCORE');
    expect(first.trace.strategyAssumptions.some((entry) =>
      entry.assumptionId === 'STATE_VALUE_HEURISTIC',
    )).toBe(true);
  });

  it('matches a manual policy-weighted bounded expectation reference', () => {
    const { state } = midgameFixture();
    const parameters = {
      ...defaultV2ParameterValues(),
      'policy.branching': 2,
      'policy.altActionWeight': 0.5,
      'search.bounded.depthPlies': 2,
      'search.rollout.maxPlies': 4,
    };
    const candidates = getSimLegalCards(state);
    const rootTeam = teamForSeat(state.turnSeat);
    const snapshot = JSON.stringify(state);
    const result = searchBoundedWorld(state, candidates, {
      rootTeam,
      parameters,
      mode: 'BOUNDED_SEARCH',
      depthPlies: 2,
      maxStates: 5_000,
      rolloutMaxPlies: 4,
      partnerModel: 'SAME_PACKAGE',
      opponentModel: 'MIXED_BASELINE',
    });
    expect(JSON.stringify(state)).toBe(snapshot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rollouts).toBeGreaterThan(0);
    for (const card of candidates) {
      const next = applySimPlay(state, state.turnSeat, card);
      const expected = manualBoundedValue(next, rootTeam, parameters, 1, 4);
      expect(result.valuesByCard.get(card)).toBeCloseTo(expected, 12);
    }
  });

  it('uses StateValue when rollout reaches the ply cap', () => {
    const { state } = midgameFixture();
    const parameters = defaultV2ParameterValues();
    const candidates = getSimLegalCards(state);
    const result = searchBoundedWorld(state, candidates, {
      rootTeam: teamForSeat(state.turnSeat),
      parameters,
      mode: 'ROLLOUT',
      depthPlies: 1,
      maxStates: 5_000,
      rolloutMaxPlies: 1,
      partnerModel: 'SAME_PACKAGE',
      opponentModel: 'MIXED_BASELINE',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stateValueLeaves).toBe(candidates.length);
    expect(result.rollouts).toBe(candidates.length);
  });

  it('degrades deterministically from bounded search to rollout-only', () => {
    const { context } = midgameFixture();
    const degradedPackage = createV2Package({
      parameters: { 'search.bounded.maxStatesPerWorld': 1 },
    });
    const first = choosePlayV2WithTrace(context, {
      package: degradedPackage,
      worlds: 1,
    });
    const second = choosePlayV2WithTrace(cloneContext(context), {
      package: degradedPackage,
      worlds: 1,
    });
    expect(second).toEqual(first);
    expect(first.trace.search.mode).toBe('ROLLOUT');
    expect(first.trace.search.degradedMode).toBe('BOUNDED_FALLBACK:ROLLOUT');
    expect(first.trace.search.heuristic).toBe(true);
    expect(first.trace.search.calibrated).toBe(false);
    expect(context.legalCards).toContain(first.decision.card);
    expect(first.decision.reason).toContain('策略rollout');
  });

  it('falls back to the injected baseline when both deterministic budgets fail', () => {
    const { context } = midgameFixture();
    const tinyPackage = createV2Package({
      parameters: {
        'search.bounded.maxStatesPerWorld': 1,
        'search.rollout.maxStatesPerWorld': 1,
      },
    });
    let calls = 0;
    const fallback = (ctx: PlayDecisionContext) => {
      calls += 1;
      return { card: ctx.legalCards[0] as CardCode, reason: 'frozen-v15-baseline' };
    };
    const result = choosePlayV2WithTrace(context, {
      package: tinyPackage,
      worlds: 1,
      fallback,
    });
    expect(calls).toBe(1);
    expect(result.decision.reason).toBe('frozen-v15-baseline');
    expect(result.trace.search.mode).toBe('FALLBACK');
    expect(result.trace.search.degradedMode).toBe('ROLLOUT_FALLBACK:BUDGET_EXCEEDED');
    expect(context.legalCards).toContain(result.decision.card);
  });

  it('does not read or expose extra hidden inputs in the midgame path', () => {
    const { context } = midgameFixture();
    const clean = choosePlayV2WithTrace(context, { worlds: 1 });
    const polluted = {
      ...context,
      hiddenHands: { S: [0], E: [1], N: [2], W: [3] },
      teammateHand: [4, 5, 6],
      dealSeed: 'secret-seed',
    } as PlayDecisionContext;
    const result = choosePlayV2WithTrace(polluted, { worlds: 1 });
    expect(result).toEqual(clean);
    const serialized = JSON.stringify(result.trace);
    expect(serialized).not.toContain('hiddenHands');
    expect(serialized).not.toContain('teammateHand');
    expect(serialized).not.toContain('dealSeed');
    expect(serialized).not.toContain('"hands"');
  });
});
