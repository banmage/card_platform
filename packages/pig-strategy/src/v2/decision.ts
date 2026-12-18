import {
  assertDecisionIsLegal,
  cardLabel,
  teamForSeat,
  type CardCode,
  type PlayDecision,
  type PlayDecisionContext,
} from '@card-platform/pig-domain';
import { searchBoundedWorld, type V2BoundedSearchMode } from './bounded';
import { detectConventions } from './conventions';
import { searchExactWorld } from './exact';
import { inferPartnerIntent } from './intent';
import {
  DEFAULT_V2_PACKAGE,
  type V2DecisionSystemPackage,
} from './package';
import { policyObservationFromContext } from './policy';
import {
  V2_PLAN_LIBRARY_VERSION,
  activePlanProposals,
  evaluatePlans,
  orderedPlanProposals,
  type V2PlanEvaluation,
} from './plans';
import { createDealSimState, type DealSimState } from './simulation';
import {
  sampleV2DecisionWorlds,
  type V2SampledWorld,
  type V2WorldSampleResult,
} from './world';
import type {
  V2CandidateEvaluation,
  V2ConflictFlag,
  V2ConventionTrace,
  V2PartnerIntent,
  V2PlanStateSnapshot,
  V2PlayDecisionTrace,
  V2PolicyAssumption,
  V2SearchMode,
  V2SearchTrace,
} from './types';

export const V2_RULE_ENGINE_VERSION = 'pig-domain@0.1.0';

export interface V2DecisionOptions {
  readonly package?: V2DecisionSystemPackage;
  /** Optional baseline fallback (the V2 session injects frozen V1.5.1). */
  readonly fallback?: (context: PlayDecisionContext) => PlayDecision;
  readonly worlds?: number;
}

export interface V2DecisionResult {
  readonly decision: PlayDecision;
  readonly trace: V2PlayDecisionTrace;
}

interface V2PlanLayerBase {
  readonly plans: readonly V2PlanEvaluation[];
  readonly partnerIntent: readonly V2PartnerIntent[];
  readonly conventionLabels: readonly V2ConventionTrace[];
}

interface V2PlanLayerTrace extends V2PlanLayerBase {
  readonly planSnapshots: readonly V2PlanStateSnapshot[];
  readonly conflicts: readonly V2ConflictFlag[];
}

const EMPTY_PLAN_LAYER: V2PlanLayerTrace = Object.freeze({
  plans: [],
  partnerIntent: [],
  conventionLabels: [],
  planSnapshots: [],
  conflicts: [],
});

function defaultFallbackDecision(context: PlayDecisionContext): PlayDecision {
  const [card] = context.legalCards;
  if (card === undefined) {
    throw new Error('V2 fallback received an empty legal set');
  }
  return {
    card,
    reason: 'V2降级回退：确定性选择合法集第一张',
  };
}

