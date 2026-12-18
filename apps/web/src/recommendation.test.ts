import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type MatchGameState,
  type PlayDecision,
} from '@card-platform/pig-domain';
import type { V2PlayDecisionTrace } from '@card-platform/pig-strategy';
import { buildRecommendationDetail, parseDecisionReason } from './recommendation';

const SPADE_8 = encodeCard('♠', 8);
const SPADE_10 = encodeCard('♠', 10);

function stateWith(overrides: Partial<MatchGameState> = {}): MatchGameState {
  return {
    phase: 'PLAYING',
    mode: 'HUMAN_SOUTH',
    roundNumber: 1,
    dealNumber: 5,
    hand: [SHEEP, SPADE_8, encodeCard('♥', 5)],
    litCards: [
      { card: PIG, seat: 'E', isAuto: false },
      { card: HEART_A, seat: 'W', isAuto: false },
      { card: TRANSFORMER, seat: 'N', isAuto: false },
    ],
    currentTrick: [{ seat: 'E', card: SPADE_10 }],
    teamScores: { A: 900, B: -850 },
    totalPigHeads: { A: 1, B: 2 },
    ...overrides,
  } as MatchGameState;
}

function v2Trace(card: CardCode = SPADE_8): V2PlayDecisionTrace {
  const evaluation = {
    card,
    legal: true as const,
    planProposals: [],
    expectedTeamValue: 0.2,
    riskAdjustedValue: 0.15,
    worldValues: [0.2],
    risk: {
      tailLoss: 0,
      worstWorldValue: 0.2,
      eventProbabilities: {},
    },
  };
  return {
    packageId: 'v2-team-search',
    packageVersion: '2.0.0-p3',
    packageHash: `sha256:${'b'.repeat(64)}`,
    ruleEngineVersion: 'pig-domain@0.1.0',
    legalCards: [card],
    chosenCard: card,
    reason: 'V2团队效用：选择♠8；计划OWN_PIG_EXIT',
    plans: [
      {
        planId: 'OWN_PIG_EXIT',
        status: 'ACTIVE',
        proposalCards: [card],
        reason: '清门卖猪',
      },
    ],
    partnerIntent: [],
    candidates: [evaluation],
    chosenEvaluation: evaluation,
    conventionLabels: [],
    conflicts: [],
    strategyAssumptions: [],
    search: {
      mode: 'EXACT_ENDGAME',
      worlds: 2,
      depthTricks: 1,
      simulations: 4,
      lowSample: true,
      heuristic: true,
      calibrated: false,
    },
    actingSeat: 'S',
  };
}

function v15Decision(card: CardCode = SPADE_8): PlayDecision {
  return {
    card,
    reason:
      'V1.5-lite 出牌：姿态=OWN_SURGE，领出，选择♠8；' +
      'P-01 分支A：非猪黑桃首引，示 S 无困难；参数版本：V1.5.2-lite',
  };
}

describe('recommendation explanation', () => {
  it('parses the v15 reason into a headline and hit rules without parameter noise', () => {
    const parsed = parseDecisionReason(v15Decision().reason);
    expect(parsed.summary).toContain('V1.5-lite 出牌');
    expect(parsed.rules).toEqual(['P-01 分支A：非猪黑桃首引，示 S 无困难']);
  });

  it('builds player-view context from public state and the decision reason', () => {
    const detail = buildRecommendationDetail(stateWith(), v15Decision());

    expect(detail.card).toBe(SPADE_8);
    expect(detail.cardName).toBe('♠8');
    expect(detail.sourceLabel).toBe('V1.5-lite 原生策略');
    expect(detail.headline).toContain('姿态=己方冲线');
    expect(detail.rules).toContain('P-01 分支A：非猪黑桃首引，示 S 无困难');

    const context = Object.fromEntries(detail.context.map(({ label, value }) => [label, value]));
    expect(context['当前主要矛盾']).toContain('己方接近冲线');
    expect(context['姿态与比分']).toContain('己方冲线');
    expect(context['姿态与比分']).toContain('900');
    expect(context['威胁信息']).toContain('猪已亮');
    expect(context['威胁信息']).toContain('红桃A已亮');
    expect(context['威胁信息']).toContain('变压器已亮');
    expect(context['威胁信息']).toContain('E 家 ♠10');
    expect(context['关键牌判断']).toContain('推荐牌不是关键牌');
    expect(context['关键牌判断']).toContain('手中关键牌：羊');
    expect(context['关键牌判断']).toContain('场上已亮关键牌：猪、红桃A、变压器');
    expect(context['猪头']).toBeUndefined();
  });

  it('uses the V2 trace reason, source label and search summary when the trace matches', () => {
    const trace = v2Trace(SPADE_8);
    const detail = buildRecommendationDetail(stateWith(), v15Decision(SPADE_8), trace);

    expect(detail.card).toBe(SPADE_8);
    expect(detail.sourceLabel).toBe('V2 团队搜索 2.0.0-p3 · 启发式未校准');
    expect(detail.headline).toContain('V2团队效用');
    const context = Object.fromEntries(detail.context.map(({ label, value }) => [label, value]));
    expect(context['V2 搜索']).toContain('v2-team-search');
    expect(context['V2 搜索']).toContain('残局精确团队效用搜索');
    expect(context['V2 搜索']).toContain('世界 2');
    expect(context['V2 搜索']).toContain('模拟 4');
    expect(context['V2 搜索']).toContain('启发式，未校准');
  });

  it('ignores a mismatched or malformed V2 trace and keeps the plain V1 decision', () => {
    const mismatched = v2Trace(SPADE_10);
    for (const trace of [mismatched, { card: SPADE_8 }, null]) {
      const detail = buildRecommendationDetail(stateWith(), v15Decision(SPADE_8), trace);
      expect(detail.sourceLabel).toBe('V1.5-lite 原生策略');
      expect(detail.context.find(({ label }) => label === 'V2 搜索')).toBeUndefined();
    }
  });

  it('keeps the baseline reason readable when it has no V1.5 rules', () => {
    const detail = buildRecommendationDetail(
      stateWith({ litCards: [], currentTrick: [] }),
      {
        card: SPADE_8,
        reason: '首引无已知墩赢家，基础策略保留高牌控制',
      },
    );

    expect(detail.sourceLabel).toBe('规则基线');
    expect(detail.headline).toBe('首引无已知墩赢家，基础策略保留高牌控制');
    expect(detail.rules).toEqual([]);
    expect(detail.context.find(({ label }) => label === '威胁信息')?.value).toContain(
      '本墩由你领出',
    );
  });
});
