import {
  SEATS,
  cardSuit,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import { observedPlays } from '../evaluate';
import { unseenCards } from './handAnalyzer';
import {
  DEFAULT_BEHAVIOR_MODEL,
  weightWorld,
  type BehaviorModel,
} from './evidence';
import type {
  EvidenceLog,
  SampledWorld,
  WeightedWorld,
} from './types';

/**
 * Deterministic Phase-1 world sampler.
 *
 * The sampler only consumes public information (own hand, played cards,
 * captures, revealed lights and hand counts). Every sample is reproducible from
 * a hash of that public state, which keeps AI decisions and recommendations
 * stable across retries.
 */

export const DEFAULT_SAMPLE_COUNT = 24;

export interface WorldSamplingOptions {
  readonly sampleCount?: number;
  readonly seed?: number;
  readonly model?: BehaviorModel;
}

function hashInteger(seed: number, value: number): number {
  let result = (seed ^ value) >>> 0;
  result = Math.imul(result ^ (result >>> 16), 0x45d9f3b);
  result = Math.imul(result ^ (result >>> 16), 0x45d9f3b);
  return (result ^ (result >>> 16)) >>> 0;
}

function publicSeed(context: PlayDecisionContext): number {
  let seed = 0x811c9dc5;
  seed = hashInteger(seed, SEATS.indexOf(context.seat));
  const feed = (card: CardCode): void => {
    seed = hashInteger(seed, card + 1);
  };
  for (const card of [...context.hand].sort((left, right) => left - right)) feed(card);
  for (const play of observedPlays(context)) {
    seed = hashInteger(seed, play.card + 1);
    seed = hashInteger(seed, SEATS.indexOf(play.seat) + 1);
  }
  for (const seat of SEATS) {
    for (const card of context.capturedCards[seat] ?? []) feed(card);
  }
  for (const light of context.revealedLights ?? []) {
    feed(light.card);
    seed = hashInteger(seed, SEATS.indexOf(light.seat) + 1);
  }
  return seed >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let result = state;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function remainingCounts(context: PlayDecisionContext): Record<Seat, number> {
  const plays = observedPlays(context);
  const counts = {} as Record<Seat, number>;
  for (const seat of SEATS) {
    if (seat === context.seat) {
      counts[seat] = 0;
      continue;
    }
    const configured = context.handCounts?.[seat];
    counts[seat] =
      configured ??
      Math.max(0, 13 - plays.filter((play) => play.seat === seat).length);
  }
  return counts;
}

function sumCounts(counts: Readonly<Record<Seat, number>>): number {
  return SEATS.reduce((sum, seat) => sum + counts[seat], 0);
}

/**
 * Keep counts aligned with the unseen pool. Normal contexts already match;
 * this only protects against callers that omit or partially fill handCounts.
 */
function alignCounts(
  counts: Record<Seat, number>,
  target: number,
  viewer: Seat,
): Record<Seat, number> {
  const aligned = { ...counts };
  const others = SEATS.filter((seat) => seat !== viewer);
  let total = sumCounts(aligned);

  while (total > target) {
    const seat = [...others].sort(
      (left, right) => aligned[right] - aligned[left] || SEATS.indexOf(left) - SEATS.indexOf(right),
    )[0]!;
    if (aligned[seat] === 0) break;
    aligned[seat] -= 1;
    total -= 1;
  }
  while (total < target) {
    const seat = [...others].sort(
      (left, right) => aligned[left] - aligned[right] || SEATS.indexOf(left) - SEATS.indexOf(right),
    )[0]!;
    aligned[seat] += 1;
    total += 1;
  }
  return aligned;
}

function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
}

interface DealAttempt {
  readonly hands: Record<Seat, CardCode[]>;
  readonly hardConsistent: boolean;
}

interface FixedAssignment {
  readonly hands: Record<Seat, CardCode[]>;
  readonly remaining: Record<Seat, number>;
  readonly freeCards: readonly CardCode[];
}

/**
 * Public lights pin a key card to the seat that revealed it until the card is
 * played. Without this, the sampler would redistribute a publicly known card
 * and make key-card probabilities and capture estimates needlessly noisy.
 */
function revealedAssignments(
  context: PlayDecisionContext,
  unseen: readonly CardCode[],
  counts: Readonly<Record<Seat, number>>,
): FixedAssignment {
  const hands = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  const remaining = { ...counts };
  const unseenSet = new Set(unseen);
  const fixed = new Set<CardCode>();

  for (const light of context.revealedLights ?? []) {
    if (light.seat === context.seat) continue;
    if (!unseenSet.has(light.card)) continue;
    if (fixed.has(light.card)) continue;
    if (remaining[light.seat] <= 0) continue;
    hands[light.seat].push(light.card);
    fixed.add(light.card);
    remaining[light.seat] -= 1;
  }

  return {
    hands,
    remaining,
    freeCards: unseen.filter((card) => !fixed.has(card)),
  };
}

function canSeatTake(
  seat: Seat,
  card: CardCode,
  hands: Readonly<Record<Seat, CardCode[]>>,
  remaining: Readonly<Record<Seat, number>>,
  voids: Readonly<Record<Suit, ReadonlySet<Seat>>>,
): boolean {
  void hands;
  return remaining[seat] > 0 && !voids[cardSuit(card)].has(seat);
}

function assignCards(
  cards: readonly CardCode[],
  counts: Readonly<Record<Seat, number>>,
  voids: Readonly<Record<Suit, ReadonlySet<Seat>>>,
  viewer: Seat,
  random: () => number,
  fixed?: FixedAssignment,
): DealAttempt {
  const hands = Object.fromEntries(
    SEATS.map((seat) => [seat, [...(fixed?.hands[seat] ?? [])]]),
  ) as Record<Seat, CardCode[]>;
  const remaining = { ...(fixed?.remaining ?? counts) };
  const seats = SEATS.filter((seat) => seat !== viewer);
  let consistent = true;

  for (const seat of seats) {
    if (hands[seat].some((card) => voids[cardSuit(card)].has(seat))) {
      consistent = false;
    }
  }

  const ordered = shuffle(cards, random);
  for (const card of ordered) {
    const options = seats.filter((seat) =>
      canSeatTake(seat, card, hands, remaining, voids),
    );
    if (options.length === 0) {
      /*
       * Relax the void constraint only for this card. The resulting world is
       * marked inconsistent and later receives weight zero, so it can never
       * influence the estimate.
       */
      const fallback = seats.filter((seat) => remaining[seat] > 0);
      if (fallback.length === 0) {
        consistent = false;
        break;
      }
      const seat = fallback[Math.floor(random() * fallback.length)]!;
      hands[seat].push(card);
      remaining[seat] -= 1;
      consistent = false;
      continue;
    }
    const seat = options[Math.floor(random() * options.length)]!;
    hands[seat].push(card);
    remaining[seat] -= 1;
  }

  return { hands, hardConsistent: consistent };
}

function sampleOne(
  context: PlayDecisionContext,
  evidence: EvidenceLog,
  unseen: readonly CardCode[],
  counts: Readonly<Record<Seat, number>>,
  random: () => number,
): DealAttempt {
  const fixed = revealedAssignments(context, unseen, counts);
  const attempt = assignCards(
    fixed.freeCards,
    counts,
    evidence.hardVoids,
    context.seat,
    random,
    fixed,
  );
  return {
    hands: {
      ...attempt.hands,
      [context.seat]: [...context.hand],
    },
    hardConsistent: attempt.hardConsistent,
  };
}

/**
 * Sample weighted worlds from public information.
 *
 * Hard-inconsistent samples are kept for diagnostics but carry weight 0.
 * If every sample is hard-inconsistent (which should not happen for a legal
 * public state), the sampler falls back to uniform weights over the samples so
 * the decision layer still receives a usable distribution.
 */
export function sampleWorlds(
  context: PlayDecisionContext,
  evidence: EvidenceLog,
  options: WorldSamplingOptions = {},
): WeightedWorld[] {
  const sampleCount = Math.max(1, Math.floor(options.sampleCount ?? DEFAULT_SAMPLE_COUNT));
  const seed = options.seed ?? publicSeed(context);
  const model = options.model ?? DEFAULT_BEHAVIOR_MODEL;
  const unseen = unseenCards(context);
  const counts = alignCounts(remainingCounts(context), unseen.length, context.seat);
  const random = mulberry32(seed);

  const weighted: WeightedWorld[] = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const sample = sampleOne(context, evidence, unseen, counts, random);
    const world: SampledWorld = {
      hands: sample.hands,
      hardConsistent: sample.hardConsistent,
    };
    const result = weightWorld(world, evidence, model);
    weighted.push({
      world,
      weight: result.likelihoodWeight,
      likelihoodWeight: result.likelihoodWeight,
      logLikelihoodWeight: result.logLikelihoodWeight,
    });
  }

  const consistent = weighted.filter(
    (entry) => entry.world.hardConsistent &&
      (entry.logLikelihoodWeight ?? Number.NEGATIVE_INFINITY) > Number.NEGATIVE_INFINITY,
  );
  const pool = consistent.length > 0 ? consistent : weighted;
  const finitePool = pool.filter(
    (entry) => Number.isFinite(entry.logLikelihoodWeight ?? Math.log(entry.likelihoodWeight)),
  );
  if (finitePool.length === 0) {
    const uniform = 1 / weighted.length;
    return weighted.map((entry) => ({ ...entry, weight: uniform }));
  }
  const maxLog = Math.max(
    ...finitePool.map((entry) =>
      entry.logLikelihoodWeight ?? Math.log(entry.likelihoodWeight),
    ),
  );
  const rawWeights = finitePool.map((entry) =>
    Math.exp((entry.logLikelihoodWeight ?? Math.log(entry.likelihoodWeight)) - maxLog),
  );
  const total = rawWeights.reduce((sum, value) => sum + value, 0);
  const weightByEntry = new Map(
    finitePool.map((entry, index) => [
      entry,
      total > 0 ? rawWeights[index]! / total : 1 / finitePool.length,
    ]),
  );

  return weighted.map((entry) => ({
    ...entry,
    weight: weightByEntry.get(entry) ?? 0,
  }));
}

export { publicSeed, remainingCounts };
