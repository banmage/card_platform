import {
  ALL_CARDS,
  SEATS,
  cardSuit,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';

/**
 * V2 public-information world sampler (P1).
 *
 * Sampling consumes only the acting seat's hand and public play facts. Hidden
 * hands are never accepted as input, and the deterministic seed is derived
 * solely from the public snapshot so repeated decisions replay identically.
 */

export interface V2SampledWorld {
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly weight: number;
  readonly consistent: boolean;
}

export interface V2WorldSampleOptions {
  readonly sampleCount: number;
  readonly maxAttempts: number;
  readonly seed?: number;
  /** Optional deterministic extra entropy multiplied into the seed. */
  readonly attemptIndex?: number;
  readonly lowSampleThreshold?: number;
}

export interface V2WorldSampleResult {
  readonly worlds: readonly V2SampledWorld[];
  readonly seed: number;
  readonly unseenCards: readonly CardCode[];
  readonly lowSample: boolean;
  readonly ess: number;
  readonly rejectedAttempts: number;
}

export interface V2WorldSamplerConfig {
  readonly sampleCount: number;
  readonly lowSampleThreshold: number;
  readonly maxAttempts: number;
}

function mix(seed: number, value: number): number {
  let state = (seed ^ value) >>> 0;
  state = Math.imul(state ^ (state >>> 16), 0x45d9f3b);
  state = Math.imul(state ^ (state >>> 16), 0x45d9f3b);
  return (state ^ (state >>> 16)) >>> 0;
}

function feedString(seed: number, text: string): number {
  let next = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    next = mix(next, text.charCodeAt(index));
  }
  return next;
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

function shuffle<T>(values: readonly T[], random: () => number): T[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [result[index], result[swap]] = [result[swap]!, result[index]!];
  }
  return result;
}

function knownCards(context: PlayDecisionContext): Set<CardCode> {
  const known = new Set<CardCode>(context.hand);
  for (const play of context.playedCards ?? []) known.add(play.card);
  for (const play of context.currentTrick) known.add(play.card);
  for (const seat of SEATS) {
    for (const card of context.capturedCards[seat]) known.add(card);
  }
  return known;
}

export function publicV2Seed(context: PlayDecisionContext): number {
  let seed = feedString(0x811c9dc5, 'v2-world/1');
  seed = mix(seed, SEATS.indexOf(context.seat) + 1);
  const hand = [...context.hand].sort((left, right) => left - right);
  for (const card of hand) seed = mix(seed, card + 1);
  for (const play of context.playedCards ?? []) {
    seed = mix(seed, SEATS.indexOf(play.seat) + 1);
    seed = mix(seed, play.card + 1);
  }
  for (const play of context.currentTrick) {
    seed = mix(seed, SEATS.indexOf(play.seat) + 1);
    seed = mix(seed, play.card + 1);
  }
  for (const light of context.revealedLights ?? []) {
    seed = mix(seed, SEATS.indexOf(light.seat) + 1);
    seed = mix(seed, light.card + 1);
  }
  for (const card of [...context.litCards].sort((left, right) => left - right)) {
    seed = mix(seed, card + 1);
  }
  for (const seat of SEATS) {
    for (const card of context.capturedCards[seat]) {
      seed = mix(seed, SEATS.indexOf(seat) + 1);
      seed = mix(seed, card + 1);
    }
  }
  for (const seat of SEATS) {
    const count = context.handCounts?.[seat];
    if (count !== undefined) {
      seed = mix(seed, SEATS.indexOf(seat) + 1);
      seed = mix(seed, count + 1);
    }
  }
  return seed >>> 0;
}

export function observedV2Voids(
  context: PlayDecisionContext,
): Record<Suit, Set<Seat>> {
  const voids = Object.fromEntries(
    (['♠', '♥', '♦', '♣'] as const).map((suit) => [suit, new Set<Seat>()]),
  ) as Record<Suit, Set<Seat>>;
  const played = context.playedCards ?? [];
  const processTrick = (trick: readonly { readonly seat: Seat; readonly card: CardCode }[]): void => {
    if (trick.length < 2) return;
    const leadSuit = cardSuit(trick[0]!.card);
    for (const play of trick.slice(1)) {
      if (cardSuit(play.card) !== leadSuit) voids[leadSuit].add(play.seat);
    }
  };
  for (let start = 0; start + 3 < played.length; start += 4) {
    processTrick(played.slice(start, start + 4));
  }
  processTrick(context.currentTrick);
  return voids;
}

