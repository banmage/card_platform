/**
 * V2 parameter registry (P1/P2 initial values).
 *
 * Every entry is an explicit `[P]` heuristic with provenance. Values are kept
 * in this single table so candidate sorting never introduces inline constants.
 * Calibration status stays `false` until paired training/evaluation evidence
 * is recorded.
 */

export const V2_PARAMETER_VERSION = '2.0.0-p3';

export type V2ParameterId =
  | 'endgame.exactMaxHandCards'
  | 'endgame.maxSearchStates'
  | 'search.standard.worlds'
  | 'search.lowSampleWorldsThreshold'
  | 'world.maxSampleAttempts'
  | 'search.tieEpsilon'
  | 'risk.rho'
  | 'risk.tailAlpha'
  | 'stateValue.scoreScale'
  | 'stateValue.winLeadWeight'
  | 'search.bounded.depthPlies'
  | 'search.bounded.maxStatesPerWorld'
  | 'search.rollout.maxPlies'
  | 'search.rollout.maxStatesPerWorld'
  | 'policy.branching'
  | 'policy.altActionWeight'
  | 'plan.maxTricks'
  | 'plan.maxDeviations'
  | 'plan.candidateConfidence'
  | 'intent.unknownPrior'
  | 'intent.litEvidenceWeight'
  | 'intent.maxHypotheses'
  | 'convention.signalConfidence';

export interface V2ParameterDefinition {
  readonly id: V2ParameterId;
  readonly value: number;
  readonly unit: string;
  readonly source: string;
  readonly version: string;
  /** All P1/P2 initial values are uncalibrated heuristics. */
  readonly heuristic: true;
  readonly calibrated: false;
  readonly description: string;
  readonly bounds: {
    readonly min: number;
    readonly max: number;
  };
}

const P1_SOURCE = 'V2 P1 initial heuristic (2026-12-18)';
const P2_SOURCE = 'V2 P2 initial heuristic (2026-12-18)';
const P3_SOURCE = 'V2 P3 initial heuristic (2026-12-18)';

