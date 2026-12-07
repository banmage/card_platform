import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGY_IMPLEMENTATION,
  readStrategyImplementationEnv,
  resolveStrategyImplementation,
} from '../src/strategySession';
import { deriveAbSeed, runAbComparison } from '../src/v15/ab';

const SEEDS = [
  `${'0'.repeat(63)}1`,
  `${'0'.repeat(63)}2`,
];

describe('V1.5-lite A/B regression', () => {
  it('runs the same seeds through baseline and v15-core deterministically', async () => {
    const report = await runAbComparison({ seeds: SEEDS, dealLimit: 1 });

    expect(report.seeds).toEqual(SEEDS);
    expect(report.roundLimit).toBe(5);
    expect(report.results).toHaveLength(2);
    for (const result of report.results) {
      expect(result.baseline.implementation).toBe('baseline');
      expect(result.v15Core.implementation).toBe('v15-core');
      expect(result.baseline.rounds).toBe(5);
      expect(result.v15Core.rounds).toBe(5);
      expect(result.baseline.deals).toBe(5);
      expect(result.v15Core.deals).toBe(5);
      expect(result.v15Core.playDecisions).toBe(5 * 52);
      expect(result.v15Core.fallbackDecisions).toBe(0);
    }

    expect(report.aggregate.baseline.matches).toBe(2);
    expect(report.aggregate['v15-core'].matches).toBe(2);
    expect(report.aggregate['v15-core'].fallbackRate).toBe(0);

    const repeated = await runAbComparison({ seeds: SEEDS, dealLimit: 1 });
    expect(repeated).toEqual(report);
  }, 30_000);

  it('derives deterministic 64-hex seeds', () => {
    expect(deriveAbSeed(0)).toBe('0'.repeat(64));
    expect(deriveAbSeed(15)).toBe(`${'0'.repeat(63)}f`);
    expect(() => deriveAbSeed(-1)).toThrow(RangeError);
  });
});

describe('strategy implementation rollback switch', () => {
  it('defaults to v15-core and rejects unknown selectors', () => {
    expect(DEFAULT_STRATEGY_IMPLEMENTATION).toBe('v15-core');
    expect(resolveStrategyImplementation(undefined)).toBe('v15-core');
    expect(resolveStrategyImplementation('')).toBe('v15-core');
    expect(resolveStrategyImplementation('baseline')).toBe('baseline');
    expect(resolveStrategyImplementation('v15-core')).toBe('v15-core');
    expect(() => resolveStrategyImplementation('v16')).toThrow(RangeError);
  });

  it('reads CARD_PLATFORM_STRATEGY_IMPL for Node rollback', () => {
    const original = process.env.CARD_PLATFORM_STRATEGY_IMPL;
    try {
      process.env.CARD_PLATFORM_STRATEGY_IMPL = 'v15-core';
      expect(readStrategyImplementationEnv()).toBe('v15-core');
      process.env.CARD_PLATFORM_STRATEGY_IMPL = 'baseline';
      expect(readStrategyImplementationEnv()).toBe('baseline');
    } finally {
      if (original === undefined) delete process.env.CARD_PLATFORM_STRATEGY_IMPL;
      else process.env.CARD_PLATFORM_STRATEGY_IMPL = original;
    }
  });
});
