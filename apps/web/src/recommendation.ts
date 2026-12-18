import {
  HEART_A,
  KEY_CARD_NAMES,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardLabel,
  isKeyCard,
  type CardCode,
  type MatchGameState,
  type PlayDecision,
} from '@card-platform/pig-domain';
import { evaluateLightingPosture } from '@card-platform/pig-strategy';
import { buildDecisionTraceView, isV2PlayDecisionTrace } from './decisionTrace';

export interface RecommendationContextLine {
  readonly label: string;
  readonly value: string;
}

export interface RecommendationDetail {
  readonly card: CardCode;
  readonly cardName: string;
  readonly sourceLabel: string;
  readonly headline: string;
  readonly rules: readonly string[];
  readonly context: readonly RecommendationContextLine[];
}

type PostureKind = ReturnType<typeof evaluateLightingPosture>['kind'];

const POSTURE_TEXT: Record<
  PostureKind,
  { readonly label: string; readonly contradiction: string }
> = {
  OWN_DANGER: {
    label: '己方濒危',
    contradiction: '己方接近破产区，首要目标是保命、避免继续扩大负分。',
  },
  OWN_BUFFER: {
    label: '己方落后',
    contradiction: '己方落后但尚未濒危，优先稳健追分，避免无谓送分。',
  },
  OPP_SURGE: {
    label: '对手冲线',
    contradiction: '对手接近冲线，首要目标是压制对手得分、破坏其收墩路线。',
  },
  OPP_BUFFER: {
    label: '对手领先',
    contradiction: '对手领先，需要寻找正分与收墩机会，同时避免帮对手兑现。',
  },
  OWN_SURGE: {
    label: '己方冲线',
    contradiction: '己方接近冲线，可在可控风险下提高进攻性，争取扩大优势。',
  },
  OPP_DANGER: {
    label: '敌方濒危',
    contradiction: '敌方接近破产区，保持压力并避免把关键负分转回给己方。',
  },
  OWN_SAFE: {
    label: '己方安全',
    contradiction: '己方领先且相对安全，目标是控制风险、锁定优势。',
  },
  OPP_SAFE: {
    label: '敌方安全',
    contradiction: '敌方处于安全区，避免无谓送分，等待结构机会。',
  },
  EVEN: {
    label: '均势',
    contradiction: '双方接近均势，先保证安全脱手与不吃负分，再寻找结构收益。',
  },
};

function keyCardNames(cards: readonly CardCode[]): string {
  const names = cards.filter(isKeyCard).map((card) => KEY_CARD_NAMES[card]);
  return names.length > 0 ? names.join('、') : '无';
}

function prettifySummary(summary: string): string {
  return summary.replace(/姿态=([A-Z_]+)/g, (_, kind: string) => {
    const label = POSTURE_TEXT[kind as PostureKind]?.label;
    return label ? `姿态=${label}` : `姿态=${kind}`;
  });
}

export function parseDecisionReason(reason: string): {
  readonly summary: string;
  readonly rules: readonly string[];
} {
  const parts = reason
    .split('；')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const summary = parts.shift() ?? reason.trim();
  const rules = parts.filter((part) => !part.startsWith('参数版本：'));
  return { summary, rules };
}

function threatLines(state: MatchGameState): string[] {
  const lit = new Set(state.litCards.map(({ card }) => card));
  const threats: string[] = [];
  if (lit.has(PIG)) threats.push('猪已亮：黑桃墩可能产生高额负分');
  if (lit.has(HEART_A)) threats.push('红桃A已亮：红桃负分翻倍');
  if (lit.has(TRANSFORMER)) threats.push('变压器已亮：收墩最终分按 ×2/×4 结算');
  if (lit.has(SHEEP)) threats.push('羊已亮：正分归属争夺加剧');
  if (state.currentTrick.length > 0) {
    const plays = state.currentTrick
      .map(({ seat, card }) => `${seat} 家 ${cardLabel(card)}`)
      .join('，');
    threats.push(`本墩已出：${plays}`);
  } else {
    threats.push('本墩由你领出，尚无已出牌信息');
  }
  return threats;
}

function keyCardJudgment(state: MatchGameState, card: CardCode): string {
  const handKeys = state.hand.filter(isKeyCard);
  const litKeys = state.litCards.map(({ card: litCard }) => litCard).filter(isKeyCard);
  const recommendation = isKeyCard(card)
    ? `推荐打出关键牌「${KEY_CARD_NAMES[card]}」`
    : '推荐牌不是关键牌，按结构安全脱手';
  const held = handKeys.length > 0 ? `手中关键牌：${keyCardNames(handKeys)}` : '手中已无关键牌';
  const lit = litKeys.length > 0 ? `场上已亮关键牌：${keyCardNames(litKeys)}` : '场上暂无已亮关键牌';
  return `${recommendation}；${held}；${lit}`;
}

/**
 * Builds the floating recommendation explanation shown while the arrow points
 * at the recommended card. Everything here is derived from public state plus
 * the strategy's own decision reason; no hidden hands are read.
 */
export function buildRecommendationDetail(
  state: MatchGameState,
  decision: PlayDecision,
  trace?: unknown,
): RecommendationDetail {
  const posture = evaluateLightingPosture(state.teamScores, 'S', state.dealNumber);
  const postureText = POSTURE_TEXT[posture.kind];
  const v2Trace =
    isV2PlayDecisionTrace(trace) && trace.chosenCard === decision.card
      ? trace
      : null;
  const { summary, rules } = parseDecisionReason(
    v2Trace ? v2Trace.reason : decision.reason,
  );
  const sourceLabel = v2Trace
    ? `V2 团队搜索 ${v2Trace.packageVersion} · 启发式未校准`
    : summary.includes('V1.5-lite')
      ? 'V1.5-lite 原生策略'
      : '规则基线';
  const context: RecommendationContextLine[] = [
    { label: '当前主要矛盾', value: postureText.contradiction },
    {
      label: '姿态与比分',
      value: `${postureText.label}（己方 ${posture.ownScore} / 敌方 ${posture.opponentScore}）`,
    },
    { label: '威胁信息', value: threatLines(state).join('；') },
    { label: '关键牌判断', value: keyCardJudgment(state, decision.card) },
  ];
  if (v2Trace) {
    const view = buildDecisionTraceView(v2Trace);
    context.push({
      label: 'V2 搜索',
      value: `${view.packageId} ${view.packageVersion} · ${view.search.modeLabel} · 世界 ${view.search.worlds} · 模拟 ${view.search.simulations} · ${view.calibrationLabel}`,
    });
  }

  return {
    card: decision.card,
    cardName: cardLabel(decision.card),
    sourceLabel,
    headline: prettifySummary(summary),
    rules,
    context,
  };
}
