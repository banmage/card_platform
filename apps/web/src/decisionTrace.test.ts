import { describe, expect, it } from 'vitest';
import { encodeCard, type CardCode } from '@card-platform/pig-domain';
import type {
  V2CandidateEvaluation,
  V2PlayDecisionTrace,
} from '@card-platform/pig-strategy';
import {
  buildDecisionTraceView,
  isV2PlayDecisionTrace,
} from './decisionTrace';

const SPADE_8 = encodeCard('♠', 8);
const SPADE_10 = encodeCard('♠', 10);
const HEART_5 = encodeCard('♥', 5);

function candidate(
  card: CardCode,
  overrides: Partial<V2CandidateEvaluation> = {},
): V2CandidateEvaluation {
  return {
    card,
    legal: true,
    planProposals: [],
    expectedTeamValue: 0.25,
    riskAdjustedValue: 0.2,
    worldValues: [0.5, 0.25, 0],
    risk: {
      tailLoss: 0.1,
      worstWorldValue: 0,
      eventProbabilities: { 'B': 0.4, 'A': 0.2 },
    },
    ...overrides,
  };
}

function sampleTrace(): V2PlayDecisionTrace {
  const chosen = candidate(SPADE_8, { planProposals: ['OWN_PIG_EXIT'] });
  return {
    packageId: 'v2-team-search',
    packageVersion: '2.0.0-p3',
    packageHash: `sha256:${'a'.repeat(64)}`,
    ruleEngineVersion: 'pig-domain@0.1.0',
    legalCards: [SPADE_8, SPADE_10],
    chosenCard: SPADE_8,
    reason: 'V2团队效用：选择♠8',
    plans: [
      {
        planId: 'OWN_PIG_EXIT',
        status: 'ACTIVE',
        stepId: 'sell-pig',
        confidence: 0.75,
        proposalCards: [SPADE_8],
        reason: '领出可安全脱猪',
      },
      {
        planId: 'ENEMY_PIG_CAPTURE',
        status: 'CANCELLED',
        proposalCards: [],
        reason: '目标牌已离手',
      },
    ],
    partnerIntent: [
      {
        hypothesisId: 'OWN_SHEEP_CASH',
        confidence: 0.6,
        publicBasis: '同伴曾领出羊门',
        evidence: ['S-11B'],
        contradictions: [],
      },
    ],
    candidates: [chosen, candidate(SPADE_10, { expectedTeamValue: 0.1 })],
    chosenEvaluation: chosen,
    conventionLabels: [
      {
        conventionId: 'S-25',
        version: 'V1.5.1',
        status: 'CANDIDATE',
        confidence: 0.7,
        evidence: ['出2'],
      },
    ],
    conflicts: [{ code: 'PLAN_DEVIATION', detail: '选择不在激活提案中' }],
    strategyAssumptions: [
      {
        assumptionId: 'PARTNER_INTENT_PUBLIC',
        detail: '仅由公开信息推断',
        heuristic: true,
        calibrated: false,
      },
    ],
    search: {
      mode: 'BOUNDED_SEARCH',
      worlds: 8,
      depthTricks: 2,
      simulations: 120,
      degradedMode: 'BOUNDED_FALLBACK:ROLLOUT',
      lowSample: false,
      heuristic: true,
      calibrated: false,
    },
    actingSeat: 'S',
  };
}

describe('V2 decision trace view', () => {
  it('accepts a well-formed trace and exposes only public, labelled view data', () => {
    const trace = sampleTrace();
    expect(isV2PlayDecisionTrace(trace)).toBe(true);

    const view = buildDecisionTraceView(trace);
    expect(view.packageId).toBe('v2-team-search');
    expect(view.packageVersion).toBe('2.0.0-p3');
    expect(view.actingSeatLabel).toBe('南（我）');
    expect(view.chosenLabel).toBe('♠8');
    expect(view.uniqueLegal).toBe(false);
    expect(view.legalCards).toEqual([
      { card: SPADE_8, label: '♠8', chosen: true },
      { card: SPADE_10, label: '♠10', chosen: false },
    ]);
    expect(view.candidates).toHaveLength(2);
    expect(view.candidates[0]?.chosen).toBe(true);
    expect(view.candidates[1]?.chosen).toBe(false);
    expect(view.chosenEvaluation.card).toBe(SPADE_8);
    expect(view.plans.map((plan) => plan.statusLabel)).toEqual(['执行', '取消']);
    expect(view.plans[1]?.proposalLabels).toEqual([]);
    expect(view.plans[0]?.active).toBe(true);
    expect(view.partnerIntent[0]?.percentText).toBe('60.0%');
    expect(view.conventionLabels[0]?.statusLabel).toBe('候选');
    expect(view.conventionLabels[0]?.explanatoryOnly).toBe(true);
    expect(view.conventionLabels[0]?.scopeNote).toContain('不硬锁动作');
    expect(view.conflicts).toEqual([
      { code: 'PLAN_DEVIATION', detail: '选择不在激活提案中' },
    ]);
    expect(view.search.modeLabel).toBe('中局有界搜索');
    expect(view.search.degradedText).toBe('BOUNDED_FALLBACK:ROLLOUT');
    expect(view.search.sampleLabel).toBe('样本正常');
    expect(view.calibrationLabel).toBe('启发式，未校准');
    // Event probabilities are sorted by key for deterministic display.
    expect(view.candidates[0]?.eventProbabilities.map(({ key }) => key)).toEqual([
      'A',
      'B',
    ]);
    expect(view.publicOnlyNote).toContain('不包含其他座位隐藏手牌');
  });

  it('marks a single-card legal set as unique', () => {
    const trace = {
      ...sampleTrace(),
      legalCards: [HEART_5],
      chosenCard: HEART_5,
      candidates: [candidate(HEART_5)],
      chosenEvaluation: candidate(HEART_5),
    } satisfies V2PlayDecisionTrace;

    const view = buildDecisionTraceView(trace);
    expect(view.uniqueLegal).toBe(true);
    expect(view.legalCards).toEqual([{ card: HEART_5, label: '♥5', chosen: true }]);
  });

  it('rejects baseline results and malformed traces instead of crashing the dialog', () => {
    expect(isV2PlayDecisionTrace(null)).toBe(false);
    expect(isV2PlayDecisionTrace({})).toBe(false);
    expect(
      isV2PlayDecisionTrace({ card: SPADE_8, reason: 'V1.5-lite 出牌' }),
    ).toBe(false);

    const malformedCandidate = {
      ...sampleTrace(),
      candidates: [null],
    };
    expect(isV2PlayDecisionTrace(malformedCandidate)).toBe(false);

    const malformedSearch = {
      ...sampleTrace(),
      search: { mode: 'BOUNDED_SEARCH' },
    };
    expect(isV2PlayDecisionTrace(malformedSearch)).toBe(false);

    const malformedPlan = {
      ...sampleTrace(),
      plans: [{ planId: 'OWN_PIG_EXIT' }],
    };
    expect(isV2PlayDecisionTrace(malformedPlan)).toBe(false);
  });
});
