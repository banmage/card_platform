import { describe, expect, it } from 'vitest';
import {
  cardLabel,
  getLegalCards,
  type CardCode,
  type PlayDecisionContext,
  type Team,
} from '@card-platform/pig-domain';
import {
  choosePlayV2WithTrace,
  createV2CoreSession,
  createV2Package,
  defaultV2ParameterValues,
  finalOutcomeFromState,
  getSimLegalCards,
  searchExactWorld,
  type DealSimState,
  type V2FinalOutcome,
} from '../src/v2';
import { applySimPlay } from '../src/v2/simulation';
import { createDealSimState } from '../src/v2/simulation';
import {
  cloneContext,
  contextForState,
  firstLegalSession,
  simulateFirstLegalUntilHands,
} from './v2TestFixtures';

function bruteForceValue(
  state: DealSimState,
  rootTeam: Team,
  parameters = defaultV2ParameterValues(),
): number {
  if (state.phase !== 'PLAYING') {
    return finalOutcomeFromState(state, rootTeam, parameters).teamUtility;
  }
  const legal = getSimLegalCards(state);
  const maximizing = (state.turnSeat === 'S' || state.turnSeat === 'N') === (rootTeam === 'A');
  const values = legal.map((card) =>
    bruteForceValue(applySimPlay(state, state.turnSeat, card), rootTeam, parameters),
  );
  return maximizing ? Math.max(...values) : Math.min(...values);
}

function twoCardFixture() {
  const state = simulateFirstLegalUntilHands(2);
  const context = contextForState(state);
  return { state, context };
}

