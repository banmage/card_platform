import {
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
} from '@card-platform/pig-domain';
import { knownPlayedSet, projectTrickWinner } from '../evaluate';
import { canSweepHearts, clamp01 } from './handAnalyzer';
import { estimateFinalSheepShares } from './sheepProbability';
import type {
  HandFeatures,
  ProbabilityEstimate,
  ProbabilitySnapshot,
  WeightedWorld,
} from './types';
import { DYNAMIC_MODEL_VERSION } from './types';

/**
 * Phase-1 probability inference.
 *
 * These estimates are structural and intentionally conservative: they aggregate
 * sampled worlds and public facts, never hidden hands. They are marked SOFT so
 * the decision layer cannot use them as a hard attack bonus.
 */

const KEY_CARDS = [PIG, SHEEP, TRANSFORMER] as const;

function estimate(values: readonly number[], weights: readonly number[]): ProbabilityEstimate {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) {
    return {
      value: 0,
      sampleCount: values.length,
      ci95: [0, 0],
      quality: 'SOFT',
      modelVersion: DYNAMIC_MODEL_VERSION,
    };
  }
  let mean = 0;
  for (let index = 0; index < values.length; index += 1) {
    mean += values[index]! * weights[index]!;
  }
  mean /= total;

  const variance = values.reduce((sum, value, index) => {
    const delta = value - mean;
    return sum + weights[index]! * delta * delta;
  }, 0) / total;
  const error = 1.96 * Math.sqrt(variance / Math.max(values.length, 1));
  return {
    value: clamp01(mean),
    sampleCount: values.length,
    ci95: [clamp01(mean - error), clamp01(mean + error)],
    quality: 'SOFT',
    modelVersion: DYNAMIC_MODEL_VERSION,
  };
}

function heartsOf(cards: readonly CardCode[]): CardCode[] {
  return cards.filter((card) => cardSuit(card) === '♥');
}

function capturedBy(context: PlayDecisionContext, card: CardCode): Seat | null {
  for (const seat of SEATS) {
    if ((context.capturedCards[seat] ?? []).includes(card)) return seat;
  }
  return null;
}

function seatHearts(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): { hand: CardCode[]; captured: CardCode[] } {
  return {
    hand: heartsOf(world.world.hands[seat] ?? []),
    captured: heartsOf(context.capturedCards[seat] ?? []),
  };
}

function pendingTrickHeartsForSeat(
  context: PlayDecisionContext,
  seat: Seat,
): CardCode[] {
  const hearts = heartsOf(context.currentTrick.map((play) => play.card));
  if (hearts.length === 0) return [];
  const projection = projectTrickWinner(
    context,
    context.currentTrick,
    knownPlayedSet(context.playedCards ?? [], context.capturedCards),
  );
  return projection.winner === seat && projection.probability >= 0.999
    ? hearts
    : [];
}

function canSeatSweepAllHearts(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): boolean {
  const own = seatHearts(context, world, seat);
  const pendingOwn = pendingTrickHeartsForSeat(context, seat);
  const outside: CardCode[] = [];
  for (const other of SEATS) {
    if (other === seat) continue;
    outside.push(...heartsOf(world.world.hands[other] ?? []));
    outside.push(...heartsOf(context.capturedCards[other] ?? []));
  }
  for (const heart of heartsOf(context.currentTrick.map((play) => play.card))) {
    if (!pendingOwn.includes(heart)) outside.push(heart);
  }
  const ownTotal = own.hand.length + own.captured.length + pendingOwn.length;
  if (outside.length === 0) {
    return ownTotal === 13;
  }
  return canSweepHearts(own.hand, outside) &&
    ownTotal + outside.length === 13;
}

function canSeatSlam(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): boolean {
  if (!canSeatSweepAllHearts(context, world, seat)) return false;
  const projection =
    context.currentTrick.length > 0
      ? projectTrickWinner(
          context,
          context.currentTrick,
          knownPlayedSet(context.playedCards ?? [], context.capturedCards),
        )
      : null;
  return KEY_CARDS.every((card) => {
    if ((context.capturedCards[seat] ?? []).includes(card)) return true;
    if (context.currentTrick.some((play) => play.card === card)) {
      return projection?.winner === seat && projection.probability >= 0.999;
    }
    if (seat === context.seat && context.hand.includes(card)) return true;
    return (world.world.hands[seat] ?? []).includes(card);
  });
}