function playedCounts(context: PlayDecisionContext): Record<Seat, number> {
  const counts: Record<Seat, number> = { S: 0, E: 0, N: 0, W: 0 };
  const cardsBySeat = new Map<Seat, Set<CardCode>>(
    SEATS.map((seat) => [seat, new Set<CardCode>()]),
  );
  for (const play of [...(context.playedCards ?? []), ...context.currentTrick]) {
    const bucket = cardsBySeat.get(play.seat)!;
    if (!bucket.has(play.card)) {
      bucket.add(play.card);
      counts[play.seat] += 1;
    }
  }
  return counts;
}

function initialCounts(
  context: PlayDecisionContext,
  unseenTotal: number,
): Record<Seat, number> {
  const played = playedCounts(context);
  const counts = {} as Record<Seat, number>;
  for (const seat of SEATS) {
    if (seat === context.seat) {
      counts[seat] = 0;
      continue;
    }
    const configured = context.handCounts?.[seat];
    const fallback = Math.max(0, 13 - played[seat]);
    counts[seat] = Math.max(0, Math.floor(configured ?? fallback));
  }
  const others = SEATS.filter((seat) => seat !== context.seat);
  let total = others.reduce((sum, seat) => sum + counts[seat], 0);
  while (total > unseenTotal) {
    const seat = [...others]
      .filter((entry) => counts[entry] > 0)
      .sort((left, right) =>
        counts[right] - counts[left] || SEATS.indexOf(left) - SEATS.indexOf(right),
      )[0];
    if (seat === undefined) break;
    counts[seat] -= 1;
    total -= 1;
  }
  while (total < unseenTotal) {
    const seat = [...others].sort((left, right) =>
      counts[left] - counts[right] || SEATS.indexOf(left) - SEATS.indexOf(right),
    )[0]!;
    counts[seat] += 1;
    total += 1;
  }
  return counts;
}

function pinnedLights(
  context: PlayDecisionContext,
  unseen: ReadonlySet<CardCode>,
): Map<CardCode, Seat> {
  const pinned = new Map<CardCode, Seat>();
  for (const light of context.revealedLights ?? []) {
    if (light.seat === context.seat) continue;
    if (!unseen.has(light.card)) continue;
    if (!pinned.has(light.card)) pinned.set(light.card, light.seat);
  }
  return pinned;
}

function attemptAssignment(
  context: PlayDecisionContext,
  unseen: readonly CardCode[],
  counts: Readonly<Record<Seat, number>>,
  voids: Readonly<Record<Suit, ReadonlySet<Seat>>>,
  pinned: ReadonlyMap<CardCode, Seat>,
  random: () => number,
): { hands: Record<Seat, CardCode[]>; consistent: boolean } | null {
  const hands = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  hands[context.seat] = [...context.hand];
  const remaining: Record<Seat, number> = { ...counts };
  let consistent = true;

  const free: CardCode[] = [];
  for (const card of unseen) {
    const owner = pinned.get(card);
    if (owner === undefined) {
      free.push(card);
      continue;
    }
    if (remaining[owner] <= 0) return null;
    if (voids[cardSuit(card)].has(owner)) consistent = false;
    hands[owner].push(card);
    remaining[owner] -= 1;
  }

  const seats = SEATS.filter((seat) => seat !== context.seat);
  for (const card of shuffle(free, random)) {
    const options = seats.filter(
      (seat) => remaining[seat] > 0 && !voids[cardSuit(card)].has(seat),
    );
    if (options.length === 0) return null;
    const seat = options[Math.floor(random() * options.length)]!;
    hands[seat].push(card);
    remaining[seat] -= 1;
  }
  if (seats.some((seat) => remaining[seat] !== 0)) return null;
  return { hands, consistent };
}