describe('V2 exact endgame team-utility search (P1)', () => {
  it('matches exhaustive minimax for every root candidate in a sampled world', () => {
    const { state } = twoCardFixture();
    expect(state.phase).toBe('PLAYING');
    expect(state.currentTrick.length).toBe(0);
    const candidates = getSimLegalCards(state);
    const parameters = defaultV2ParameterValues();
    const rootTeam: Team = state.turnSeat === 'S' || state.turnSeat === 'N' ? 'A' : 'B';
    const snapshot = JSON.stringify(state);
    const result = searchExactWorld(state, candidates, {
      rootTeam,
      parameters,
      maxStates: 50_000,
    });
    expect(JSON.stringify(state)).toBe(snapshot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const card of candidates) {
      const expected = bruteForceValue(
        applySimPlay(state, state.turnSeat, card),
        rootTeam,
        parameters,
      );
      expect(result.valuesByCard.get(card)).toBeCloseTo(expected, 12);
      const outcome = result.outcomesByCard.get(card) as V2FinalOutcome;
      expect(outcome.teamUtility).toBeCloseTo(expected, 12);
    }
    expect(result.states).toBeGreaterThan(0);
    expect(result.simulations).toBeGreaterThanOrEqual(candidates.length);
  });

  it('uses official match-end utility when the last deal ends the match', () => {
    const { state } = twoCardFixture();
    const context = contextForState(state, {
      roundNumber: 5,
      dealNumber: 1,
      teamScores: { A: 900, B: -900 },
      wins: { A: 5, B: 0 },
    });
    const matchState = createDealSimState(context, state.hands);
    const candidates = getSimLegalCards(matchState);
    const parameters = defaultV2ParameterValues();
    const result = searchExactWorld(matchState, candidates, {
      rootTeam: 'A',
      parameters,
      maxStates: 50_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const card of candidates) {
      const expected = bruteForceValue(
        applySimPlay(matchState, matchState.turnSeat, card),
        'A',
        parameters,
      );
      expect(result.valuesByCard.get(card)).toBeCloseTo(expected, 12);
      const outcome = result.outcomesByCard.get(card) as V2FinalOutcome;
      expect(outcome.phase).toBe('MATCH_END');
      expect(outcome.official).toBe(true);
      expect(outcome.heuristic).toBe(false);
      expect(outcome.matchResult).not.toBeNull();
      expect(outcome.teamUtility).toBe(expected);
    }
  });

  it('chooses a legal card deterministically with unified cross-world candidate values', () => {
    const { context } = twoCardFixture();
    const snapshot = cloneContext(context);
    const first = choosePlayV2WithTrace(context);
    const second = choosePlayV2WithTrace(cloneContext(context));
    expect(cloneContext(context)).toEqual(snapshot);
    expect(second).toEqual(first);
    expect(first.trace.search.mode).toBe('EXACT_ENDGAME');
    expect(first.trace.search.worlds).toBe(8);
    expect(first.trace.search.heuristic).toBe(true);
    expect(first.trace.search.calibrated).toBe(false);
    expect(first.trace.search.degradedMode).toBeUndefined();
    expect(first.trace.legalCards).toEqual(context.legalCards);
    expect(context.legalCards).toContain(first.decision.card);
    expect(first.trace.candidates.length).toBe(context.legalCards.length);
    for (const candidate of first.trace.candidates) {
      expect(candidate.legal).toBe(true);
      expect(candidate.worldValues.length).toBe(8);
      expect(candidate.expectedTeamValue).toBeGreaterThanOrEqual(0);
      expect(candidate.expectedTeamValue).toBeLessThanOrEqual(1);
      expect(candidate.riskAdjustedValue).toBeLessThanOrEqual(candidate.expectedTeamValue);
    }
    expect(first.trace.chosenEvaluation.card).toBe(first.decision.card);
    expect(first.decision.reason).toContain('V2团队效用精确残局');
    expect(first.decision.reason).not.toContain('TASK_SCORE');
    expect(first.decision.reason).not.toContain('PLAY_SCORE');
  });

  it('does not read or expose extra hidden inputs', () => {
    const { context } = twoCardFixture();
    const clean = choosePlayV2WithTrace(context);
    const polluted = {
      ...context,
      hiddenHands: { S: [0], E: [1], N: [2], W: [3] },
      teammateHand: [4, 5, 6],
      dealSeed: 'secret-seed',
    } as PlayDecisionContext;
    const result = choosePlayV2WithTrace(polluted);
    expect(result).toEqual(clean);
    const serialized = JSON.stringify(result.trace);
    expect(serialized).not.toContain('hiddenHands');
    expect(serialized).not.toContain('teammateHand');
    expect(serialized).not.toContain('dealSeed');
    expect(serialized).not.toContain('"hands"');
  });

  it('executes a unique legal card without search or signal semantics', () => {
    const { context } = twoCardFixture();
    const card = context.hand[0] as CardCode;
    const forced = { ...context, legalCards: [card] };
    const result = choosePlayV2WithTrace(forced);
    expect(result.decision.card).toBe(card);
    expect(result.decision.reason).toContain('唯一合法牌');
    expect(result.trace.search.mode).toBe('FALLBACK');
    expect(result.trace.search.degradedMode).toBe('UNIQUE_LEGAL');
    expect(result.trace.search.worlds).toBe(0);
    expect(result.trace.search.simulations).toBe(0);
    expect(result.trace.plans).toEqual([]);
    expect(result.trace.partnerIntent).toEqual([]);
  });

  it('delegates non-endgame states to the injected baseline fallback', () => {
    const { context } = twoCardFixture();
    const extra = context.hand.concat(
      [10, 11, 12].filter((card) => !context.hand.includes(card)),
    );
    const nonEndgame = {
      ...context,
      hand: extra,
      legalCards: getLegalCards(
        extra,
        context.currentTrick,
        context.litCards,
        context.firstLedSuitStatus!,
      ),
    };
    let fallbackCalls = 0;
    const result = choosePlayV2WithTrace(nonEndgame, {
      fallback: (ctx) => {
        fallbackCalls += 1;
        return { card: ctx.legalCards[0] as CardCode, reason: 'v15-baseline' };
      },
    });
    expect(fallbackCalls).toBe(1);
    expect(nonEndgame.legalCards).toContain(result.decision.card);
    expect(result.decision.reason).toBe('v15-baseline');
    expect(result.trace.search.mode).toBe('FALLBACK');
    expect(result.trace.search.degradedMode).toBe('OUT_OF_EXACT_SCOPE');
  });

  it('degrades deterministically when the state budget is exceeded', () => {
    const { context } = twoCardFixture();
    const smallBudget = createV2Package({
      parameters: { 'endgame.maxSearchStates': 1 },
    });
    let fallbackCalls = 0;
    const first = choosePlayV2WithTrace(context, {
      package: smallBudget,
      fallback: (ctx) => {
        fallbackCalls += 1;
        return { card: ctx.legalCards[0] as CardCode, reason: 'baseline-after-budget' };
      },
    });
    const second = choosePlayV2WithTrace(context, {
      package: smallBudget,
      fallback: (ctx) => ({
        card: ctx.legalCards[0] as CardCode,
        reason: 'baseline-after-budget',
      }),
    });
    expect(fallbackCalls).toBe(1);
    expect(second).toEqual(first);
    expect(first.decision.reason).toBe('baseline-after-budget');
    expect(first.trace.search.mode).toBe('FALLBACK');
    expect(first.trace.search.degradedMode).toBe(
      'EXACT_FALLBACK:BUDGET_EXCEEDED',
    );
    expect(context.legalCards).toContain(first.decision.card);
  });

  it('marks lowSample from package configuration while preserving legal output', () => {
    const { context } = twoCardFixture();
    const lowWorldPackage = createV2Package({
      parameters: { 'search.standard.worlds': 2 },
    });
    const result = choosePlayV2WithTrace(context, { package: lowWorldPackage });
    expect(result.trace.search.mode).toBe('EXACT_ENDGAME');
    expect(result.trace.search.worlds).toBe(2);
    expect(result.trace.search.lowSample).toBe(true);
    expect(result.trace.candidates.every((entry) => entry.worldValues.length === 2)).toBe(true);
  });

  it('wraps the exact core in a V2 session with frozen V1.5.1 fallback', () => {
    const { context } = twoCardFixture();
    const fallback = firstLegalSession();
    const session = createV2CoreSession(null, 'test-hash', { fallback, worlds: 2 });
    expect(session.strategyId).toBe('v2-team-search');
    expect(session.strategyVersion).toBe('2.0.0-p1');
    expect(session.configurationHash).toBe('test-hash');
    expect(session.chooseLighting(context.hand)).toEqual(
      fallback.chooseLighting(context.hand),
    );
    const traced = session.choosePlayWithTrace(context);
    expect(traced.trace.search.mode).toBe('EXACT_ENDGAME');
    expect(context.legalCards).toContain(traced.decision.card);
    expect(session.choosePlay(context).card).toBe(traced.decision.card);
    expect(cardLabel(traced.decision.card).length).toBeGreaterThan(1);
  });
});
