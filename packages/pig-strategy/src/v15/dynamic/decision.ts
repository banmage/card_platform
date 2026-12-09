import {
  PIG,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  type CardCode,
  type PlayDecisionContext,
  type Suit,
} from '@card-platform/pig-domain';
import { knownPlayedSet } from '../evaluate';
import {
  DYNAMIC_LIGHTING_WEIGHT,
  DYNAMIC_SCORE,
} from '../constants';
import { analyzeHand } from './handAnalyzer';
import { buildEvidenceLog } from './evidence';
import { sampleWorlds, type WorldSamplingOptions } from './worldSampler';
import { estimateProbabilities } from './probability';
import type {
  CandidateCardFeature,
  CandidateOutcome,
  DynamicDecisionBias,
  DynamicPlayAnalysis,
  ExitSafetyClass,
  HandFeatures,
  SafetyBasis,
} from './types';

const KEY_CARDS = new Set<CardCode>([PIG, SHEEP, TRANSFORMER]);

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function indexWithinTrick(context: PlayDecisionContext): number {
  return context.currentTrick.length;
}

function medianRemainingRank(profile: HandFeatures['suitProfiles'][Suit]): number {
  const remaining = profile.remainingRanksDesc;
  return remaining[Math.floor((remaining.length - 1) / 2)] ?? 2;
}

function currentWinningRank(context: PlayDecisionContext): number {
  if (context.currentTrick.length === 0) return 0;
  const leadSuit = cardSuit(context.currentTrick[0]!.card);
  return Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === leadSuit)
      .map((play) => cardRank(play.card)),
  );
}

function classifySafety(
  context: PlayDecisionContext,
  features: HandFeatures,
  card: CardCode,
): { exitSafetyClass: ExitSafetyClass; safetyBasis: SafetyBasis; notes: string[] } {
  const leading = context.currentTrick.length === 0;
  const profile = features.suitProfiles[cardSuit(card)];
  const rank = cardRank(card);

  if (leading) {
    const median = medianRemainingRank(profile);
    if (rank <= median && profile.relativeLowCount > 0) {
      return {
        exitSafetyClass: 'SOFT_SAFE',
        safetyBasis: 'LEAD_PROBABILISTIC',
        notes: ['领出相对低牌：大概率不接负分，但仍需结合对手缺门'],
      };
    }
    return {
      exitSafetyClass: 'HIGH_RISK',
      safetyBasis: 'UNKNOWN',
      notes: ['领出中高牌可能被迫接手负分'],
    };
  }

  const leadSuit = cardSuit(context.currentTrick[0]!.card);
  if (cardSuit(card) !== leadSuit) {
    return {
      exitSafetyClass: 'HARD_SAFE',
      safetyBasis: 'DISCARD_CANNOT_WIN',
      notes: ['垫牌不能赢墩，硬安全'],
    };
  }
  if (rank < currentWinningRank(context)) {
    return {
      exitSafetyClass: 'HARD_SAFE',
      safetyBasis: 'FOLLOW_BELOW_CURRENT_WINNER',
      notes: ['跟牌低于当前赢牌，硬安全'],
    };
  }
  return {
    exitSafetyClass: 'HIGH_RISK',
    safetyBasis: 'UNKNOWN',
    notes: ['跟牌高于当前赢牌，可能接手该墩'],
  };
}

function keyCardRisk(card: CardCode, features: HandFeatures): number {
  if (card === PIG) {
    return clamp01(features.keyCardFeatures.heldStructure.PIG_SQ?.nestPigRisk ?? 0);
  }
  if (card === SHEEP) return 0.6;
  if (card === TRANSFORMER) return 0.5;
  return 0;
}

function buildCandidateFeature(
  context: PlayDecisionContext,
  features: HandFeatures,
  card: CardCode,
): CandidateCardFeature {
  const profile = features.suitProfiles[cardSuit(card)];
  const safety = classifySafety(context, features, card);
  const rank = cardRank(card);
  const isTop = profile.isCurrentTopOutstanding && rank === profile.myHighestRank;
  const isSecond = profile.isCurrentSecondOutstanding && rank === profile.mySecondHighestRank;
  const controlLoss = isTop ? 1 : isSecond ? 0.5 : 0;

  const isExit = (profile.escapeFeatures?.structuralLowCandidates ?? []).includes(card);
  const routeFlexibilityImpact = clamp(
    (isExit ? 0.5 : 0) +
      (safety.exitSafetyClass === 'HARD_SAFE' ? 0.3 : 0) -
      controlLoss * 0.8,
    -1,
    1,
  );

  return {
    card,
    suitProfile: profile,
    exitSafetyClass: safety.exitSafetyClass,
    safetyBasis: safety.safetyBasis,
    riskNotes: [...safety.notes, ...(profile.escapeFeatures?.riskNotes ?? [])],
    routeFlexibilityImpact,
    controlLoss,
    keyCardRisk: keyCardRisk(card, features),
  };
}

/** Build candidate features only; never sorts or selects a final card. */
export function buildCandidateFeatures(
  context: PlayDecisionContext,
  features: HandFeatures,
): CandidateCardFeature[] {
  const legal = new Set(context.legalCards);
  return features.myHand
    .filter((card) => legal.has(card))
    .map((card) => buildCandidateFeature(context, features, card));
}

