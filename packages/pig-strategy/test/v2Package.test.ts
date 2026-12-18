import { describe, expect, it } from 'vitest';
import {
  DEFAULT_V2_PACKAGE,
  V2_PARAMETERS,
  V2_PARAMETER_VERSION,
  computeV2PackageHash,
  createV2Package,
  defaultV2ParameterValues,
  listV2Parameters,
  validateV2ParameterValues,
} from '../src/v2';

describe('V2 parameter registry and decision package (P1)', () => {
  it('registers every parameter as an uncalibrated heuristic with bounds', () => {
    const entries = listV2Parameters();
    expect(entries.length).toBe(Object.keys(V2_PARAMETERS).length);
    for (const entry of entries) {
      expect(entry.heuristic).toBe(true);
      expect(entry.calibrated).toBe(false);
      expect(entry.version).toBe(V2_PARAMETER_VERSION);
      expect(Number.isFinite(entry.value)).toBe(true);
      expect(entry.value).toBeGreaterThanOrEqual(entry.bounds.min);
      expect(entry.value).toBeLessThanOrEqual(entry.bounds.max);
      expect(entry.source.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(0);
    }
  });

  it('validates bounds and rejects non-finite overrides', () => {
    expect(() =>
      validateV2ParameterValues({ 'endgame.exactMaxHandCards': 99 }),
    ).toThrow(RangeError);
    expect(() =>
      validateV2ParameterValues({ 'risk.rho': Number.NaN }),
    ).toThrow(RangeError);
    const merged = validateV2ParameterValues({ 'risk.rho': 0.1 });
    expect(merged['risk.rho']).toBe(0.1);
    expect(merged['endgame.maxSearchStates']).toBe(
      defaultV2ParameterValues()['endgame.maxSearchStates'],
    );
  });

  it('freezes the package deeply and derives a deterministic hash', () => {
    const first = createV2Package();
    const second = createV2Package();
    expect(first.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(first.hash).toBe(second.hash);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.parameters)).toBe(true);
    expect(Object.isFrozen(first.searchConfig)).toBe(true);
    expect(first.compatibility).toEqual({
      readHiddenHands: false,
      mergeTeamHands: false,
    });
    expect(first.conventions.some((entry) => entry.conventionId === 'SHEEP_ADD')).toBe(true);
    expect(first.partnerModel).toBe('SAME_PACKAGE');
    expect(first.opponentModel).toBe('MIXED_BASELINE');

    const changedParameter = createV2Package({ parameters: { 'risk.rho': 0.2 } });
    expect(changedParameter.hash).not.toBe(first.hash);
    const changedBounded = createV2Package({
      parameters: { 'search.bounded.depthPlies': 6 },
    });
    expect(changedBounded.hash).not.toBe(first.hash);
    expect(changedBounded.searchConfig.boundedDepthPlies).toBe(6);
    const changedVersion = createV2Package({ version: '2.0.0-p1-test' });
    expect(changedVersion.hash).not.toBe(first.hash);
    const { hash: _hash, ...content } = first;
    expect(computeV2PackageHash(content)).toBe(first.hash);
  });

  it('ships a default P3 package with expected frozen settings', () => {
    expect(DEFAULT_V2_PACKAGE.version).toBe('2.0.0-p3');
    expect(DEFAULT_V2_PACKAGE.policyConfig.profile).toBe('CORE');
    expect(DEFAULT_V2_PACKAGE.policyConfig.branching).toBe(1);
    expect(DEFAULT_V2_PACKAGE.policyConfig.altActionWeight).toBe(0.25);
    expect(DEFAULT_V2_PACKAGE.searchConfig.tier).toBe('STANDARD');
    expect(DEFAULT_V2_PACKAGE.searchConfig.boundedDepthPlies).toBe(4);
    expect(DEFAULT_V2_PACKAGE.searchConfig.boundedMaxStatesPerWorld).toBe(1_500);
    expect(DEFAULT_V2_PACKAGE.searchConfig.rolloutMaxPlies).toBe(52);
    expect(DEFAULT_V2_PACKAGE.searchConfig.rolloutMaxStatesPerWorld).toBe(2_500);
    expect(DEFAULT_V2_PACKAGE.searchConfig.policyBranching).toBe(1);
    expect(DEFAULT_V2_PACKAGE.searchConfig.policyAltActionWeight).toBe(0.25);
    expect(DEFAULT_V2_PACKAGE.planConfig.maxTricks).toBe(20);
    expect(DEFAULT_V2_PACKAGE.planConfig.maxDeviations).toBe(3);
    expect(DEFAULT_V2_PACKAGE.planConfig.candidateConfidence).toBe(0.5);
    expect(DEFAULT_V2_PACKAGE.intentConfig.unknownPrior).toBe(0.5);
    expect(DEFAULT_V2_PACKAGE.intentConfig.litEvidenceWeight).toBe(0.75);
    expect(DEFAULT_V2_PACKAGE.intentConfig.maxHypotheses).toBe(4);
    expect(DEFAULT_V2_PACKAGE.conventionConfig.signalConfidence).toBe(0.7);
    expect(DEFAULT_V2_PACKAGE.parameters['endgame.exactMaxHandCards']).toBe(3);
  });
});