function selfPigCaptureEstimate(context: PlayDecisionContext, features: HandFeatures): number {
  if ((context.capturedCards[context.seat] ?? []).includes(PIG)) return 1;
  if (capturedBy(context, PIG) !== null) return 0;
  if (context.hand.includes(PIG)) {
    return clamp01(0.2 + 0.6 * (features.keyCardFeatures.heldStructure.PIG_SQ?.nestPigRisk ?? 0));
  }
  return 0.1;
}

function selfTransformerCaptureEstimate(context: PlayDecisionContext): number {
  if ((context.capturedCards[context.seat] ?? []).includes(TRANSFORMER)) return 1;
  if (capturedBy(context, TRANSFORMER) !== null) return 0;
  return context.hand.includes(TRANSFORMER) ? 0.4 : 0.15;
}

function forcedCaptureNextTrick(context: PlayDecisionContext): number {
  if (context.currentTrick.length === 0) return 0;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const projection = projectTrickWinner(context, context.currentTrick, knownPlayed);
  return projection.winner === context.seat ? projection.probability : 0;
}

/**
 * Aggregate sampled worlds into the event snapshot consumed by the decision
 * layer and the recommendation panel.
 */
export function estimateProbabilities(
  context: PlayDecisionContext,
  features: HandFeatures,
  worlds: readonly WeightedWorld[],
): ProbabilitySnapshot {
  const weights = worlds.map((entry) => entry.weight);
  const selfFull = worlds.map((entry) =>
    canSeatSweepAllHearts(context, entry, context.seat) ? 1 : 0,
  );
  const selfSlam = worlds.map((entry) =>
    canSeatSlam(context, entry, context.seat) ? 1 : 0,
  );
  const opponents = SEATS.filter(
    (seat) => seat !== context.seat && seat !== teammate(context.seat),
  );
  const teammateSeat = teammate(context.seat);

  const anyOpponentFull = worlds.map((entry) =>
    opponents.some((seat) => canSeatSweepAllHearts(context, entry, seat)) ? 1 : 0,
  );
  const anyOpponentSlam = worlds.map((entry) =>
    opponents.some((seat) => canSeatSlam(context, entry, seat)) ? 1 : 0,
  );
  const teammateFull = worlds.map((entry) =>
    canSeatSweepAllHearts(context, entry, teammateSeat) ? 1 : 0,
  );
  const teammateSlam = worlds.map((entry) =>
    canSeatSlam(context, entry, teammateSeat) ? 1 : 0,
  );

  const pSelfFullHearts = estimate(selfFull, weights);
  const pSelfSlam = estimate(selfSlam.map((value, index) =>
    value === 1 && selfFull[index] === 1 ? 1 : 0,
  ), weights);

  const pig = selfPigCaptureEstimate(context, features);
  const sheepShares = estimateFinalSheepShares(context, worlds);
  const sheep = sheepShares[context.seat] ?? 0;
  const transformer = selfTransformerCaptureEstimate(context);
  const nestPig = context.hand.includes(PIG)
    ? (features.keyCardFeatures.heldStructure.PIG_SQ?.nestPigRisk ?? 0)
    : 0;
  const forcedNext = forcedCaptureNextTrick(context);
  const badRemaining = clamp01(
    0.45 * features.trapFeatures.trapDanger +
    0.35 * nestPig +
    0.2 * (1 - features.controlScore / 100),
  );

  return {
    viewer: context.seat,
    pSelfFullHearts,
    pSelfSlam,
    pSelfCapturesPig: constantEstimate(pig, worlds.length),
    pSelfCapturesSheep: constantEstimate(sheep, worlds.length),
    pSelfCapturesTransformer: constantEstimate(transformer, worlds.length),
    pSelfNestPig: constantEstimate(nestPig, worlds.length),
    pSelfForcedCaptureNextTrick: constantEstimate(forcedNext, worlds.length),
    pSelfBadCaptureRemaining: constantEstimate(badRemaining, worlds.length),
    pAnyOpponentFullHearts: estimate(anyOpponentFull, weights),
    pAnyOpponentSlam: estimate(anyOpponentSlam, weights),
    modelVersion: DYNAMIC_MODEL_VERSION,
    pTeammateFullHearts: estimate(teammateFull, weights),
    pTeammateSlam: estimate(teammateSlam, weights),
  };
}

function constantEstimate(value: number, sampleCount: number): ProbabilityEstimate {
  const clamped = clamp01(value);
  return {
    value: clamped,
    sampleCount,
    ci95: [clamped, clamped],
    quality: 'SOFT',
    modelVersion: DYNAMIC_MODEL_VERSION,
  };
}

function teammate(seat: Seat): Seat {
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

export { KEY_CARDS };