/**
 * Convert structural candidate features into a small additive bias. This is a
 * decision-layer feature, not part of the pure hand analyser. The bias is
 * deliberately bounded so it can only break near-ties, never override a hard
 * rule or a large task score.
 */
export function dynamicBiasForCandidate(
  candidate: CandidateCardFeature,
  features: HandFeatures,
): DynamicDecisionBias {
  let score = 0;
  const reasons: string[] = [];

  switch (candidate.exitSafetyClass) {
    case 'HARD_SAFE':
      score += DYNAMIC_SCORE.HARD_SAFE;
      reasons.push(`动态：${candidate.riskNotes[0] ?? '硬安全脱手'}`);
      break;
    case 'SOFT_SAFE':
      score += DYNAMIC_SCORE.SOFT_SAFE;
      reasons.push('动态：低牌脱手为软安全');
      break;
    case 'HIGH_RISK':
      score += DYNAMIC_SCORE.HIGH_RISK * (0.5 + features.trapFeatures.trapDanger);
      reasons.push('动态：高牌脱手存在接手风险');
      break;
  }

  if (candidate.controlLoss > 0 && features.controlScore >= 40) {
    score += DYNAMIC_SCORE.CONTROL_LOSS * candidate.controlLoss;
    reasons.push(`动态：损失${candidate.controlLoss >= 1 ? '顶张' : '次顶张'}控制`);
  }

  if (candidate.keyCardRisk > 0) {
    score += DYNAMIC_SCORE.KEY_CARD_RISK * candidate.keyCardRisk;
    reasons.push('动态：关键牌风险偏高');
  }

  score += DYNAMIC_SCORE.ROUTE_FLEX * candidate.routeFlexibilityImpact;
  score += DYNAMIC_SCORE.TRAP_DANGER * (0.5 - features.trapFeatures.trapDanger);
  score = clamp(score, DYNAMIC_SCORE.MIN, DYNAMIC_SCORE.MAX);

  return { score, reasons };
}

/**
 * Attach expected outcomes from the sampled distribution. Phase 1 keeps this
 * coarse; it exists so the decision layer has one consistent outcome shape.
 */
export function candidateOutcomes(
  context: PlayDecisionContext,
  features: HandFeatures,
  candidates: readonly CandidateCardFeature[],
  analysis: DynamicPlayAnalysis,
): CandidateOutcome[] {
  const teammateWin = analysis.probabilities.pTeammateFullHearts.value;
  return candidates.map((candidate) => {
    const risk = candidate.exitSafetyClass === 'HIGH_RISK' ? 0.65 : 0.2;
    return {
      card: candidate.card,
      winProbability:
        candidate.safetyBasis === 'FOLLOW_BELOW_CURRENT_WINNER'
          ? 0
          : candidate.exitSafetyClass === 'SOFT_SAFE'
            ? 0.2
            : risk,
      partnerWinProbability: 0.5 + 0.3 * teammateWin,
      expectedTeamTrickValue: 0,
      expectedSelfNegativeValue: -(candidate.keyCardRisk + candidate.controlLoss) * 10,
      forcedNegativeCaptureProbability: clamp01(risk * features.trapFeatures.trapDanger),
      sampleCount: analysis.worlds.length,
    };
  });
}

export interface AnalyzeDynamicOptions extends WorldSamplingOptions {
  readonly includeWorlds?: boolean;
}

/**
 * Full Phase-1 pipeline: public state -> evidence -> weighted worlds ->
 * features/probabilities -> candidate features. Pure and deterministic.
 */
export function analyzeDynamicPlay(
  context: PlayDecisionContext,
  options: AnalyzeDynamicOptions = {},
): DynamicPlayAnalysis {
  const features = analyzeHand(context);
  const evidence = buildEvidenceLog(context);
  const worlds = options.includeWorlds === false
    ? []
    : sampleWorlds(context, evidence, options);
  const probabilities = estimateProbabilities(context, features, worlds);
  const candidates = buildCandidateFeatures(context, features);

  return {
    features,
    evidence,
    worlds,
    probabilities,
    candidates,
    knownCards: knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    trickIndex: indexWithinTrick(context),
  };
}

/**
 * Small lighting bias built from the same hand analyser. It only nudges
 * borderline lighting candidates; the grading, posture gates and product caps
 * remain authoritative.
 */
export function dynamicLightingBias(
  card: CardCode,
  features: HandFeatures,
): number {
  const control = features.controlScore / 100;
  if (card === PIG) {
    return DYNAMIC_LIGHTING_WEIGHT * (features.keyCardFeatures.heldStructure.PIG_SQ?.nestPigRisk ?? 0);
  }
  if (card === SHEEP) {
    return -DYNAMIC_LIGHTING_WEIGHT * control;
  }
  if (card === TRANSFORMER) {
    return DYNAMIC_LIGHTING_WEIGHT * (1 - control);
  }
  if (!KEY_CARDS.has(card)) {
    return DYNAMIC_LIGHTING_WEIGHT *
      (features.fullRedStructure.label === 'strong-structure'
        ? 1
        : features.fullRedStructure.label === 'medium-structure'
          ? 0.4
          : 0);
  }
  return 0;
}
