import { canonicalJson, sha256Checksum } from './canonical';
import { fail } from './errors';
import {
  assertParameterValue,
  collectRuleIds,
  validateParameters,
  validateRuleToggles,
} from './validate';
import type {
  LoadedPackage,
  Parameters,
  ProfileRevision,
  ProfileRef,
} from './types';

export interface EffectiveStrategyConfig {
  parameters: Parameters;
  ruleToggles: Record<string, boolean>;
}

export function completeParameters(
  schema: LoadedPackage['paramsSchema'],
  raw: Parameters,
  label: string,
): Parameters {
  const complete: Parameters = {};
  for (const [name, spec] of Object.entries(schema.properties)) {
    const value = raw[name];
    if (value === undefined) {
      complete[name] = spec.default;
    } else {
      assertParameterValue(name, value, spec);
      complete[name] = value;
    }
  }
  return complete;
}

export function resolveEffectiveConfig(
  pkg: LoadedPackage,
  profile?: Pick<ProfileRevision, 'parameters' | 'ruleToggles' | 'basePreset'>,
): EffectiveStrategyConfig {
  let parameters: Parameters = completeParameters(
    pkg.paramsSchema,
    validateParameters(
      pkg.defaults as unknown as import('./canonical').JsonValue,
      pkg.paramsSchema,
      'config/default.json',
    ),
    'config/default.json',
  );

  if (profile?.basePreset !== undefined) {
    const preset = pkg.presets[profile.basePreset];
    if (!preset) {
      fail('PROFILE_INVALID_PARAM', `Unknown basePreset ${profile.basePreset}`);
    }
    parameters = {
      ...parameters,
      ...completeParameters(
        pkg.paramsSchema,
        validateParameters(
          preset as unknown as import('./canonical').JsonValue,
          pkg.paramsSchema,
          `preset ${profile.basePreset}`,
        ),
        `preset ${profile.basePreset}`,
      ),
    };
  }

  if (profile) {
    const overrides = validateParameters(
      profile.parameters as unknown as import('./canonical').JsonValue,
      pkg.paramsSchema,
      'profile.parameters',
    );
    parameters = { ...parameters, ...overrides };
  }

  const ruleToggles: Record<string, boolean> = {};
  for (const ruleId of collectRuleIds(pkg.policy)) ruleToggles[ruleId] = true;
  if (profile) {
    const overrides = validateRuleToggles(
      profile.ruleToggles as unknown as import('./canonical').JsonValue,
      pkg.policy,
    );
    Object.assign(ruleToggles, overrides);
  }

  return { parameters, ruleToggles };
}

export function computeParamsHash(
  packageChecksum: string,
  config: EffectiveStrategyConfig,
): string {
  return sha256Checksum(
    canonicalJson({
      packageChecksum,
      effectiveParameters: config.parameters,
      effectiveToggles: config.ruleToggles,
    }),
  );
}

export function nextRevision(existing: readonly ProfileRef[], profileId: string): number {
  const revisions = existing
    .filter((item) => item.profileId === profileId)
    .map((item) => item.revision);
  return revisions.length === 0 ? 1 : Math.max(...revisions) + 1;
}

export interface CreateProfileInput {
  profileId: string;
  parameters?: Parameters;
  ruleToggles?: Record<string, boolean>;
  basePreset?: string;
  expectedRevision?: number;
  createdAt?: string;
}

export function buildProfileRevision(
  pkg: LoadedPackage,
  input: CreateProfileInput,
  existing: readonly ProfileRevision[],
): ProfileRevision {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.profileId)) {
    fail('PROFILE_INVALID_PARAM', 'profileId has an invalid format');
  }
  const sameProfile = existing.filter((item) => item.profileId === input.profileId);
  const expected = input.expectedRevision;
  if (expected !== undefined) {
    const current = sameProfile.length === 0
      ? 0
      : Math.max(...sameProfile.map((item) => item.revision));
    if (current !== expected) {
      fail(
        'PROFILE_REVISION_CONFLICT',
        `Expected revision ${expected}, current revision is ${current}`,
      );
    }
  }

  const config = resolveEffectiveConfig(pkg, {
    parameters: input.parameters ?? {},
    ruleToggles: input.ruleToggles ?? {},
    ...(input.basePreset !== undefined ? { basePreset: input.basePreset } : {}),
  });

  return {
    profileId: input.profileId,
    revision: nextRevision(sameProfile, input.profileId),
    packageRef: {
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
      checksum: pkg.checksum,
    },
    parameters: config.parameters,
    ruleToggles: config.ruleToggles,
    ...(input.basePreset !== undefined ? { basePreset: input.basePreset } : {}),
    createdAt: input.createdAt ?? new Date().toISOString(),
    paramsHash: computeParamsHash(pkg.checksum, config),
  };
}

export function profileRevisionId(profileId: string, revision: number): string {
  return `${profileId}@${revision}`;
}

export function parseProfileRevisionId(value: string): ProfileRef {
  const match = /^(.+)@(\d+)$/.exec(value);
  if (!match) {
    fail('PROFILE_INVALID_PARAM', `Invalid profileRevisionId ${value}`);
  }
  const revision = Number(match[2]);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    fail('PROFILE_INVALID_PARAM', `Invalid profile revision ${match[2]}`);
  }
  return { profileId: match[1] as string, revision };
}
