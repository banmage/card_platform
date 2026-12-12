import { describe, expect, it } from 'vitest';
import {
  clusterBootstrapMean,
  pairedBootstrapDeltaDeal,
  type DealMirrorResult,
} from '../src';

function result(deltaDeal: number): DealMirrorResult {
  return { deltaDeal } as DealMirrorResult;
}

describe('paired bootstrap', () => {
  it('returns a zero interval when every pair is tied', () => {
    const interval = pairedBootstrapDeltaDeal(
      [result(0), result(0), result(0)],
      { samples: 200, seed: 'tie' },
    );
    expect(interval.estimate).toBe(0);
    expect(interval.lower).toBe(0);
    expect(interval.upper).toBe(0);
    expect(interval.samples).toBe(200);
  });

  it('is deterministic for the same seed', () => {
    const results = [result(-5), result(1), result(7), result(12)];
    const left = pairedBootstrapDeltaDeal(results, { samples: 500, seed: 'same' });
    const right = pairedBootstrapDeltaDeal(results, { samples: 500, seed: 'same' });
    expect(left).toEqual(right);
  });

  it('brackets the point estimate with a 95% interval', () => {
    const results = [result(-8), result(-2), result(3), result(9), result(14)];
    const interval = pairedBootstrapDeltaDeal(results, { samples: 2_000, seed: 'ci' });
    expect(interval.estimate).toBeCloseTo(3.2, 10);
    expect(interval.lower).toBeLessThanOrEqual(interval.estimate);
    expect(interval.upper).toBeGreaterThanOrEqual(interval.estimate);
    expect(interval.confidence).toBe(0.95);
  });

  it('rejects invalid options', () => {
    expect(() => pairedBootstrapDeltaDeal([result(0)], { samples: 0 })).toThrow(/samples/);
    expect(() => pairedBootstrapDeltaDeal([result(0)], { confidence: 1 })).toThrow(/confidence/);
  });
});

describe('cluster bootstrap', () => {
  it('clusters repeated observations before resampling', () => {
    const summary = clusterBootstrapMean([
      { clusterId: 'deal-1', value: 10 },
      { clusterId: 'deal-1', value: 10 },
      { clusterId: 'deal-2', value: -10 },
      { clusterId: 'deal-3', value: 0 },
    ], { samples: 500, seed: 'cluster' });

    expect(summary.observations).toBe(4);
    expect(summary.clusters).toBe(3);
    expect(summary.estimate).toBe(2.5);
    expect(summary.positives).toBe(2);
    expect(summary.negatives).toBe(1);
    expect(summary.zeros).toBe(1);
    expect(summary.lower).toBeLessThanOrEqual(summary.estimate);
    expect(summary.upper).toBeGreaterThanOrEqual(summary.estimate);
  });

  it('returns a zero summary with no observations', () => {
    const summary = clusterBootstrapMean([], { samples: 100 });
    expect(summary.observations).toBe(0);
    expect(summary.clusters).toBe(0);
    expect(summary.estimate).toBe(0);
    expect(summary.lower).toBe(0);
    expect(summary.upper).toBe(0);
  });
});
