import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  type CardCode,
} from '@card-platform/pig-domain';

export const STRATEGY_PROFILE_SCHEMA_VERSION = 1 as const;

/**
 * Table/Profile lighting policy (V1.8 §8.7). These knobs are strategy
 * conventions, never hard rules: they cannot change the legal lighting set.
 * `fiveCardConvention` is deliberately off by default.
 */
export interface LightingPolicyProfile {
  readonly fiveCardConvention: boolean;
  /** Product guardrail only; R-20 still allows up to four cards. */
  readonly maxRecommendedCount?: number;
}

export interface StrategyExtensionProfile {
  readonly schemaVersion: typeof STRATEGY_PROFILE_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly lightingBias: Readonly<Partial<Record<CardCode, number>>>;
  readonly lightingPolicy?: LightingPolicyProfile;
  readonly playBias: Readonly<{
    preserveKeyCards: number;
    preferLowerRank: number;
    dumpPenalty: number;
  }>;
  readonly signalBias: Readonly<Partial<Record<string, number>>>;
}

const KEY_CARDS = new Set([PIG, SHEEP, TRANSFORMER, HEART_A]);
const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_BIAS = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedBias(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_BIAS) {
    throw new TypeError(`${label} must be a finite number between -${MAX_BIAS} and ${MAX_BIAS}`);
  }
  return value;
}

function readLightingBias(value: unknown): Partial<Record<CardCode, number>> {
  if (!isRecord(value)) throw new TypeError('lightingBias must be an object');
  const bias: Partial<Record<CardCode, number>> = {};
  for (const [rawCard, rawValue] of Object.entries(value)) {
    const card = Number(rawCard);
    if (!Number.isInteger(card) || !KEY_CARDS.has(card)) {
      throw new TypeError(`lightingBias contains unsupported card code: ${rawCard}`);
    }
    const weight = boundedBias(rawValue, `lightingBias.${rawCard}`);
    if (weight < 0) throw new RangeError(`lightingBias.${rawCard} must not suppress the baseline strategy`);
    bias[card] = weight;
  }
  return bias;
}

function readPlayBias(value: unknown): StrategyExtensionProfile['playBias'] {
  if (!isRecord(value)) throw new TypeError('playBias must be an object');
  const allowed = new Set(['preserveKeyCards', 'preferLowerRank', 'dumpPenalty']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`Unsupported playBias field: ${key}`);
  }
  return {
    preserveKeyCards: boundedBias(value.preserveKeyCards ?? 0, 'playBias.preserveKeyCards'),
    preferLowerRank: boundedBias(value.preferLowerRank ?? 0, 'playBias.preferLowerRank'),
    dumpPenalty: boundedBias(value.dumpPenalty ?? 0, 'playBias.dumpPenalty'),
  };
}

function readLightingPolicy(value: unknown): LightingPolicyProfile {
  if (!isRecord(value)) throw new TypeError('lightingPolicy must be an object');
  const allowed = new Set(['fiveCardConvention', 'maxRecommendedCount']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`Unsupported lightingPolicy field: ${key}`);
  }
  const fiveCardConvention = value.fiveCardConvention ?? false;
  if (typeof fiveCardConvention !== 'boolean') {
    throw new TypeError('lightingPolicy.fiveCardConvention must be a boolean');
  }
  const rawMax = value.maxRecommendedCount;
  if (rawMax !== undefined) {
    if (!Number.isInteger(rawMax) || (rawMax as number) < 1 || (rawMax as number) > 4) {
      throw new RangeError('lightingPolicy.maxRecommendedCount must be an integer from 1 to 4');
    }
  }
  return {
    fiveCardConvention,
    ...(rawMax === undefined ? {} : { maxRecommendedCount: rawMax as number }),
  };
}

function readSignalBias(value: unknown): Partial<Record<string, number>> {
  if (!isRecord(value)) throw new TypeError('signalBias must be an object');
  const result: Partial<Record<string, number>> = {};
  for (const [signalId, rawWeight] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(signalId)) {
      throw new TypeError(`Invalid signal id: ${signalId}`);
    }
    const weight = boundedBias(rawWeight, `signalBias.${signalId}`);
    if (weight < 0) throw new RangeError(`signalBias.${signalId} must not negate baseline evidence`);
    result[signalId] = weight;
  }
  return Object.fromEntries(
    Object.entries(result).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
  );
}

export function parseStrategyExtensionProfile(json: string): StrategyExtensionProfile {
  if (json.length > 65_536) throw new RangeError('Strategy extension file exceeds 64 KiB');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SyntaxError(`Invalid strategy extension JSON: ${detail}`);
  }
  if (!isRecord(parsed)) throw new TypeError('Strategy extension must be a JSON object');
  const allowedFields = new Set([
    'schemaVersion',
    'id',
    'name',
    'version',
    'description',
    'lightingBias',
    'lightingPolicy',
    'playBias',
    'signalBias',
  ]);
  for (const key of Object.keys(parsed)) {
    if (!allowedFields.has(key)) throw new TypeError(`Unsupported strategy extension field: ${key}`);
  }
  if (parsed.schemaVersion !== STRATEGY_PROFILE_SCHEMA_VERSION) {
    throw new TypeError(`Unsupported strategy extension schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  if (
    typeof parsed.id !== 'string' ||
    !PROFILE_ID_PATTERN.test(parsed.id) ||
    parsed.id === 'baseline'
  ) {
    throw new TypeError('Strategy extension id must use lowercase letters, digits, dot, underscore, or hyphen');
  }
  const { name, version, description } = parsed;
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > 128) {
    throw new TypeError('Strategy extension name must be a non-empty string');
  }
  if (typeof version !== 'string' || version.trim().length === 0 || version.length > 64) {
    throw new TypeError('Strategy extension version must be a non-empty string');
  }
  if (typeof description !== 'string' || description.trim().length === 0 || description.length > 512) {
    throw new TypeError('Strategy extension description must be a non-empty string');
  }

  return Object.freeze({
    schemaVersion: STRATEGY_PROFILE_SCHEMA_VERSION,
    id: parsed.id,
    name,
    version,
    description,
    lightingBias: Object.freeze(readLightingBias(parsed.lightingBias ?? {})),
    ...(parsed.lightingPolicy === undefined
      ? {}
      : { lightingPolicy: Object.freeze(readLightingPolicy(parsed.lightingPolicy)) }),
    playBias: Object.freeze(readPlayBias(parsed.playBias ?? {})),
    signalBias: Object.freeze(readSignalBias(parsed.signalBias ?? {})),
  });
}

export function createStrategyExtensionSnapshot(
  profile: StrategyExtensionProfile | null,
): StrategyExtensionProfile | null {
  if (!profile) return null;
  return parseStrategyExtensionProfile(JSON.stringify(profile));
}
