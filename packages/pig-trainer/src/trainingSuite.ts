import {
  SEATS,
  dealHands,
  findSpade3Owner,
  shuffleWithDealSeed,
  type Seat,
  type TeamValues,
} from '@card-platform/pig-domain';
import type { DealMirrorContext } from './dealMirror';

export type TrainingBucket = 'REGULAR' | 'THRESHOLD' | 'DEAL_LIMIT';

/**
 * Deterministic single-deal sampler shared by the web training page and the
 * offline decision-trace tools.
 *
 * The 5/4/1 split mirrors `scripts/deal-mirror.ts` so every surface exercises
 * the same regular / threshold / deal-limit context mix. The seed is derived
 * from the visible suite label and the pair index, never from wall time.
 */
export function trainingBucketForIndex(index: number): TrainingBucket {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError('Training deal index must be a non-negative integer');
  }
  const position = index % 10;
  if (position < 5) return 'REGULAR';
  if (position < 9) return 'THRESHOLD';
  return 'DEAL_LIMIT';
}

function regularScores(index: number): TeamValues {
  return {
    A: ((index * 37) % 1001) - 500,
    B: ((index * 91 + 17) % 1001) - 500,
  };
}

function thresholdScores(index: number): TeamValues {
  return index % 2 === 0
    ? { A: -760 - (index % 200), B: ((index * 13) % 600) - 100 }
    : { A: 760 + (index % 200), B: -(((index * 17) % 600) - 100) };
}

function dealLimitScores(index: number): TeamValues {
  return {
    A: ((index * 53) % 301) - 150,
    B: ((index * 29) % 301) - 150,
  };
}

export function trainingScoresForBucket(
  bucket: TrainingBucket,
  index: number,
): TeamValues {
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError('Training deal index must be a non-negative integer');
  }
  if (bucket === 'REGULAR') return regularScores(index);
  if (bucket === 'THRESHOLD') return thresholdScores(index);
  return dealLimitScores(index);
}

async function sha256Hex(value: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API is required to derive training deal seeds');
  }
  const encoded = new TextEncoder().encode(value);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Derives a 32-byte hex seed from a human-readable suite label. */
export async function deriveTrainingDealSeed(
  suiteSeed: string,
  index: number,
): Promise<string> {
  if (suiteSeed.trim().length === 0) {
    throw new RangeError('Training suite seed must not be empty');
  }
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new RangeError('Training deal index must be a non-negative integer');
  }
  return sha256Hex(`${suiteSeed}:${index}`);
}

export interface TrainingDealContextOptions {
  readonly suiteSeed: string;
  readonly index: number;
}

/**
 * Builds one deterministic, fully specified training context.
 *
 * Hands are explicit; the same seed and index always produce the same four
 * 13-card hands and the same public scores.
 */
export async function buildTrainingDealContext(
  options: TrainingDealContextOptions,
): Promise<DealMirrorContext> {
  const { suiteSeed, index } = options;
  const bucket = trainingBucketForIndex(index);
  const seed = await deriveTrainingDealSeed(suiteSeed, index);
  const hands = dealHands(await shuffleWithDealSeed(seed));
  const scoresBefore = trainingScoresForBucket(bucket, index);
  const dealNumber = bucket === 'DEAL_LIMIT'
    ? 20
    : 1 + (index % (bucket === 'REGULAR' ? 15 : 19));
  const leaderSeat: Seat = dealNumber === 1
    ? findSpade3Owner(hands)
    : SEATS[index % SEATS.length] as Seat;

  return {
    dealId: `train-${index}`,
    hands,
    leaderSeat,
    leaderSource: dealNumber === 1 ? 'SPADE_3' : 'INJECTED',
    scoresBefore,
    totalPigHeads: { A: index % 3, B: (index * 2) % 3 },
    wins: { A: (index % 3) * 0.5, B: ((index + 1) % 3) * 0.5 },
    roundNumber: 1 + (index % 5),
    dealNumber,
    dealLimit: 20,
    seed,
  };
}
