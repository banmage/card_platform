import {
  cardLabel,
  type CardCode,
  type Seat,
} from '@card-platform/pig-domain';
import type {
  V2CandidateEvaluation,
  V2PlayDecisionTrace,
} from '@card-platform/pig-strategy';

/**
 * Web-only view model for the read-only V2 decision trace dialog.
 *
 * The builder only reads fields defined on `V2PlayDecisionTrace`, which itself
 * is produced from the actor's own hand plus public state. It never receives
 * or serializes another seat's hidden hand.
 */

const SEAT_LABELS: Readonly<Record<Seat, string>> = {
  S: '南（我）',
  E: '东',
  N: '北',
  W: '西',
};

const PLAN_STATUS_LABELS: Readonly<Record<string, string>> = {
  CANDIDATE: '候选',
  ACTIVE: '执行',
  SUSPENDED: '挂起',
  COMPLETED: '完成',
  FAILED: '失败',
  CANCELLED: '取消',
};

const CONVENTION_STATUS_LABELS: Readonly<Record<string, string>> = {
  IDLE: '未触发',
  CANDIDATE: '候选',
  APPLIED: '已应用',
  CONTRADICTED: '矛盾',
};

const SEARCH_MODE_LABELS: Readonly<Record<string, string>> = {
  EXACT_ENDGAME: '残局精确团队效用搜索',
  BOUNDED_SEARCH: '中局有界搜索',
  ROLLOUT: '策略 rollout',
  FALLBACK: '整决策回退',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCardCode(value: unknown): value is CardCode {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

function isSeat(value: unknown): value is Seat {
  return value === 'S' || value === 'E' || value === 'N' || value === 'W';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNumberRecord(value: unknown): value is Record<string, number> {
  return (
    isRecord(value) &&
    Object.values(value).every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  );
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isCandidateEvaluation(value: unknown): value is V2CandidateEvaluation {
  if (!isRecord(value)) return false;
  if (
    !isCardCode(value.card) ||
    value.legal !== true ||
    !isStringArray(value.planProposals) ||
    typeof value.expectedTeamValue !== 'number' ||
    !Number.isFinite(value.expectedTeamValue) ||
    typeof value.riskAdjustedValue !== 'number' ||
    !Number.isFinite(value.riskAdjustedValue) ||
    !Array.isArray(value.worldValues) ||
    !value.worldValues.every(
      (entry) => typeof entry === 'number' && Number.isFinite(entry),
    )
  ) {
    return false;
  }
  if (value.risk === undefined) return true;
  if (!isRecord(value.risk)) return false;
  return (
    typeof value.risk.tailLoss === 'number' &&
    Number.isFinite(value.risk.tailLoss) &&
    typeof value.risk.worstWorldValue === 'number' &&
    Number.isFinite(value.risk.worstWorldValue) &&
    isNumberRecord(value.risk.eventProbabilities)
  );
}

/**
 * Runtime shape check for the structured trace attached to a recommendation.
 * Older/baseline sessions omit the trace; malformed traces are treated as
 * absent instead of crashing the table.
 */
export function isV2PlayDecisionTrace(
  value: unknown,
): value is V2PlayDecisionTrace {
  if (!isRecord(value)) return false;
  if (
    typeof value.packageId !== 'string' ||
    typeof value.packageVersion !== 'string' ||
    typeof value.packageHash !== 'string' ||
    typeof value.ruleEngineVersion !== 'string' ||
    !Array.isArray(value.legalCards) ||
    !value.legalCards.every(isCardCode) ||
    !isCardCode(value.chosenCard) ||
    typeof value.reason !== 'string' ||
    !Array.isArray(value.plans) ||
    !value.plans.every(
      (plan) =>
        isRecord(plan) &&
        typeof plan.planId === 'string' &&
        typeof plan.status === 'string' &&
        (plan.stepId === undefined ||
          plan.stepId === null ||
          typeof plan.stepId === 'string') &&
        (plan.confidence === undefined ||
          (typeof plan.confidence === 'number' && Number.isFinite(plan.confidence))) &&
        (plan.proposalCards === undefined ||
          (Array.isArray(plan.proposalCards) &&
            plan.proposalCards.every(isCardCode))) &&
        isOptionalString(plan.reason),
    ) ||
    !Array.isArray(value.partnerIntent) ||
    !value.partnerIntent.every(
      (intent) =>
        isRecord(intent) &&
        typeof intent.hypothesisId === 'string' &&
        typeof intent.confidence === 'number' &&
        Number.isFinite(intent.confidence) &&
        typeof intent.publicBasis === 'string' &&
        (intent.evidence === undefined || isStringArray(intent.evidence)) &&
        (intent.contradictions === undefined || isStringArray(intent.contradictions)),
    ) ||
    !Array.isArray(value.candidates) ||
    !value.candidates.every(isCandidateEvaluation) ||
    !isCandidateEvaluation(value.chosenEvaluation) ||
    !Array.isArray(value.conventionLabels) ||
    !value.conventionLabels.every(
      (label) =>
        isRecord(label) &&
        typeof label.conventionId === 'string' &&
        typeof label.version === 'string' &&
        typeof label.status === 'string' &&
        (label.confidence === undefined ||
          (typeof label.confidence === 'number' && Number.isFinite(label.confidence))) &&
        (label.evidence === undefined || isStringArray(label.evidence)),
    ) ||
    !Array.isArray(value.conflicts) ||
    !value.conflicts.every(
      (conflict) =>
        isRecord(conflict) &&
        typeof conflict.code === 'string' &&
        typeof conflict.detail === 'string',
    ) ||
    !Array.isArray(value.strategyAssumptions) ||
    !value.strategyAssumptions.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.assumptionId === 'string' &&
        typeof entry.detail === 'string' &&
        typeof entry.heuristic === 'boolean' &&
        typeof entry.calibrated === 'boolean',
    ) ||
    !isRecord(value.search) ||
    typeof value.search.mode !== 'string' ||
    !isFiniteNumber(value.search.worlds) ||
    !isFiniteNumber(value.search.depthTricks) ||
    !isFiniteNumber(value.search.simulations) ||
    !isOptionalString(value.search.degradedMode) ||
    typeof value.search.lowSample !== 'boolean' ||
    typeof value.search.heuristic !== 'boolean' ||
    typeof value.search.calibrated !== 'boolean' ||
    !isSeat(value.actingSeat)
  ) {
    return false;
  }
  return true;
}

function numericText(value: number, digits = 3): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '—';
}

function planStatusLabel(status: string): string {
  return PLAN_STATUS_LABELS[status] ?? status;
}

function conventionStatusLabel(status: string): string {
  return CONVENTION_STATUS_LABELS[status] ?? status;
}

function searchModeLabel(mode: string): string {
  return SEARCH_MODE_LABELS[mode] ?? mode;
}

function calibrationLabel(heuristic: boolean, calibrated: boolean): string {
  if (calibrated) return '已校准';
  if (heuristic) return '启发式，未校准';
  return '未标注校准';
}

export interface DecisionTraceCandidateView {
  readonly card: CardCode;
  readonly label: string;
  readonly chosen: boolean;
  readonly planProposals: readonly string[];
  readonly expectedTeamValue: number;
  readonly expectedTeamValueText: string;
  readonly riskAdjustedValue: number;
  readonly riskAdjustedValueText: string;
  readonly worldValues: readonly number[];
  readonly worldValuesText: string;
  readonly tailLoss: number | null;
  readonly tailLossText: string;
  readonly worstWorldValue: number | null;
  readonly worstWorldValueText: string;
  readonly eventProbabilities: readonly {
    readonly key: string;
    readonly value: number;
    readonly text: string;
  }[];
  readonly heuristic: boolean;
  readonly calibrated: boolean;
  readonly calibrationLabel: string;
}

export interface DecisionTracePlanView {
  readonly planId: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly stepId: string | null;
  readonly confidence: number | null;
  readonly confidenceText: string;
  readonly proposalCards: readonly CardCode[];
  readonly proposalLabels: readonly string[];
  readonly reason: string;
  readonly active: boolean;
}

export interface DecisionTraceIntentView {
  readonly hypothesisId: string;
  readonly confidence: number;
  readonly confidenceText: string;
  readonly percentText: string;
  readonly publicBasis: string;
  readonly evidence: readonly string[];
  readonly contradictions: readonly string[];
}

export interface DecisionTraceConventionView {
  readonly conventionId: string;
  readonly version: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly confidence: number | null;
  readonly confidenceText: string;
  readonly evidence: readonly string[];
  readonly explanatoryOnly: boolean;
  readonly scopeNote: string;
}

export interface DecisionTraceAssumptionView {
  readonly assumptionId: string;
  readonly detail: string;
  readonly heuristic: boolean;
  readonly calibrated: boolean;
  readonly calibrationLabel: string;
}

export interface DecisionTraceConflictView {
  readonly code: string;
  readonly detail: string;
}

export interface DecisionTraceSearchView {
  readonly mode: string;
  readonly modeLabel: string;
  readonly worlds: number;
  readonly depthTricks: number;
  readonly simulations: number;
  readonly degradedMode: string | null;
  readonly degradedText: string;
  readonly lowSample: boolean;
  readonly sampleLabel: string;
  readonly heuristic: boolean;
  readonly calibrated: boolean;
  readonly calibrationLabel: string;
}

export interface DecisionTraceView {
  readonly packageId: string;
  readonly packageVersion: string;
  readonly packageHash: string;
  readonly ruleEngineVersion: string;
  readonly speciesLabel: string;
  readonly calibrationLabel: string;
  readonly actingSeat: Seat;
  readonly actingSeatLabel: string;
  readonly chosenCard: CardCode;
  readonly chosenLabel: string;
  readonly reason: string;
  readonly uniqueLegal: boolean;
  readonly legalCards: readonly {
    readonly card: CardCode;
    readonly label: string;
    readonly chosen: boolean;
  }[];
  readonly candidates: readonly DecisionTraceCandidateView[];
  readonly chosenEvaluation: DecisionTraceCandidateView;
  readonly plans: readonly DecisionTracePlanView[];
  readonly partnerIntent: readonly DecisionTraceIntentView[];
  readonly conventionLabels: readonly DecisionTraceConventionView[];
  readonly strategyAssumptions: readonly DecisionTraceAssumptionView[];
  readonly conflicts: readonly DecisionTraceConflictView[];
  readonly search: DecisionTraceSearchView;
  readonly publicOnlyNote: string;
}

function buildCandidateView(
  candidate: V2CandidateEvaluation,
  chosenCard: CardCode,
  heuristic: boolean,
  calibrated: boolean,
): DecisionTraceCandidateView {
  const tailLoss = candidate.risk?.tailLoss ?? null;
  const worstWorldValue = candidate.risk?.worstWorldValue ?? null;
  const worldValues = [...candidate.worldValues];
  const eventProbabilities = Object.entries(candidate.risk?.eventProbabilities ?? {})
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => ({
      key,
      value,
      text: numericText(value),
    }));
  return {
    card: candidate.card,
    label: cardLabel(candidate.card),
    chosen: candidate.card === chosenCard,
    planProposals: [...candidate.planProposals],
    expectedTeamValue: candidate.expectedTeamValue,
    expectedTeamValueText: numericText(candidate.expectedTeamValue),
    riskAdjustedValue: candidate.riskAdjustedValue,
    riskAdjustedValueText: numericText(candidate.riskAdjustedValue),
    worldValues,
    worldValuesText:
      worldValues.length > 0
        ? worldValues.map((value) => numericText(value)).join(' / ')
        : '—',
    tailLoss,
    tailLossText: tailLoss === null ? '—' : numericText(tailLoss),
    worstWorldValue,
    worstWorldValueText:
      worstWorldValue === null ? '—' : numericText(worstWorldValue),
    eventProbabilities,
    heuristic,
    calibrated,
    calibrationLabel: calibrationLabel(heuristic, calibrated),
  };
}

export function buildDecisionTraceView(
  trace: V2PlayDecisionTrace,
): DecisionTraceView {
  const heuristic = trace.search.heuristic;
  const calibrated = trace.search.calibrated;
  const c = (candidate: V2CandidateEvaluation) =>
    buildCandidateView(candidate, trace.chosenCard, heuristic, calibrated);
  const candidateViews = trace.candidates.map(c);
  const chosenView =
    candidateViews.find((candidate) => candidate.card === trace.chosenCard) ??
    c(trace.chosenEvaluation);

  const plans = trace.plans.map((plan) => ({
    planId: plan.planId,
    status: plan.status,
    statusLabel: planStatusLabel(plan.status),
    stepId: plan.stepId ?? null,
    confidence: plan.confidence ?? null,
    confidenceText:
      plan.confidence === undefined || plan.confidence === null
        ? '—'
        : numericText(plan.confidence, 2),
    proposalCards: [...(plan.proposalCards ?? [])],
    proposalLabels: (plan.proposalCards ?? []).map((card) => cardLabel(card)),
    reason: plan.reason ?? '',
    active: plan.status === 'ACTIVE',
  }));

  const partnerIntent = trace.partnerIntent.map((intent) => ({
    hypothesisId: intent.hypothesisId,
    confidence: intent.confidence,
    confidenceText: numericText(intent.confidence, 3),
    percentText: `${(intent.confidence * 100).toFixed(1)}%`,
    publicBasis: intent.publicBasis,
    evidence: [...(intent.evidence ?? [])],
    contradictions: [...(intent.contradictions ?? [])],
  }));

  const conventionLabels = trace.conventionLabels.map((label) => ({
    conventionId: label.conventionId,
    version: label.version,
    status: label.status,
    statusLabel: conventionStatusLabel(label.status),
    confidence: label.confidence ?? null,
    confidenceText:
      label.confidence === undefined || label.confidence === null
        ? '—'
        : numericText(label.confidence, 2),
    evidence: [...(label.evidence ?? [])],
    explanatoryOnly: true,
    scopeNote: '只读解释标签：不产生分值、不硬锁动作，仅对同包搭档有效',
  }));

  const strategyAssumptions = trace.strategyAssumptions.map((entry) => ({
    assumptionId: entry.assumptionId,
    detail: entry.detail,
    heuristic: entry.heuristic,
    calibrated: entry.calibrated,
    calibrationLabel: calibrationLabel(entry.heuristic, entry.calibrated),
  }));

  const conflicts = trace.conflicts.map((conflict) => ({
    code: conflict.code,
    detail: conflict.detail,
  }));

  const search: DecisionTraceSearchView = {
    mode: trace.search.mode,
    modeLabel: searchModeLabel(trace.search.mode),
    worlds: trace.search.worlds,
    depthTricks: trace.search.depthTricks,
    simulations: trace.search.simulations,
    degradedMode: trace.search.degradedMode ?? null,
    degradedText: trace.search.degradedMode ?? '无',
    lowSample: trace.search.lowSample,
    sampleLabel: trace.search.lowSample ? '低样本' : '样本正常',
    heuristic,
    calibrated,
    calibrationLabel: calibrationLabel(heuristic, calibrated),
  };

  return {
    packageId: trace.packageId,
    packageVersion: trace.packageVersion,
    packageHash: trace.packageHash,
    ruleEngineVersion: trace.ruleEngineVersion,
    speciesLabel: 'V2 团队效用搜索决策包',
    calibrationLabel: calibrationLabel(heuristic, calibrated),
    actingSeat: trace.actingSeat,
    actingSeatLabel: SEAT_LABELS[trace.actingSeat],
    chosenCard: trace.chosenCard,
    chosenLabel: cardLabel(trace.chosenCard),
    reason: trace.reason,
    uniqueLegal: trace.legalCards.length <= 1,
    legalCards: trace.legalCards.map((card) => ({
      card,
      label: cardLabel(card),
      chosen: card === trace.chosenCard,
    })),
    candidates: candidateViews.length > 0 ? candidateViews : [chosenView],
    chosenEvaluation: chosenView,
    plans,
    partnerIntent,
    conventionLabels,
    strategyAssumptions,
    conflicts,
    search,
    publicOnlyNote:
      '本追踪仅来自公开信息与己方手牌；数值与概率为未校准启发式估计，不包含其他座位隐藏手牌。',
  };
}
