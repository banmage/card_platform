import { describe, expect, it } from 'vitest';
import {
  StrategyError,
  buildProfileRevision,
  collectRuleIds,
  completeParameters,
  computeParamsHash,
  parseProfileRevisionId,
  profileRevisionId,
  resolveEffectiveConfig,
  validateParameters,
  validateRuleToggles,
} from '../src/index';
import { buildTestPackage } from './helpers';

function expectCode(fn: () => unknown, code: StrategyError['code']): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(StrategyError);
    expect((error as StrategyError).code).toBe(code);
    return;
  }
  throw new Error(`Expected StrategyError with code ${code}`);
}

describe('effective configuration', () => {
  it('fills omitted parameters from schema defaults', () => {
    const pkg = buildTestPackage();
    const config = resolveEffectiveConfig(pkg);
    expect(config.parameters).toEqual({
      'light.pig': 0,
      'play.preserveKeyCards': 1,
      'play.preferLowerRank': 1,
      'play.dumpPenalty': 1,
    });
    expect(config.ruleToggles).toEqual({
      'L.empty': true,
      'L.pig': true,
      'P.dump': true,
      'P.leadLow': true,
    });
  });

  it('applies defaults, then a preset, then explicit profile parameters', () => {
    const pkg = buildTestPackage({
      defaults: { 'play.preferLowerRank': 1 },
      presets: { cautious: { 'play.preferLowerRank': 2, 'play.dumpPenalty': 3 } },
    });
    const config = resolveEffectiveConfig(pkg, {
      parameters: { 'play.dumpPenalty': 4 },
      ruleToggles: {},
      basePreset: 'cautious',
    });
    expect(config.parameters['play.preferLowerRank']).toBe(2);
    expect(config.parameters['play.dumpPenalty']).toBe(4);
    expect(config.parameters['play.preserveKeyCards']).toBe(1);
  });

  it('rejects unknown presets and out-of-range overrides', () => {
    const pkg = buildTestPackage();
    expectCode(
      () => resolveEffectiveConfig(pkg, { parameters: {}, ruleToggles: {}, basePreset: 'nope' }),
      'PROFILE_INVALID_PARAM',
    );
    expectCode(
      () => resolveEffectiveConfig(pkg, { parameters: { 'play.preferLowerRank': 99 }, ruleToggles: {} }),
      'PROFILE_INVALID_PARAM',
    );
  });

  it('honours rule toggles and rejects unknown ones', () => {
    const pkg = buildTestPackage();
    expect(collectRuleIds(pkg.policy)).toEqual(['L.empty', 'L.pig', 'P.dump', 'P.leadLow']);
    const toggles = validateRuleToggles({ 'P.dump': false }, pkg.policy);
    expect(toggles).toEqual({ 'P.dump': false });
    expectCode(() => validateRuleToggles({ nope: true }, pkg.policy), 'PROFILE_UNKNOWN_PARAM');
    expectCode(() => validateRuleToggles({ 'P.dump': 1 }, pkg.policy), 'PROFILE_INVALID_PARAM');
  });

  it('completeParameters and validateParameters reject invalid values', () => {
    const pkg = buildTestPackage();
    expect(completeParameters(pkg.paramsSchema, {}, 'test')).toEqual({
      'light.pig': 0,
      'play.preserveKeyCards': 1,
      'play.preferLowerRank': 1,
      'play.dumpPenalty': 1,
    });
    expectCode(() => validateParameters({ nope: 1 }, pkg.paramsSchema, 'test'), 'PROFILE_UNKNOWN_PARAM');
    expectCode(
      () => validateParameters({ 'play.preferLowerRank': 2.5 }, pkg.paramsSchema, 'test'),
      'PROFILE_INVALID_PARAM',
    );
  });
});

describe('profile revisions', () => {
  it('creates increasing revisions with deterministic params hashes', () => {
    const pkg = buildTestPackage();
    const first = buildProfileRevision(
      pkg,
      { profileId: 'alice', parameters: { 'play.preferLowerRank': 3 }, createdAt: '2026-01-01T00:00:00.000Z' },
      [],
    );
    expect(first.revision).toBe(1);
    expect(first.paramsHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    const second = buildProfileRevision(
      pkg,
      { profileId: 'alice', parameters: { 'play.preferLowerRank': 3 } },
      [first],
    );
    expect(second.revision).toBe(2);
    expect(second.paramsHash).toBe(first.paramsHash);
  });

  it('produces different hashes for different effective parameters', () => {
    const pkg = buildTestPackage();
    const left = buildProfileRevision(pkg, { profileId: 'a', parameters: { 'play.preferLowerRank': 1 } }, []);
    const right = buildProfileRevision(pkg, { profileId: 'a', parameters: { 'play.preferLowerRank': 2 } }, []);
    expect(left.paramsHash).not.toBe(right.paramsHash);
  });

  it('binds the profile to the exact package checksum', () => {
    const pkg = buildTestPackage();
    const profile = buildProfileRevision(pkg, { profileId: 'a' }, []);
    expect(profile.packageRef).toEqual({
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
      checksum: pkg.checksum,
    });
  });

  it('enforces optimistic concurrency with expectedRevision', () => {
    const pkg = buildTestPackage();
    const first = buildProfileRevision(pkg, { profileId: 'a' }, []);
    expectCode(
      () => buildProfileRevision(pkg, { profileId: 'a', expectedRevision: 0 }, [first]),
      'PROFILE_REVISION_CONFLICT',
    );
    expect(
      buildProfileRevision(pkg, { profileId: 'a', expectedRevision: 1 }, [first]).revision,
    ).toBe(2);
  });

  it('rejects invalid profile ids and unknown presets', () => {
    const pkg = buildTestPackage();
    expectCode(() => buildProfileRevision(pkg, { profileId: '-bad' }, []), 'PROFILE_INVALID_PARAM');
    expectCode(
      () => buildProfileRevision(pkg, { profileId: 'a', basePreset: 'missing' }, []),
      'PROFILE_INVALID_PARAM',
    );
  });

  it('round-trips profile revision identifiers', () => {
    expect(profileRevisionId('alice', 3)).toBe('alice@3');
    expect(parseProfileRevisionId('alice@3')).toEqual({ profileId: 'alice', revision: 3 });
    expectCode(() => parseProfileRevisionId('alice'), 'PROFILE_INVALID_PARAM');
    expectCode(() => parseProfileRevisionId('alice@0'), 'PROFILE_INVALID_PARAM');
  });

  it('computes paramsHash from the effective config, not raw overrides', () => {
    const pkg = buildTestPackage();
    const config = resolveEffectiveConfig(pkg, { parameters: {}, ruleToggles: {} });
    expect(computeParamsHash(pkg.checksum, config)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(computeParamsHash(pkg.checksum, config)).toBe(computeParamsHash(pkg.checksum, config));
  });
});
