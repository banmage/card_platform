import {
  assertDecisionIsLegal,
  cardLabel,
  teamForSeat,
  type CardCode,
  type PlayDecision,
  type PlayDecisionContext,
} from '@card-platform/pig-domain';
import { searchBoundedWorld, type V2BoundedSearchMode } from './bounded';
import { searchExactWorld } from './exact';
import {
  DEFAULT_V2_PACKAGE,
  type V2DecisionSystemPackage,
} from './package';
import { createDealSimState, type DealSimState } from './simulation';
import {
  sampleV2DecisionWorlds,
  type V2SampledWorld,
  type V2WorldSampleResult,
} from './world';
import type {
  V2CandidateEvaluation,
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

function assumptionsFor(
  packageConfig: V2DecisionSystemPackage,
  mode: V2SearchMode,
): readonly V2PolicyAssumption[] {
  if (mode === 'EXACT_ENDGAME') {
    return [{
      assumptionId: 'V2_EXACT_ENDGAME',
      detail: 'P1/P2残局精确团队效用搜索；参数与状态价值均标记heuristic=true, calibrated=false',
      heuristic: true,
      calibrated: false,
    }];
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
    plans: [],
    partnerIntent: [],
    candidates: [...candidates],
    chosenEvaluation: chosen,
    conventionLabels: packageConfig.conventions.map((convention) => ({
      conventionId: convention.conventionId,
      version: convention.version,
      status: 'IDLE',
    })),
    conflicts: [],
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
  const trace = buildTrace(
    context,
    packageConfig,
    decision.reason,
    context.legalCards,
    [evaluation],
    evaluation,
    search,
    degradedMode,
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
 * V2 P2 decision entry point:
 * - unique legal card: direct execution without search/signal semantics;
 * - endgame threshold: exact team-utility minimax over sampled worlds;
 * - midgame: deterministic policy-guided bounded search over sampled worlds,
 *   degrading to rollout-only then to the injected baseline on deterministic
 *   budgets/errors.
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

    const weights = normalizedWeights(sampled.worlds);
    const evaluations = context.legalCards.map((card) =>
      aggregateCandidate(card, worldValuesByCard.get(card) ?? [], weights, packageConfig),
    );
    let chosen = evaluations[0] as V2CandidateEvaluation;
    for (const candidate of evaluations.slice(1)) {
      if (
        candidate.riskAdjustedValue >
        chosen.riskAdjustedValue + packageConfig.searchConfig.tieEpsilon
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