function normalizedWeights(worlds: readonly V2SampledWorld[]): number[] {
  const weights = worlds.map((world) =>
    Number.isFinite(world.weight) && world.weight > 0 ? world.weight : 0,
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return worlds.map(() => 1 / Math.max(1, worlds.length));
  return weights.map((weight) => weight / total);
}

function aggregateCandidate(
  card: CardCode,
  worldValues: readonly number[],
  weights: readonly number[],
  packageConfig: V2DecisionSystemPackage,
): V2CandidateEvaluation {
  const expectedTeamValue = worldValues.reduce(
    (sum, value, index) => sum + value * (weights[index] ?? 0),
    0,
  );
  const sorted = [...worldValues].sort((left, right) => left - right);
  const tailCount = Math.max(
    1,
    Math.min(
      sorted.length,
      Math.ceil(packageConfig.riskProfile.tailAlpha * sorted.length),
    ),
  );
  const tailMean = sorted.slice(0, tailCount).reduce((sum, value) => sum + value, 0) /
    Math.max(1, tailCount);
  const tailLoss = Math.max(0, expectedTeamValue - tailMean);
  const riskAdjustedValue =
    expectedTeamValue - packageConfig.riskProfile.rho * tailLoss;
  return {
    card,
    legal: true,
    planProposals: [],
    expectedTeamValue,
    riskAdjustedValue,
    worldValues,
    risk: {
      tailLoss,
      worstWorldValue: sorted[0] ?? expectedTeamValue,
      eventProbabilities: {},
    },
  };
}

function emptyEvaluation(card: CardCode, expected = 0, adjusted = 0): V2CandidateEvaluation {
  return {
    card,
    legal: true,
    planProposals: [],
    expectedTeamValue: expected,
    riskAdjustedValue: adjusted,
    worldValues: [],
    risk: {
      tailLoss: 0,
      worstWorldValue: expected,
      eventProbabilities: {},
    },
  };
}

function buildPlanLayerBase(
  context: PlayDecisionContext,
  packageConfig: V2DecisionSystemPackage,
): V2PlanLayerBase {
  try {
    const observation = policyObservationFromContext(context);
    return {
      plans: evaluatePlans(observation, packageConfig.parameters),
      partnerIntent: inferPartnerIntent(observation, packageConfig.parameters),
      conventionLabels: detectConventions(
        observation,
        packageConfig.conventions,
        packageConfig.parameters,
      ),
    };
  } catch {
    return { plans: [], partnerIntent: [], conventionLabels: [] };
  }
}

function planSnapshots(
  plans: readonly V2PlanEvaluation[],
): readonly V2PlanStateSnapshot[] {
  return plans
    .filter((plan) => plan.status !== 'CANCELLED')
    .map((plan) => ({
      planId: plan.planId,
      status: plan.status,
      stepId: plan.stepId,
      confidence: plan.confidence,
      proposalCards: [...plan.proposalCards],
      reason: plan.reason,
    }));
}

function planConflicts(
  plans: readonly V2PlanEvaluation[],
  chosenCard?: CardCode,
): readonly V2ConflictFlag[] {
  const active = plans.filter((plan) => plan.status === 'ACTIVE');
  const conflicts: V2ConflictFlag[] = [];
  if (active.length >= 2) {
    const firstCards = new Set<CardCode>();
    for (const plan of active) {
      const first = plan.proposalCards[0];
      if (first !== undefined) firstCards.add(first);
    }
    if (firstCards.size > 1) {
      conflicts.push({
        code: 'PLAN_CONFLICT',
        detail: `同时激活计划：${active.map((plan) => plan.planId).join('|')}；按官方团队效用裁决，同值按确定性提案顺序`,
      });
    }
  }
  for (const plan of active) {
    if (plan.proposalCards.length === 0) {
      conflicts.push({
        code: 'PLAN_LEGALITY_BLOCKED',
        detail: `计划${plan.planId}当前无合法提案；仅记录，不扩大合法集`,
      });
    }
  }
  if (chosenCard !== undefined && active.length > 0) {
    const proposals = activePlanProposals(plans);
    if (proposals.length > 0 && !proposals.includes(chosenCard)) {
      conflicts.push({
        code: 'PLAN_DEVIATION',
        detail: `最终选择${cardLabel(chosenCard)}不在激活计划提案中；搜索效用优先，计划按实际动作刷新`,
      });
    }
  }
  return conflicts;
}

function assemblePlanLayer(
  base: V2PlanLayerBase,
  chosenCard?: CardCode,
): V2PlanLayerTrace {
  return {
    ...base,
    planSnapshots: planSnapshots(base.plans),
    conflicts: planConflicts(base.plans, chosenCard),
  };
}

function assumptionsFor(
  packageConfig: V2DecisionSystemPackage,
  mode: V2SearchMode,
): readonly V2PolicyAssumption[] {
  const planAssumption: V2PolicyAssumption = {
    assumptionId: `PLAN_LIBRARY:${V2_PLAN_LIBRARY_VERSION}`,
    detail: '计划层只提供候选枚举/同值tie-break/rollout提案；不进入J_team，不覆盖官方结算（未校准）',
    heuristic: true,
    calibrated: false,
  };
  const intentAssumption: V2PolicyAssumption = {
    assumptionId: 'PARTNER_INTENT_PUBLIC',
    detail: '同伴意图仅由公开亮牌/出牌与包内约定更新，不读取隐藏手牌（未校准）',
    heuristic: true,
    calibrated: false,
  };
  const conventionAssumption: V2PolicyAssumption = {
    assumptionId: 'CONVENTION_LABELS_EXPLANATORY',
    detail: '约定标签仅作解释/行为模型，不产生分值、不硬锁动作（未校准）',
    heuristic: true,
    calibrated: false,
  };
  if (mode === 'EXACT_ENDGAME') {
    return [
      {
        assumptionId: 'V2_EXACT_ENDGAME',
        detail: 'P1/P2残局精确团队效用搜索；参数与状态价值均标记heuristic=true, calibrated=false',
        heuristic: true,
        calibrated: false,
      },
      planAssumption,
      intentAssumption,
      conventionAssumption,
    ];
  }
  if (mode === 'BOUNDED_SEARCH' || mode === 'ROLLOUT') {
    return [
      {
        assumptionId: `PARTNER_MODEL:${packageConfig.partnerModel}`,
        detail: '搭档/己方后续节点使用同包公开信息启发式策略分布（未校准）',
        heuristic: true,
        calibrated: false,
      },
      {
        assumptionId: `OPPONENT_MODEL:${packageConfig.opponentModel}`,
        detail: '对手节点使用MIXED_BASELINE公开信息近似策略分布（未校准）',
        heuristic: true,
        calibrated: false,
      },
      {
        assumptionId: 'STATE_VALUE_HEURISTIC',
        detail: '未到官方盘终的叶节点使用未校准StateValue，不冒充正式ΔUtility',
        heuristic: true,
        calibrated: false,
      },
      planAssumption,
      intentAssumption,
      conventionAssumption,
    ];
  }
  return [{
    assumptionId: 'FALLBACK_BASELINE',
    detail: '整决策确定性回退冻结V1.5.1基线；不混用V2搜索值与基线启发式',
    heuristic: true,
    calibrated: false,
  }];
}

function buildTrace(
  context: PlayDecisionContext,
  packageConfig: V2DecisionSystemPackage,
  reason: string,
  cards: readonly CardCode[],
  candidates: readonly V2CandidateEvaluation[],
  chosen: V2CandidateEvaluation,
  search: V2SearchTrace,
  degradedMode?: string,
  planLayer: V2PlanLayerTrace = EMPTY_PLAN_LAYER,
): V2PlayDecisionTrace {
  const baseReason = degradedMode === undefined ? reason : `${reason}；降级=${degradedMode}`;
  return {
    packageId: packageConfig.systemId,
    packageVersion: packageConfig.version,
    packageHash: packageConfig.hash,
    ruleEngineVersion: V2_RULE_ENGINE_VERSION,
    legalCards: [...cards],
    chosenCard: chosen.card,
    reason: baseReason,
    plans: [...planLayer.planSnapshots],
    partnerIntent: [...planLayer.partnerIntent],
    candidates: [...candidates],
    chosenEvaluation: chosen,
    conventionLabels: [...planLayer.conventionLabels],
    conflicts: [...planLayer.conflicts],
    strategyAssumptions: assumptionsFor(packageConfig, search.mode),
    search: {
      ...search,
      ...(degradedMode === undefined ? {} : { degradedMode }),
    },
    actingSeat: context.seat,
  };
}

function fallbackResult(
  context: PlayDecisionContext,
  packageConfig: V2DecisionSystemPackage,
  degradedMode: string,
  options: V2DecisionOptions,
  sampled?: { readonly worlds: V2WorldSampleResult; readonly simulations: number },
): V2DecisionResult {
  const fallback = options.fallback ?? defaultFallbackDecision;
  const decision = fallback(context);
  assertDecisionIsLegal(decision, context.legalCards);
  const evaluation = emptyEvaluation(decision.card);
  const sampledLowSample = sampled === undefined
    ? false
    : sampled.worlds.lowSample ||
      sampled.worlds.worlds.some((world) => !world.consistent) ||
      sampled.worlds.worlds.length < packageConfig.searchConfig.lowSampleWorldsThreshold;
  const search: V2SearchTrace = {
    mode: 'FALLBACK',
    worlds: sampled?.worlds.worlds.length ?? 0,
    depthTricks: 0,
    simulations: sampled?.simulations ?? 0,
    lowSample: sampledLowSample,
    heuristic: true,
    calibrated: false,
  };
  const planLayer = assemblePlanLayer(
    buildPlanLayerBase(context, packageConfig),
    decision.card,
  );
  const trace = buildTrace(
    context,
    packageConfig,
    decision.reason,
    context.legalCards,
    [evaluation],
    evaluation,
    search,
    degradedMode,
    planLayer,
  );
  return { decision, trace };
}

function assertUnique(values: readonly CardCode[], label: string): void {
  if (new Set(values).size !== values.length) {
    throw new Error(`${label} contains duplicate cards`);
  }
}

function validateDecisionContext(context: PlayDecisionContext): void {
  if (context.legalCards.length === 0) {
    throw new Error('Cannot choose from an empty legal set');
  }
  assertUnique(context.hand, 'Hand');
  assertUnique(context.legalCards, 'Legal card set');
  const owned = new Set(context.hand);
  if (context.legalCards.some((card) => !owned.has(card))) {
    throw new Error('Legal card set contains a card not held by the acting seat');
  }
}

type BoundedWorldCollection =
  | {
      readonly ok: true;
      readonly valuesByCard: ReadonlyMap<CardCode, readonly number[]>;
      readonly simulations: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'BUDGET_EXCEEDED' | 'SETUP_FAILED';
      readonly simulations: number;
    };

function collectBoundedValues(
  context: PlayDecisionContext,
  sampled: V2WorldSampleResult,
  packageConfig: V2DecisionSystemPackage,
  mode: V2BoundedSearchMode,
): BoundedWorldCollection {
  const rootTeam = teamForSeat(context.seat);
  const valuesByCard = new Map<CardCode, number[]>(
    context.legalCards.map((card) => [card, []]),
  );
  let simulations = 0;
  for (const world of sampled.worlds) {
    let state: DealSimState;
    try {
      state = createDealSimState(context, world.hands);
    } catch {
      return { ok: false, reason: 'SETUP_FAILED', simulations };
    }
    const result = searchBoundedWorld(state, context.legalCards, {
      rootTeam,
      parameters: packageConfig.parameters,
      mode,
      depthPlies: packageConfig.searchConfig.boundedDepthPlies,
      maxStates: mode === 'BOUNDED_SEARCH'
        ? packageConfig.searchConfig.boundedMaxStatesPerWorld
        : packageConfig.searchConfig.rolloutMaxStatesPerWorld,
      rolloutMaxPlies: packageConfig.searchConfig.rolloutMaxPlies,
      partnerModel: packageConfig.partnerModel,
      opponentModel: packageConfig.opponentModel,
    });
    simulations += result.simulations;
    if (!result.ok) {
      return { ok: false, reason: result.reason, simulations };
    }
    for (const card of context.legalCards) {
      const value = result.valuesByCard.get(card);
      if (value === undefined) {
        return { ok: false, reason: 'SETUP_FAILED', simulations };
      }
      valuesByCard.get(card)!.push(value);
    }
  }
  return { ok: true, valuesByCard, simulations };
}

/**
 * V2 P3 decision entry point:
 * - unique legal card: direct execution without search/signal semantics;
 * - endgame threshold: exact team-utility minimax over sampled worlds;
 * - midgame: deterministic policy-guided bounded search over sampled worlds,
 *   degrading to rollout-only then to the injected baseline on deterministic
 *   budgets/errors;
 * - plan/intent/convention layers are public, reconstructible and only order
 *   candidates or explain; they never add a score.
 */
export function choosePlayV2WithTrace(
  context: PlayDecisionContext,
  options: V2DecisionOptions = {},
): V2DecisionResult {
  const packageConfig = options.package ?? DEFAULT_V2_PACKAGE;
  validateDecisionContext(context);

  if (context.legalCards.length === 1) {
    const card = context.legalCards[0] as CardCode;
    const decision: PlayDecision = {
      card,
      reason: 'V2唯一合法牌：直接执行（不进入搜索、不产生信号语义）',
    };
    const evaluation = emptyEvaluation(card);
    const trace = buildTrace(
      context,
      packageConfig,
      decision.reason,
      context.legalCards,
      [evaluation],
      evaluation,
      {
        mode: 'FALLBACK',
        worlds: 0,
        depthTricks: 0,
        simulations: 0,
        lowSample: false,
        heuristic: true,
        calibrated: false,
      },
      'UNIQUE_LEGAL',
    );
    return { decision, trace };
  }

  try {
    const sampleCount = Math.max(
      1,
      Math.floor(options.worlds ?? packageConfig.searchConfig.worlds),
    );
    const sampled = sampleV2DecisionWorlds(
      context,
      packageConfig.parameters,
      sampleCount,
    );
    const lowSample = sampled.lowSample ||
      sampled.worlds.some((world) => !world.consistent) ||
      sampled.worlds.length < packageConfig.searchConfig.lowSampleWorldsThreshold;
    const worldValuesByCard = new Map<CardCode, number[]>(
      context.legalCards.map((card) => [card, []]),
    );
    let simulations = 0;
    let searchMode: V2SearchMode;
    let degradedMode: string | undefined;

    if (context.hand.length <= packageConfig.searchConfig.exactMaxHandCards) {
      const rootTeam = teamForSeat(context.seat);
      for (const world of sampled.worlds) {
        let state: DealSimState;
        try {
          state = createDealSimState(context, world.hands);
        } catch {
          return fallbackResult(
            context,
            packageConfig,
            'SIMULATION_SETUP_FAILED',
            options,
            { worlds: sampled, simulations },
          );
        }
        const result = searchExactWorld(state, context.legalCards, {
          rootTeam,
          parameters: packageConfig.parameters,
          maxStates: packageConfig.searchConfig.maxSearchStates,
        });
        simulations += result.simulations;
        if (!result.ok) {
          return fallbackResult(
            context,
            packageConfig,
            `EXACT_FALLBACK:${result.reason}`,
            options,
            { worlds: sampled, simulations },
          );
        }
        for (const card of context.legalCards) {
          const value = result.valuesByCard.get(card);
          if (value === undefined) {
            return fallbackResult(
              context,
              packageConfig,
              'EXACT_RESULT_MISSING',
              options,
              { worlds: sampled, simulations },
            );
          }
          worldValuesByCard.get(card)!.push(value);
        }
      }
      searchMode = 'EXACT_ENDGAME';
    } else {
      let collected = collectBoundedValues(
        context,
        sampled,
        packageConfig,
        'BOUNDED_SEARCH',
      );
      let usedMode: V2BoundedSearchMode = 'BOUNDED_SEARCH';
      if (!collected.ok && collected.reason === 'BUDGET_EXCEEDED') {
        collected = collectBoundedValues(context, sampled, packageConfig, 'ROLLOUT');
        usedMode = 'ROLLOUT';
        if (collected.ok) degradedMode = 'BOUNDED_FALLBACK:ROLLOUT';
      }
      if (!collected.ok) {
        if (collected.reason === 'SETUP_FAILED') {
          return fallbackResult(
            context,
            packageConfig,
            'SIMULATION_SETUP_FAILED',
            options,
            { worlds: sampled, simulations: collected.simulations },
          );
        }
        const fallbackMode = usedMode === 'BOUNDED_SEARCH' ? 'BOUNDED' : 'ROLLOUT';
        return fallbackResult(
          context,
          packageConfig,
          `${fallbackMode}_FALLBACK:BUDGET_EXCEEDED`,
          options,
          { worlds: sampled, simulations: collected.simulations },
        );
      }
      simulations = collected.simulations;
      for (const card of context.legalCards) {
        const values = collected.valuesByCard.get(card) ?? [];
        worldValuesByCard.set(card, [...values]);
      }
      searchMode = usedMode;
    }

    const planBase = buildPlanLayerBase(context, packageConfig);
    const activePlans = planBase.plans.filter((plan) => plan.status === 'ACTIVE');
    const proposalOrder = orderedPlanProposals(planBase.plans);
    const proposalRank = (card: CardCode): number => {
      const index = proposalOrder.indexOf(card);
      return index === -1 ? Number.MAX_SAFE_INTEGER : index;
    };
    const weights = normalizedWeights(sampled.worlds);
    const evaluations = context.legalCards.map((card) => {
      const base = aggregateCandidate(
        card,
        worldValuesByCard.get(card) ?? [],
        weights,
        packageConfig,
      );
      const planProposals = activePlans
        .filter((plan) => plan.proposalCards.includes(card))
        .map((plan) => plan.planId);
      return { ...base, planProposals };
    });
    let chosen = evaluations[0] as V2CandidateEvaluation;
    for (const candidate of evaluations.slice(1)) {
      const difference = candidate.riskAdjustedValue - chosen.riskAdjustedValue;
      if (difference > packageConfig.searchConfig.tieEpsilon) {
        chosen = candidate;
      } else if (
        Math.abs(difference) <= packageConfig.searchConfig.tieEpsilon &&
        proposalRank(candidate.card) < proposalRank(chosen.card)
      ) {
        chosen = candidate;
      }
    }

    const chosenExpected = chosen.expectedTeamValue.toFixed(3);
    const chosenAdjusted = chosen.riskAdjustedValue.toFixed(3);
    const modeLabel = searchMode === 'EXACT_ENDGAME'
      ? 'V2团队效用精确残局'
      : searchMode === 'BOUNDED_SEARCH'
        ? 'V2团队效用有界搜索'
        : 'V2团队效用策略rollout';
    const reason = [
      `${modeLabel}：选择${cardLabel(chosen.card)}`,
      `期望终局效用=${chosenExpected}，风险调整=${chosenAdjusted}`,
      `世界=${sampled.worlds.length}，模拟=${simulations}`,
      `heuristic=true，calibrated=false`,
    ].join('；');

    const decision: PlayDecision = { card: chosen.card, reason };
    assertDecisionIsLegal(decision, context.legalCards);
    const remainingHandCounts = context.handCounts === undefined
      ? [context.hand.length]
      : Object.values(context.handCounts);
    const depthTricks = searchMode === 'EXACT_ENDGAME'
      ? Math.max(...remainingHandCounts)
      : searchMode === 'BOUNDED_SEARCH'
        ? Math.max(1, Math.ceil(packageConfig.searchConfig.boundedDepthPlies / 4))
        : 0;
    const search: V2SearchTrace = {
      mode: searchMode,
      worlds: sampled.worlds.length,
      depthTricks,
      simulations,
      lowSample,
      heuristic: true,
      calibrated: false,
    };
    const trace = buildTrace(
      context,
      packageConfig,
      reason,
      context.legalCards,
      evaluations,
      chosen,
      search,
      degradedMode,
      assemblePlanLayer(planBase, chosen.card),
    );
    return { decision, trace };
  } catch {
    return fallbackResult(
      context,
      packageConfig,
      'DEGRADED_BASELINE',
      options,
    );
  }
}