function deterministicRepair(
  context: PlayDecisionContext,
  unseen: readonly CardCode[],
  counts: Readonly<Record<Seat, number>>,
  pinned: ReadonlyMap<CardCode, Seat>,
): Record<Seat, CardCode[]> {
  const hands = Object.fromEntries(
    SEATS.map((seat) => [seat, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  hands[context.seat] = [...context.hand];
  const remaining: Record<Seat, number> = { ...counts };
  const others = SEATS.filter((seat) => seat !== context.seat);
  for (const card of unseen) {
    const owner = pinned.get(card) ?? [...others]
      .filter((seat) => remaining[seat] > 0)
      .sort((left, right) =>
        remaining[right] - remaining[left] || SEATS.indexOf(left) - SEATS.indexOf(right),
      )[0];
    if (owner === undefined) throw new Error('Unseen cards exceed hidden hand capacity');
    hands[owner].push(card);
    remaining[owner] -= 1;
  }
  return hands;
}

export function sampleV2Worlds(
  context: PlayDecisionContext,
  options: V2WorldSampleOptions,
): V2WorldSampleResult {
  if (!Number.isInteger(options.sampleCount) || options.sampleCount < 1) {
    throw new RangeError('sampleCount must be a positive integer');
  }
  if (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1) {
    throw new RangeError('maxAttempts must be a positive integer');
  }
  const known = knownCards(context);
  const unseen = ALL_CARDS.filter((card) => !known.has(card));
  const counts = initialCounts(context, unseen.length);
  const voids = observedV2Voids(context);
  const pinned = pinnedLights(context, new Set(unseen));
  const baseSeed = ((options.seed ?? publicV2Seed(context)) ^
    Math.imul(options.attemptIndex ?? 0, 0x9e3779b1)) >>> 0;
  const random = mulberry32(baseSeed);
  const worlds: V2SampledWorld[] = [];
  let rejectedAttempts = 0;

  for (let index = 0; index < options.sampleCount; index += 1) {
    let achieved: { hands: Record<Seat, CardCode[]>; consistent: boolean } | null = null;
    for (let attempt = 0; attempt < options.maxAttempts; attempt += 1) {
      achieved = attemptAssignment(context, unseen, counts, voids, pinned, random);
      if (achieved !== null && achieved.consistent) break;
      rejectedAttempts += 1;
    }
    const hands = achieved?.consistent
      ? achieved.hands
      : deterministicRepair(context, unseen, counts, pinned);
    worlds.push({
      hands,
      weight: 1 / options.sampleCount,
      consistent: achieved?.consistent ?? false,
    });
  }

  const weights = worlds.map((world) => world.weight);
  const sum = weights.reduce((total, weight) => total + weight, 0);
  const sumSquares = weights.reduce((total, weight) => total + weight * weight, 0);
  const ess = sumSquares > 0 ? (sum * sum) / sumSquares : 0;
  return {
    worlds,
    seed: baseSeed,
    unseenCards: unseen,
    lowSample: options.lowSampleThreshold !== undefined &&
      options.sampleCount < options.lowSampleThreshold,
    ess,
    rejectedAttempts,
  };
}

/** Convenience wrapper for the decision layer using registry parameters. */
export function worldSamplerConfig(
  parameters: V2ParameterValues,
  sampleCount: number,
): V2WorldSamplerConfig {
  return {
    sampleCount,
    lowSampleThreshold: parameters['search.lowSampleWorldsThreshold'],
    maxAttempts: parameters['world.maxSampleAttempts'],
  };
}

export function sampleV2DecisionWorlds(
  context: PlayDecisionContext,
  parameters: V2ParameterValues,
  sampleCount: number,
  seed?: number,
): V2WorldSampleResult {
  const config = worldSamplerConfig(parameters, sampleCount);
  return sampleV2Worlds(context, {
    sampleCount: config.sampleCount,
    maxAttempts: config.maxAttempts,
    lowSampleThreshold: config.lowSampleThreshold,
    ...(seed === undefined ? {} : { seed }),
  });
}
