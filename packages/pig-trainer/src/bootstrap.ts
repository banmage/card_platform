import type { DealMirrorResult } from './dealMirror';

export interface BootstrapOptions {
  /** Number of paired resamples. Defaults to 10,000. */
  readonly samples?: number;
  /** Deterministic seed string. */
  readonly seed?: string;
  /** Two-sided confidence level. Defaults to 0.95. */
  readonly confidence?: number;
}

export interface BootstrapInterval {
  readonly estimate: number;
  readonly lower: number;
  readonly upper: number;
  readonly samples: number;
  readonly confidence: number;
}

/** One observation in a cluster bootstrap. Repeated observations share a cluster. */
export interface ClusterObservation {
  readonly clusterId: string;
  readonly value: number;
}

export interface ClusterBootstrapSummary extends BootstrapInterval {
  readonly observations: number;
  readonly clusters: number;
  readonly positives: number;
  readonly zeros: number;
  readonly negatives: number;
  readonly minimum: number;
  readonly maximum: number;
}

const DEFAULT_SAMPLES = 10_000;
const DEFAULT_CONFIDENCE = 0.95;
const DEFAULT_SEED = 'deal-mirror-bootstrap/v1';

function hashSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Small deterministic PRNG; no dependency on Math.random or wall time. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), 1 | value);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function quantile(sorted: readonly number[], probability: number): number {
  if (sorted.length === 0) return 0;
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  if (lowerIndex === upperIndex) return sorted[lowerIndex] as number;
  const weight = position - lowerIndex;
  return (sorted[lowerIndex] as number) * (1 - weight) +
    (sorted[upperIndex] as number) * weight;
}

/**
 * Paired bootstrap over `DealMirrorResult.deltaDeal`.
 *
 * The resampling unit is one mirrored pair, never one deal or one decision.
 * This keeps the interval consistent with the paired evaluation design.
 */
export function pairedBootstrapDeltaDeal(
  results: readonly DealMirrorResult[],
  options: BootstrapOptions = {},
): BootstrapInterval {
  const samples = options.samples ?? DEFAULT_SAMPLES;
  const confidence = options.confidence ?? DEFAULT_CONFIDENCE;
  const seed = options.seed ?? DEFAULT_SEED;
  if (!Number.isSafeInteger(samples) || samples < 1) {
    throw new RangeError('Bootstrap samples must be a positive integer');
  }
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    throw new RangeError('Bootstrap confidence must be strictly between 0 and 1');
  }
  if (results.length === 0) {
    return { estimate: 0, lower: 0, upper: 0, samples, confidence };
  }

  const values = results.map((result) => result.deltaDeal);
  const estimate = values.reduce((sum, value) => sum + value, 0) / values.length;
  const random = mulberry32(hashSeed(seed));
  const means: number[] = [];
  for (let sample = 0; sample < samples; sample += 1) {
    let sum = 0;
    for (let draw = 0; draw < values.length; draw += 1) {
      const index = Math.floor(random() * values.length);
      sum += values[index] as number;
    }
    means.push(sum / values.length);
  }
  means.sort((left, right) => left - right);
  const tail = (1 - confidence) / 2;
  return {
    estimate,
    lower: quantile(means, tail),
    upper: quantile(means, 1 - tail),
    samples,
    confidence,
  };
}

/**
 * Cluster bootstrap mean for decision-level observations.
 *
 * A single deal can contribute many endgame decisions. Treating those rows as
 * independent would understate the interval, so the resampling unit here is the
 * cluster (normally one deal), not the individual decision.
 */
export function clusterBootstrapMean(
  observations: readonly ClusterObservation[],
  options: BootstrapOptions = {},
): ClusterBootstrapSummary {
  const samples = options.samples ?? DEFAULT_SAMPLES;
  const confidence = options.confidence ?? DEFAULT_CONFIDENCE;
  const seed = options.seed ?? DEFAULT_SEED;
  if (!Number.isSafeInteger(samples) || samples < 1) {
    throw new RangeError('Bootstrap samples must be a positive integer');
  }
  if (!Number.isFinite(confidence) || confidence <= 0 || confidence >= 1) {
    throw new RangeError('Bootstrap confidence must be strictly between 0 and 1');
  }

  const grouped = new Map<string, number[]>();
  for (const observation of observations) {
    if (!Number.isFinite(observation.value)) {
      throw new TypeError('Cluster observation values must be finite');
    }
    const values = grouped.get(observation.clusterId) ?? [];
    values.push(observation.value);
    grouped.set(observation.clusterId, values);
  }

  const clusters = [...grouped.values()];
  const values = observations.map((observation) => observation.value);
  const total = values.reduce((sum, value) => sum + value, 0);
  const estimate = values.length === 0 ? 0 : total / values.length;
  const positives = values.filter((value) => value > 0).length;
  const negatives = values.filter((value) => value < 0).length;
  const zeros = values.length - positives - negatives;
  const summary = {
    observations: values.length,
    clusters: clusters.length,
    positives,
    zeros,
    negatives,
    minimum: values.length === 0 ? 0 : Math.min(...values),
    maximum: values.length === 0 ? 0 : Math.max(...values),
  };

  if (clusters.length === 0) {
    return {
      ...summary,
      estimate: 0,
      lower: 0,
      upper: 0,
      samples,
      confidence,
    };
  }

  const random = mulberry32(hashSeed(seed));
  const means: number[] = [];
  for (let sample = 0; sample < samples; sample += 1) {
    let sum = 0;
    let count = 0;
    for (let draw = 0; draw < clusters.length; draw += 1) {
      const cluster = clusters[Math.floor(random() * clusters.length)] as number[];
      for (const value of cluster) {
        sum += value;
        count += 1;
      }
    }
    means.push(count === 0 ? 0 : sum / count);
  }
  means.sort((left, right) => left - right);
  const tail = (1 - confidence) / 2;
  return {
    ...summary,
    estimate,
    lower: quantile(means, tail),
    upper: quantile(means, 1 - tail),
    samples,
    confidence,
  };
}
