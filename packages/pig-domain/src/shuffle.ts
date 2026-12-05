import { ALL_CARDS, assertDeckComplete, encodeCard, type CardCode, type Seat } from './cards';

const UINT64_MASK = (1n << 64n) - 1n;
const ZERO_STATE_RESEED_PREFIX = 'all-zero-reseed|';
const SEED_EXPANSION_DOMAIN = 'xoshiro256**-v1|state';

export interface Xoshiro256StarStarV1 {
  nextUint64(): bigint;
}

export interface DealHands {
  S: CardCode[];
  E: CardCode[];
  N: CardCode[];
  W: CardCode[];
}

function hexToBytes(hex: string, label: string): Uint8Array {
  if (!/^[\da-f]{64}$/i.test(hex)) {
    throw new Error(`${label} must be 64 hex chars`);
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function readUint64LittleEndian(bytes: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let i = 7; i >= 0; i -= 1) {
    value = (value << 8n) | BigInt(bytes[offset + i]);
  }
  return value;
}

function rotl(value: bigint, bits: bigint): bigint {
  return ((value << bits) | (value >> (64n - bits))) & UINT64_MASK;
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API is required for deterministic seed initialization');
  }
  const keyBuffer = new ArrayBuffer(keyBytes.byteLength);
  new Uint8Array(keyBuffer).set(keyBytes);
  const messageBytes = new TextEncoder().encode(message);
  const messageBuffer = new ArrayBuffer(messageBytes.byteLength);
  new Uint8Array(messageBuffer).set(messageBytes);
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    messageBuffer,
  );
  return new Uint8Array(signature);
}

function createXoshiroFromWords(
  state: [bigint, bigint, bigint, bigint],
): Xoshiro256StarStarV1 {
  return {
    nextUint64(): bigint {
      const result = (rotl((state[1] * 5n) & UINT64_MASK, 7n) * 9n) & UINT64_MASK;
      const temporary = (state[1] << 17n) & UINT64_MASK;

      state[2] = (state[2] ^ state[0]) & UINT64_MASK;
      state[3] = (state[3] ^ state[1]) & UINT64_MASK;
      state[1] = (state[1] ^ state[2]) & UINT64_MASK;
      state[0] = (state[0] ^ state[3]) & UINT64_MASK;
      state[2] = (state[2] ^ temporary) & UINT64_MASK;
      state[3] = rotl(state[3], 45n);

      return result;
    },
  };
}

function stateFromBytes(stateBytes: Uint8Array): [bigint, bigint, bigint, bigint] {
  return [
    readUint64LittleEndian(stateBytes, 0),
    readUint64LittleEndian(stateBytes, 8),
    readUint64LittleEndian(stateBytes, 16),
    readUint64LittleEndian(stateBytes, 24),
  ];
}

/**
 * Low-level reference constructor that uses the 32 seed bytes as the raw
 * xoshiro state. Kept for conformance vectors. Callers dealing cards should use
 * `createXoshiro256StarStarV1`, which expands the seed first.
 */
export async function createRawXoshiro256StarStarV1(
  seedHex: string,
): Promise<Xoshiro256StarStarV1> {
  const seedBytes = hexToBytes(seedHex, 'dealSeed');
  let stateBytes = seedBytes;
  let reseedCounter = 0;

  while (stateBytes.every((byte) => byte === 0)) {
    reseedCounter += 1;
    stateBytes = await hmacSha256(seedBytes, `${ZERO_STATE_RESEED_PREFIX}${reseedCounter}`);
  }

  return createXoshiroFromWords(stateFromBytes(stateBytes));
}

/**
 * Expand a 32-byte deal seed through HMAC-SHA256 before initializing xoshiro.
 * Sparse seeds such as `0x…0001` would otherwise start from a near-zero state
 * and bias the first shuffle (notably producing uneven suit voids). Seed
 * expansion gives every input a well-mixed 256-bit state.
 */
export async function createXoshiro256StarStarV1(
  seedHex: string,
): Promise<Xoshiro256StarStarV1> {
  const seedBytes = hexToBytes(seedHex, 'dealSeed');
  const stateBytes = await hmacSha256(seedBytes, SEED_EXPANSION_DOMAIN);
  return createXoshiroFromWords(stateFromBytes(stateBytes));
}

export function uniformInclusive(
  prng: Xoshiro256StarStarV1,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) || minimum > maximum) {
    throw new RangeError('Expected safe integer bounds with minimum <= maximum');
  }
  const range = BigInt(maximum) - BigInt(minimum) + 1n;
  if (range > 1n << 64n) {
    throw new RangeError('Range cannot exceed one uint64 sample');
  }

  if (range === 1n) return minimum;
  const bitCount = BigInt((range - 1n).toString(2).length);
  const mask = (1n << bitCount) - 1n;
  let sample: bigint;
  do {
    sample = prng.nextUint64() & mask;
  } while (sample >= range);
  return minimum + Number(sample);
}

export async function shuffleWithDealSeed(dealSeed: string): Promise<CardCode[]> {
  const prng = await createXoshiro256StarStarV1(dealSeed);
  const deck = [...ALL_CARDS];
  for (let i = deck.length - 1; i >= 1; i -= 1) {
    const j = uniformInclusive(prng, 0, i);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  assertDeckComplete(deck);
  return deck;
}

export function dealHands(deck: readonly CardCode[]): DealHands {
  assertDeckComplete(deck);
  const order: readonly Seat[] = ['S', 'E', 'N', 'W'];
  const hands: DealHands = { S: [], E: [], N: [], W: [] };
  for (let i = 0; i < deck.length; i += 1) {
    hands[order[i % order.length]].push(deck[i]);
  }
  for (const seat of order) {
    if (hands[seat].length !== 13) {
      throw new Error(`Deal size error for seat ${seat}`);
    }
  }
  assertDeckComplete(order.flatMap((seat) => hands[seat]));
  return hands;
}

export function findSpade3Owner(hands: DealHands): Seat {
  const spade3 = encodeCard('♠', 3);
  const owner = (['S', 'E', 'N', 'W'] as const).find((seat) => hands[seat].includes(spade3));
  if (!owner) throw new Error('♠3 not found in dealt hands');
  return owner;
}
