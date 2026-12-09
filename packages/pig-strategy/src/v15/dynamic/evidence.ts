import {
  cardRank,
  cardSuit,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import { observedPlays } from '../evaluate';
import { observedVoids } from './handAnalyzer';
import type {
  ActionKind,
  ConventionEvidence,
  EvidenceItem,
  EvidenceLog,
  ObservedAction,
  SampledWorld,
} from './types';

/**
 * Phase-1 evidence layer.
 *
 * HARD evidence is derived only from public facts: observed voids, played
 * cards, captures and revealed lights. SOFT evidence is kept as an action log
 * and enters the decision only through world weights. CONVENTION evidence is
 * logged with an explicit reliability and never scored until it reaches the
 * document's 0.5 gate.
 */

const SUITS: readonly Suit[] = ['♠', '♥', '♦', '♣'];

export type PlayerType = 'SAME_STRATEGY_AI' | 'HUMAN' | 'UNKNOWN';

export interface BehaviorModel {
  readonly playerType: PlayerType;
  /** Softmax temperature. Higher values flatten the action distribution. */
  readonly temperature: number;
  /** Probability of following with a relatively low card when possible. */
  readonly followLowBias: number;
  /** Lower bound that prevents over-confident evidence. */
  readonly likelihoodFloor: number;
}

export interface ConventionDef {
  readonly conventionId: string;
  readonly name: string;
  readonly inferredContent: string;
  readonly prior: number;
  readonly reliability: { readonly alpha: number; readonly beta: number };
  readonly applicablePlayerTypes: readonly PlayerType[];
}

export const DEFAULT_BEHAVIOR_MODEL: BehaviorModel = {
  playerType: 'UNKNOWN',
  temperature: 20,
  followLowBias: 0.55,
  likelihoodFloor: 0.05,
};

const DEFAULT_CONVENTIONS: readonly ConventionDef[] = [
  {
    conventionId: 'partner-low-exit',
    name: '同伴低牌脱手约定',
    inferredContent: '同伴在该花色上以低牌作为脱手，暗示保留高牌控制',
    prior: 0.2,
    /*
     * Deliberately below the 0.5 gate. Phase 1 only records the observation;
     * it must not become a hidden deterministic read of a partner's hand.
     */
    reliability: { alpha: 2, beta: 3 },
    applicablePlayerTypes: ['SAME_STRATEGY_AI', 'UNKNOWN'],
  },
];

export function conventionReliability(def: ConventionDef): number {
  const { alpha, beta } = def.reliability;
  if (alpha + beta <= 0) return 0;
  return alpha / (alpha + beta);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function teammateOf(seat: Seat): Seat {
  switch (seat) {
    case 'S':
      return 'N';
    case 'N':
      return 'S';
    case 'E':
      return 'W';
    case 'W':
      return 'E';
  }
}

function actionKindAt(trick: readonly { seat: Seat; card: CardCode }[], index: number): ActionKind {
  if (index === 0) return 'LEAD';
  const leadSuit = cardSuit(trick[0]!.card);
  return cardSuit(trick[index]!.card) === leadSuit ? 'FOLLOW' : 'DISCARD';
}

/** Reconstruct the public action sequence from the available observation. */
export function buildObservedActions(context: PlayDecisionContext): ObservedAction[] {
  const plays = observedPlays(context);
  const actions: ObservedAction[] = [];

  for (let start = 0; start < plays.length; start += 4) {
    const trick = plays.slice(start, start + 4);
    const trickIndex = start / 4;
    const leadSuit = cardSuit(trick[0]!.card);
    trick.forEach((play, index) => {
      actions.push({
        actionId: `trick-${trickIndex}-${play.seat}-${play.card}`,
        trickIndex,
        playerId: play.seat,
        card: play.card,
        leadSuit,
        actionKind: actionKindAt(trick, index),
        trick: trick.map((entry) => ({ seat: entry.seat, card: entry.card })),
        scoreContext: context,
      });
    });
  }

  return actions;
}

function buildHardVoidItems(
  context: PlayDecisionContext,
  voids: Readonly<Record<Suit, ReadonlySet<Seat>>>,
): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  for (const suit of SUITS) {
    for (const seat of voids[suit]) {
      items.push({
        evidenceId: `void-${suit}-${seat}`,
        level: 'HARD',
        sourceAction: null,
        claim: `座位${seat}已公开示缺${suit}`,
        prior: 1,
        likelihoodModel: 'rule.observed-void',
        revocable: false,
        revokeCondition: '硬事实，不可撤销',
      });
    }
  }
  void context;
  return items;
}

function detectConventions(
  context: PlayDecisionContext,
  actions: readonly ObservedAction[],
): ConventionEvidence[] {
  const sheepLighter = (context.revealedLights ?? []).find(
    (light) => light.card === context.litCards.find((card) => cardSuit(card) === '♦'),
  )?.seat;
  if (sheepLighter === undefined) return [];

  const partner = teammateOf(sheepLighter);
  const lowExit = actions.find(
    (action) =>
      action.playerId === partner &&
      action.actionKind === 'LEAD' &&
      cardRank(action.card) <= 8,
  );
  if (lowExit === undefined) return [];

  const def = DEFAULT_CONVENTIONS[0]!;
  return [{
    conventionId: def.conventionId,
    name: def.name,
    inferredContent: def.inferredContent,
    reliability: conventionReliability(def),
    sourceAction: lowExit,
    claim: `${partner}以${lowExit.card}低牌领出，记录约定候选`,
  }];
}

/**
 * Build the evidence log from public state. No hidden hand is accepted by this
 * function; `PlayDecisionContext` already only exposes the acting seat's hand.
 */
export function buildEvidenceLog(context: PlayDecisionContext): EvidenceLog {
  const voids = observedVoids(context);
  const actions = buildObservedActions(context);
  const conventions = detectConventions(context, actions);
  const items = [
    ...buildHardVoidItems(context, voids),
    ...conventions.map((convention): EvidenceItem => ({
      evidenceId: `convention-${convention.conventionId}-${convention.sourceAction.actionId}`,
      level: 'CONVENTION',
      sourceAction: convention.sourceAction,
      claim: convention.claim,
      prior: 0.2,
      likelihoodModel: 'convention.partner-low-exit',
      revocable: true,
      revokeCondition: '后续出现相反硬事实或同一花色更高牌',
      explanationSetId: convention.conventionId,
    })),
  ];

  return {
    items,
    hardVoids: voids,
    softActions: actions,
    conventions,
    version: actions.length + items.length,
  };
}

function softLikelihood(
  action: ObservedAction,
  world: SampledWorld,
  model: BehaviorModel,
): number {
  const hand = world.hands[action.playerId] ?? [];
  const sameSuit = hand.filter((card) => cardSuit(card) === action.leadSuit);
  const rank = cardRank(action.card);
  const relativelyLow =
    sameSuit.length > 0
      ? sameSuit.filter((card) => cardRank(card) < rank).length >= sameSuit.length / 2
      : rank <= 8;

  let likelihood = 1;
  switch (action.actionKind) {
    case 'FOLLOW':
      likelihood = relativelyLow
        ? 0.35 + model.followLowBias
        : 0.4;
      break;
    case 'DISCARD':
      likelihood = relativelyLow ? 0.6 : 0.35;
      break;
    case 'LEAD':
      likelihood = relativelyLow ? 0.55 : 0.4;
      break;
  }
  return clamp(likelihood, model.likelihoodFloor, 1);
}

function hardContradiction(
  world: SampledWorld,
  evidence: EvidenceLog,
): boolean {
  for (const suit of SUITS) {
    for (const seat of evidence.hardVoids[suit]) {
      if ((world.hands[seat] ?? []).some((card) => cardSuit(card) === suit)) {
        return true;
      }
    }
  }
  return false;
}

export interface WeightedWorldResult {
  readonly world: SampledWorld;
  readonly hardConsistent: boolean;
  readonly likelihoodWeight: number;
  readonly logLikelihoodWeight: number;
}

/**
 * Apply HARD contradictions and SOFT/CONVENTION likelihoods to one sampled
 * world. Convention evidence below the reliability gate is intentionally
 * ignored, matching T-29.
 */
export function weightWorld(
  world: SampledWorld,
  evidence: EvidenceLog,
  model: BehaviorModel = DEFAULT_BEHAVIOR_MODEL,
): WeightedWorldResult {
  if (hardContradiction(world, evidence)) {
    return {
      world,
      hardConsistent: false,
      likelihoodWeight: 0,
      logLikelihoodWeight: Number.NEGATIVE_INFINITY,
    };
  }

  let logWeight = 0;
  for (const item of evidence.items) {
    if (item.level === 'SOFT') {
      if (item.sourceAction === null) continue;
      logWeight += Math.log(softLikelihood(item.sourceAction, world, model));
      continue;
    }
    if (item.level === 'CONVENTION') {
      if (item.sourceAction === null) continue;
      const convention = evidence.conventions.find(
        (entry) => entry.conventionId === item.explanationSetId,
      );
      if (convention === undefined || convention.reliability < 0.5) continue;
      logWeight += Math.log(softLikelihood(item.sourceAction, world, model));
    }
  }

  return {
    world,
    hardConsistent: true,
    likelihoodWeight: Number.isFinite(logWeight) ? Math.exp(logWeight) : 0,
    logLikelihoodWeight: logWeight,
  };
}

/** Per-seat hard contradiction count, used by the decision layer diagnostics. */
export function seatContradictions(
  world: SampledWorld,
  evidence: EvidenceLog,
): Record<Seat, number> {
  const result = { S: 0, E: 0, N: 0, W: 0 } as Record<Seat, number>;
  for (const suit of SUITS) {
    for (const seat of evidence.hardVoids[suit]) {
      if ((world.hands[seat] ?? []).some((card) => cardSuit(card) === suit)) {
        result[seat] += 1;
      }
    }
  }
  return result;
}

export { DEFAULT_CONVENTIONS, teammateOf };