export const V2_PARAMETERS: Readonly<Record<V2ParameterId, V2ParameterDefinition>> =
  Object.freeze({
    'endgame.exactMaxHandCards': Object.freeze({
      id: 'endgame.exactMaxHandCards',
      value: 3,
      unit: 'cards',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '当行动座位手牌数不超过该值时启用逐墩精确残局搜索（含当前墩）。',
      bounds: { min: 1, max: 5 },
    }),
    'endgame.maxSearchStates': Object.freeze({
      id: 'endgame.maxSearchStates',
      value: 50_000,
      unit: 'states/world',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '单个采样世界内残局搜索的记忆化状态上限；超限按确定性降级并标记 exact=false。',
      bounds: { min: 1, max: 500_000 },
    }),
    'search.standard.worlds': Object.freeze({
      id: 'search.standard.worlds',
      value: 8,
      unit: 'worlds/decision',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: 'STANDARD 档位每次决策的公开一致采样世界数。',
      bounds: { min: 1, max: 64 },
    }),
    'search.lowSampleWorldsThreshold': Object.freeze({
      id: 'search.lowSampleWorldsThreshold',
      value: 6,
      unit: 'worlds/decision',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '可用世界数低于该阈值时标记 lowSample。',
      bounds: { min: 1, max: 32 },
    }),
    'world.maxSampleAttempts': Object.freeze({
      id: 'world.maxSampleAttempts',
      value: 256,
      unit: 'attempts/world',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '单个公开一致世界采样允许的最大确定性尝试次数；超过则标记低置信并使用确定性修补世界。',
      bounds: { min: 1, max: 4096 },
    }),
    'search.tieEpsilon': Object.freeze({
      id: 'search.tieEpsilon',
      value: 0.000001,
      unit: 'utility',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '风险调整值视为同值的容差；同值按合法集原顺序确定性 tie-break。',
      bounds: { min: 0, max: 0.01 },
    }),
    'risk.rho': Object.freeze({
      id: 'risk.rho',
      value: 0.05,
      unit: 'weight',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '尾部损失厌恶权重：riskAdjusted = expectedTeamValue - rho * tailLoss。',
      bounds: { min: 0, max: 1 },
    }),
    'risk.tailAlpha': Object.freeze({
      id: 'risk.tailAlpha',
      value: 0.25,
      unit: 'fraction',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '计算 tailLoss 时取最差世界值的下尾比例（至少 1 个世界）。',
      bounds: { min: 0.05, max: 1 },
    }),
    'stateValue.scoreScale': Object.freeze({
      id: 'stateValue.scoreScale',
      value: 4_000,
      unit: 'score points',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '非盘终叶子的未校准状态价值：以小分差除以该尺度折算到 [0,1]。',
      bounds: { min: 500, max: 20_000 },
    }),
    'stateValue.winLeadWeight': Object.freeze({
      id: 'stateValue.winLeadWeight',
      value: 0.35,
      unit: 'utility/win',
      source: P1_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '非盘终叶子的胜局差权重；仅作未校准状态价值，不冒充官方 U_team。',
      bounds: { min: 0, max: 1 },
    }),
    'search.bounded.depthPlies': Object.freeze({
      id: 'search.bounded.depthPlies',
      value: 4,
      unit: 'plies',
      source: P2_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '中局有界搜索在策略模型分布上展开的根后步数（ply）上限；达到上限后进入 rollout 或状态价值。',
      bounds: { min: 1, max: 16 },
    }),
    'search.bounded.maxStatesPerWorld': Object.freeze({
      id: 'search.bounded.maxStatesPerWorld',
      value: 1_500,
      unit: 'states/world',
      source: P2_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '单世界有界搜索的确定性状态预算；超限整包降级为 rollout-only 并标记 BOUNDED_FALLBACK:ROLLOUT。',
      bounds: { min: 1, max: 200_000 },
    }),
    'search.rollout.maxPlies': Object.freeze({
      id: 'search.rollout.maxPlies',
      value: 52,
      unit: 'plies',
      source: P2_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '策略 rollout 的最大后续 plies；达到上限仍未结算时使用未校准 StateValue。',
      bounds: { min: 1, max: 208 },
    }),
    'search.rollout.maxStatesPerWorld': Object.freeze({
      id: 'search.rollout.maxStatesPerWorld',
      value: 2_500,
      unit: 'states/world',
      source: P2_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '单世界 rollout-only 的确定性状态预算；超限整决策回退冻结 V1.5.1 基线并标记 ROLLOUT_FALLBACK:BUDGET_EXCEEDED。',
      bounds: { min: 1, max: 200_000 },
    }),
    'policy.branching': Object.freeze({
      id: 'policy.branching',
      value: 1,
      unit: 'actions/node',
      source: P2_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '策略模型每个内部节点展开的合法动作数（top-k，确定性）；1 表示确定性策略 rollout 线。',
      bounds: { min: 1, max: 3 },
    }),
    'policy.altActionWeight': Object.freeze({
      id: 'policy.altActionWeight',
      value: 0.25,
      unit: 'relative weight',
      source: P2_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '策略分布中非首选动作相对首选动作的固定权重；仅当 branching>1 时生效并归一化。',
      bounds: { min: 0, max: 1 },
    }),
    'plan.maxTricks': Object.freeze({
      id: 'plan.maxTricks',
      value: 20,
      unit: 'tricks',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '计划实例最大持续墩数；超过后自动取消并标记 BUDGET_EXHAUSTED。',
      bounds: { min: 1, max: 20 },
    }),
    'plan.maxDeviations': Object.freeze({
      id: 'plan.maxDeviations',
      value: 3,
      unit: 'deviations',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '计划连续被搜索偏离的容忍次数；达到后计划自动取消，不得继续保留旧提案。',
      bounds: { min: 1, max: 10 },
    }),
    'plan.candidateConfidence': Object.freeze({
      id: 'plan.candidateConfidence',
      value: 0.5,
      unit: 'confidence',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '前置条件为 UNKNOWN 时计划候选实例的未校准置信度；不进入 J_team。',
      bounds: { min: 0, max: 1 },
    }),
    'intent.unknownPrior': Object.freeze({
      id: 'intent.unknownPrior',
      value: 0.5,
      unit: 'probability weight',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '同伴意图 UNKNOWN_ROUTE 的未校准先验权重；与公开证据权重一起归一化。',
      bounds: { min: 0.01, max: 1 },
    }),
    'intent.litEvidenceWeight': Object.freeze({
      id: 'intent.litEvidenceWeight',
      value: 0.75,
      unit: 'probability weight',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '同伴已揭晓亮牌对应计划假设的未校准证据权重。',
      bounds: { min: 0.01, max: 2 },
    }),
    'intent.maxHypotheses': Object.freeze({
      id: 'intent.maxHypotheses',
      value: 4,
      unit: 'hypotheses',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '每次决策保留的同伴意图假设上限（按置信度/确定性排序）。',
      bounds: { min: 1, max: 8 },
    }),
    'convention.signalConfidence': Object.freeze({
      id: 'convention.signalConfidence',
      value: 0.7,
      unit: 'confidence',
      source: P3_SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '约定标签的未校准置信度；仅用于解释/行为模型，不进入 J_team。',
      bounds: { min: 0, max: 1 },
    }),
  });

export type V2ParameterValues = Readonly<Record<V2ParameterId, number>>;

export function defaultV2ParameterValues(): V2ParameterValues {
  return Object.freeze(
    Object.fromEntries(
      Object.values(V2_PARAMETERS).map((entry) => [entry.id, entry.value]),
    ) as Record<V2ParameterId, number>,
  );
}

export function validateV2ParameterValues(
  values: Partial<Record<V2ParameterId, number>>,
): V2ParameterValues {
  const merged = { ...defaultV2ParameterValues(), ...values };
  for (const entry of Object.values(V2_PARAMETERS)) {
    const value = merged[entry.id];
    if (!Number.isFinite(value)) {
      throw new RangeError(`Parameter ${entry.id} must be a finite number`);
    }
    if (value < entry.bounds.min || value > entry.bounds.max) {
      throw new RangeError(
        `Parameter ${entry.id}=${value} is outside [${entry.bounds.min}, ${entry.bounds.max}]`,
      );
    }
  }
  return Object.freeze(merged);
}

export function listV2Parameters(): readonly V2ParameterDefinition[] {
  return Object.values(V2_PARAMETERS);
}
