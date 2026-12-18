/**
 * V2 parameter registry (P1 initial values).
 *
 * Every entry is an explicit `[P]` heuristic with provenance. Values are kept
 * in this single table so candidate sorting never introduces inline constants.
 * Calibration status stays `false` until paired training/evaluation evidence
 * is recorded.
 */

export const V2_PARAMETER_VERSION = '2.0.0-p1';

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
  | 'stateValue.winLeadWeight';

export interface V2ParameterDefinition {
  readonly id: V2ParameterId;
  readonly value: number;
  readonly unit: string;
  readonly source: string;
  readonly version: string;
  /** All P1 initial values are uncalibrated heuristics. */
  readonly heuristic: true;
  readonly calibrated: false;
  readonly description: string;
  readonly bounds: {
    readonly min: number;
    readonly max: number;
  };
}

const SOURCE = 'V2 P1 initial heuristic (2026-12-18)';

export const V2_PARAMETERS: Readonly<Record<V2ParameterId, V2ParameterDefinition>> =
  Object.freeze({
    'endgame.exactMaxHandCards': Object.freeze({
      id: 'endgame.exactMaxHandCards',
      value: 3,
      unit: 'cards',
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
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
      source: SOURCE,
      version: V2_PARAMETER_VERSION,
      heuristic: true,
      calibrated: false,
      description: '非盘终叶子的胜局差权重；仅作未校准状态价值，不冒充官方 U_team。',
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
