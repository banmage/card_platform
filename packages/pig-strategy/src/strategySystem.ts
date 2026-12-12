import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  type CardCode,
} from '@card-platform/pig-domain';
import {
  canonicalJson,
  sha256Checksum,
  type JsonValue,
} from '@card-platform/strategy-runtime';
import type { StrategyExtensionProfile } from './strategyProfile';
import { createStrategySession, type StrategyImplementation, type StrategySession } from './strategySession';
import { createMountSnapshot, type MountSnapshot } from './mountSnapshot';
import {
  compileSignalRuntime,
  type MountedSignalRuntime,
  type SignalImplementationRegistry,
  type SignalMountMode,
} from './signalRuntime';
import type { SignalSystem, SignalSystemVersion } from './signalSystem';

/**
 * Versioned, editable strategy systems.
 *
 * A system is the stable identity (for example the built-in `O` system). Each
 * version of a system bundles one base implementation (`v15-core`/`baseline`)
 * with an ordered list of named, natural-language lighting/play policies plus
 * optional trust weights for public signals. Policies compile to the bounded
 * `StrategyExtensionProfile` that the runtime already understands, so mounting
 * a system never forks the rules or settlement code.
 *
 * Signals themselves are defined by a separate versioned signal system; a
 * strategy version only says how much it trusts each stable `signalId`.
 */
export const STRATEGY_SYSTEM_SCHEMA_VERSION = 2 as const;
export const ORIGINAL_STRATEGY_SYSTEM_ID = 'o.original';

const SYSTEM_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const POLICY_ID_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
const SIGNAL_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const MAX_BIAS = 5;
const MAX_NAME = 128;
const MAX_DESCRIPTION = 512;

export type StrategyPolicyPhase = 'LIGHTING' | 'PLAY';
export type PlayBiasKey = 'preserveKeyCards' | 'preferLowerRank' | 'dumpPenalty';

export type StrategyPolicyEffect =
  | { readonly kind: 'LIGHTING_BIAS'; readonly card: CardCode; readonly weight: number }
  | { readonly kind: 'PLAY_BIAS'; readonly key: PlayBiasKey; readonly weight: number };

/** A strategy version's trust in one stable signal id. */
export interface SignalTrustBinding {
  readonly signalId: string;
  /** 0..5; 0 means log-only / no influence. */
  readonly weight: number;
}

export interface StrategyPolicy {
  readonly id: string;
  readonly name: string;
  /** Natural-language description shown in the editor and in match audits. */
  readonly description: string;
  readonly phase: StrategyPolicyPhase;
  readonly enabled: boolean;
  readonly effect: StrategyPolicyEffect;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StrategyPolicyDraft {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly phase: StrategyPolicyPhase;
  readonly enabled?: boolean;
  readonly effect: StrategyPolicyEffect;
}

export interface StrategySystemSource {
  readonly kind: 'ORIGINAL' | 'TRAINED' | 'MANUAL';
  readonly trainingJobId?: string;
  readonly suiteSeed?: string;
  readonly deals?: number;
  readonly systemA?: StrategyImplementation;
  readonly systemB?: StrategyImplementation;
  readonly adoptedSystem?: 'A' | 'B';
  readonly deltaDealMean?: number;
  readonly bootstrapLower?: number;
  readonly bootstrapUpper?: number;
  /** Set when this version was derived from an earlier version by an edit. */
  readonly derivedFromVersion?: number;
}

export interface StrategySystemVersion {
  readonly schemaVersion: typeof STRATEGY_SYSTEM_SCHEMA_VERSION;
  readonly version: number;
  readonly label: string;
  readonly description: string;
  readonly baseImplementation: StrategyImplementation;
  readonly policies: readonly StrategyPolicy[];
  readonly signalTrust: readonly SignalTrustBinding[];
  readonly source: StrategySystemSource;
  readonly createdAt: string;
  readonly configHash: string;
}

export interface StrategySystem {
  readonly schemaVersion: typeof STRATEGY_SYSTEM_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly versions: readonly StrategySystemVersion[];
}

export interface CreateStrategyVersionInput {
  readonly label: string;
  readonly description: string;
  readonly baseImplementation: StrategyImplementation;
  readonly policies: readonly StrategyPolicyDraft[];
  readonly signalTrust?: readonly SignalTrustBinding[];
  readonly source: StrategySystemSource;
  readonly createdAt?: string;
}

export interface CreateStrategySystemInput {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: CreateStrategyVersionInput;
  readonly createdAt?: string;
}

export interface PolicyPatch {
  readonly name?: string;
  readonly description?: string;
  readonly phase?: StrategyPolicyPhase;
  readonly enabled?: boolean;
  readonly effect?: StrategyPolicyEffect;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string') throw new TypeError(`${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new TypeError(`${label} must not be empty`);
  if (trimmed.length > max) throw new RangeError(`${label} must be at most ${max} characters`);
  return trimmed;
}

function bounded(value: unknown, label: string, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
  if (value < minimum || value > maximum) {
    throw new RangeError(`${label} must be between ${minimum} and ${maximum}`);
  }
  return value;
}

function isKeyCard(value: number): value is CardCode {
  return value === PIG || value === SHEEP || value === TRANSFORMER || value === HEART_A;
}

const PLAY_BIAS_KEYS: readonly PlayBiasKey[] = [
  'preserveKeyCards',
  'preferLowerRank',
  'dumpPenalty',
];

function readEffect(value: unknown): StrategyPolicyEffect {
  if (!isRecord(value)) throw new TypeError('Policy effect must be an object');
  if (value.kind === 'LIGHTING_BIAS') {
    if (typeof value.card !== 'number' || !isKeyCard(value.card)) {
      throw new TypeError('LIGHTING_BIAS.card must be pig, sheep, transformer or heart A');
    }
    return {
      kind: 'LIGHTING_BIAS',
      card: value.card,
      weight: bounded(value.weight, 'LIGHTING_BIAS.weight', 0, MAX_BIAS),
    };
  }
  if (value.kind === 'PLAY_BIAS') {
    if (!PLAY_BIAS_KEYS.includes(value.key as PlayBiasKey)) {
      throw new TypeError(`PLAY_BIAS.key must be one of ${PLAY_BIAS_KEYS.join(', ')}`);
    }
    return {
      kind: 'PLAY_BIAS',
      key: value.key as PlayBiasKey,
      weight: bounded(value.weight, 'PLAY_BIAS.weight', -MAX_BIAS, MAX_BIAS),
    };
  }
  throw new TypeError('Unsupported policy effect kind');
}

function assertPhaseMatchesEffect(phase: StrategyPolicyPhase, effect: StrategyPolicyEffect): void {
  if (effect.kind === 'LIGHTING_BIAS' && phase !== 'LIGHTING') {
    throw new TypeError('LIGHTING_BIAS policies must use the LIGHTING phase');
  }
  if (effect.kind === 'PLAY_BIAS' && phase !== 'PLAY') {
    throw new TypeError('PLAY_BIAS policies must use the PLAY phase');
  }
}

function buildPolicy(
  draft: StrategyPolicyDraft,
  at: string,
  seen: Set<string>,
): StrategyPolicy {
  if (typeof draft.id !== 'string' || !POLICY_ID_PATTERN.test(draft.id)) {
    throw new TypeError(
      'Policy id must use lowercase letters, digits, dot, underscore or hyphen',
    );
  }
  if (seen.has(draft.id)) throw new TypeError(`Duplicate policy id: ${draft.id}`);
  seen.add(draft.id);
  if (draft.phase !== 'LIGHTING' && draft.phase !== 'PLAY') {
    throw new TypeError(`Unsupported policy phase: ${String(draft.phase)}`);
  }
  const effect = readEffect(draft.effect);
  assertPhaseMatchesEffect(draft.phase, effect);
  return Object.freeze({
    id: draft.id,
    name: text(draft.name, 'Policy name', MAX_NAME),
    description: text(draft.description, 'Policy description', MAX_DESCRIPTION),
    phase: draft.phase,
    enabled: draft.enabled ?? true,
    effect,
    createdAt: at,
    updatedAt: at,
  });
}

function policyDraftFrom(policy: StrategyPolicy): StrategyPolicyDraft {
  return {
    id: policy.id,
    name: policy.name,
    description: policy.description,
    phase: policy.phase,
    enabled: policy.enabled,
    effect: policy.effect,
  };
}

function buildPolicies(
  drafts: readonly StrategyPolicyDraft[],
  at: string,
): readonly StrategyPolicy[] {
  if (!Array.isArray(drafts)) throw new TypeError('policies must be an array');
  const seen = new Set<string>();
  return Object.freeze(drafts.map((draft) => buildPolicy(draft, at, seen)));
}

function buildSignalTrust(
  bindings: readonly SignalTrustBinding[] = [],
): readonly SignalTrustBinding[] {
  if (!Array.isArray(bindings)) throw new TypeError('signalTrust must be an array');
  const seen = new Set<string>();
  const result: SignalTrustBinding[] = [];
  for (const binding of bindings) {
    if (typeof binding.signalId !== 'string' || !SIGNAL_ID_PATTERN.test(binding.signalId)) {
      throw new TypeError('signalTrust.signalId has an invalid format');
    }
    if (seen.has(binding.signalId)) {
      throw new TypeError(`Duplicate signal trust id: ${binding.signalId}`);
    }
    seen.add(binding.signalId);
    if (!Number.isSafeInteger(binding.weight)) {
      throw new TypeError(`signalTrust.${binding.signalId}.weight must be an integer`);
    }
    if (binding.weight < 0 || binding.weight > MAX_BIAS) {
      throw new RangeError(
        `signalTrust.${binding.signalId}.weight must be between 0 and ${MAX_BIAS}`,
      );
    }
    result.push(Object.freeze({ signalId: binding.signalId, weight: binding.weight }));
  }
  return Object.freeze(
    result.sort((left, right) => (left.signalId < right.signalId ? -1 : 1)),
  );
}

export function computeStrategyVersionConfigHash(
  systemId: string,
  version: number,
  baseImplementation: StrategyImplementation,
  policies: readonly StrategyPolicy[],
  signalTrust: readonly SignalTrustBinding[] = [],
): string {
  const payload = {
    systemId,
    version,
    baseImplementation,
    policies: policies.map((policy) => ({
      id: policy.id,
      name: policy.name,
      description: policy.description,
      phase: policy.phase,
      enabled: policy.enabled,
      effect: policy.effect,
    })),
    signalTrust: signalTrust.map((binding) => ({
      signalId: binding.signalId,
      weight: binding.weight,
    })),
  };
  return sha256Checksum(canonicalJson(payload as unknown as JsonValue));
}

function buildVersion(
  systemId: string,
  version: number,
  input: CreateStrategyVersionInput,
): StrategySystemVersion {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError('Strategy version must be a positive integer');
  }
  if (input.baseImplementation !== 'baseline' && input.baseImplementation !== 'v15-core') {
    throw new TypeError(`Unsupported base implementation: ${String(input.baseImplementation)}`);
  }
  const at = input.createdAt ?? new Date().toISOString();
  const policies = buildPolicies(input.policies, at);
  const signalTrust = buildSignalTrust(input.signalTrust ?? []);
  return Object.freeze({
    schemaVersion: STRATEGY_SYSTEM_SCHEMA_VERSION,
    version,
    label: text(input.label, 'Version label', MAX_NAME),
    description: text(input.description, 'Version description', MAX_DESCRIPTION),
    baseImplementation: input.baseImplementation,
    policies,
    signalTrust,
    source: Object.freeze({ ...input.source }),
    createdAt: at,
    configHash: computeStrategyVersionConfigHash(
      systemId,
      version,
      input.baseImplementation,
      policies,
      signalTrust,
    ),
  });
}

function assertSystemId(id: string): void {
  if (!SYSTEM_ID_PATTERN.test(id)) {
    throw new TypeError(
      'Strategy system id must use lowercase letters, digits, dot, underscore or hyphen',
    );
  }
}

export function createStrategySystem(input: CreateStrategySystemInput): StrategySystem {
  assertSystemId(input.id);
  const at = input.createdAt ?? new Date().toISOString();
  const version = buildVersion(input.id, 1, {
    ...input.version,
    createdAt: input.version.createdAt ?? at,
  });
  return Object.freeze({
    schemaVersion: STRATEGY_SYSTEM_SCHEMA_VERSION,
    id: input.id,
    name: text(input.name, 'System name', MAX_NAME),
    description: text(input.description, 'System description', MAX_DESCRIPTION),
    createdAt: at,
    updatedAt: at,
    versions: Object.freeze([version]),
  });
}

export function latestStrategyVersion(system: StrategySystem): StrategySystemVersion {
  const version = system.versions[system.versions.length - 1];
  if (!version) throw new RangeError(`Strategy system ${system.id} has no versions`);
  return version;
}

export function findStrategyVersion(
  system: StrategySystem,
  version: number,
): StrategySystemVersion {
  const found = system.versions.find((item) => item.version === version);
  if (!found) {
    throw new RangeError(`Strategy system ${system.id} has no version ${version}`);
  }
  return found;
}

export function appendStrategyVersion(
  system: StrategySystem,
  input: CreateStrategyVersionInput,
): StrategySystem {
  const next = Math.max(...system.versions.map((item) => item.version)) + 1;
  const version = buildVersion(system.id, next, input);
  return Object.freeze({
    ...system,
    updatedAt: version.createdAt,
    versions: Object.freeze([...system.versions, version]),
  });
}

function revisePolicies(
  system: StrategySystem,
  versionNumber: number,
  policies: readonly StrategyPolicyDraft[],
  label: string,
  description: string,
  signalTrust?: readonly SignalTrustBinding[],
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  const next = Math.max(...system.versions.map((item) => item.version)) + 1;
  return appendStrategyVersion(system, {
    label: label || `${base.label} · 修订 ${next}`,
    description: description || base.description,
    baseImplementation: base.baseImplementation,
    policies,
    signalTrust: signalTrust ?? base.signalTrust,
    source: {
      ...base.source,
      kind: base.source.kind === 'ORIGINAL' ? 'MANUAL' : base.source.kind,
      derivedFromVersion: versionNumber,
    },
  });
}

export function addStrategyPolicy(
  system: StrategySystem,
  versionNumber: number,
  draft: StrategyPolicyDraft,
  options: { readonly label?: string; readonly description?: string } = {},
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  return revisePolicies(
    system,
    versionNumber,
    [...base.policies.map(policyDraftFrom), draft],
    options.label ?? `${base.label} · 新增策略`,
    options.description ?? base.description,
  );
}

export function updateStrategyPolicy(
  system: StrategySystem,
  versionNumber: number,
  policyId: string,
  patch: PolicyPatch,
  options: { readonly label?: string; readonly description?: string } = {},
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  if (!base.policies.some((policy) => policy.id === policyId)) {
    throw new RangeError(`Policy ${policyId} does not exist in version ${versionNumber}`);
  }
  const drafts = base.policies.map((policy) => {
    if (policy.id !== policyId) return policyDraftFrom(policy);
    return {
      ...policyDraftFrom(policy),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.phase !== undefined ? { phase: patch.phase } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.effect !== undefined ? { effect: patch.effect } : {}),
    };
  });
  return revisePolicies(
    system,
    versionNumber,
    drafts,
    options.label ?? `${base.label} · 编辑 ${policyId}`,
    options.description ?? base.description,
  );
}

export function deleteStrategyPolicy(
  system: StrategySystem,
  versionNumber: number,
  policyId: string,
  options: { readonly label?: string; readonly description?: string } = {},
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  const drafts = base.policies.filter((policy) => policy.id !== policyId).map(policyDraftFrom);
  if (drafts.length === base.policies.length) {
    throw new RangeError(`Policy ${policyId} does not exist in version ${versionNumber}`);
  }
  return revisePolicies(
    system,
    versionNumber,
    drafts,
    options.label ?? `${base.label} · 删除 ${policyId}`,
    options.description ?? base.description,
  );
}

export interface CompiledPolicyBias {
  readonly lightingBias: Readonly<Partial<Record<CardCode, number>>>;
  readonly playBias: Readonly<{
    preserveKeyCards: number;
    preferLowerRank: number;
    dumpPenalty: number;
  }>;
}

/**
 * Sums enabled lighting/play policies into the bounded extension profile.
 * Policy weights are additive so independent policies stay independently
 * editable and deletable; the result is clamped to the profile's range.
 */
export function compileStrategyPolicyBias(
  version: StrategySystemVersion,
): CompiledPolicyBias {
  const lightingBias: Partial<Record<CardCode, number>> = {};
  const playBias = {
    preserveKeyCards: 0,
    preferLowerRank: 0,
    dumpPenalty: 0,
  };
  for (const policy of version.policies) {
    if (!policy.enabled) continue;
    const effect = policy.effect;
    if (effect.kind === 'LIGHTING_BIAS') {
      lightingBias[effect.card] = Math.min(
        MAX_BIAS,
        (lightingBias[effect.card] ?? 0) + effect.weight,
      );
    } else {
      playBias[effect.key] = Math.max(
        -MAX_BIAS,
        Math.min(MAX_BIAS, playBias[effect.key] + effect.weight),
      );
    }
  }
  return Object.freeze({
    lightingBias: Object.freeze(lightingBias),
    playBias: Object.freeze(playBias),
  });
}

/** Compiles a strategy version's `signalTrust` into a sorted bias map. */
export function compileSignalTrust(
  version: StrategySystemVersion,
): Readonly<Partial<Record<string, number>>> {
  const result: Partial<Record<string, number>> = {};
  for (const binding of version.signalTrust) {
    result[binding.signalId] = Math.min(
      MAX_BIAS,
      (result[binding.signalId] ?? 0) + binding.weight,
    );
  }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(result).sort(([left], [right]) => (left < right ? -1 : 1)),
    ),
  );
}

export function addSignalTrust(
  system: StrategySystem,
  versionNumber: number,
  binding: SignalTrustBinding,
  options: { readonly label?: string; readonly description?: string } = {},
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  return revisePolicies(
    system,
    versionNumber,
    base.policies.map(policyDraftFrom),
    options.label ?? `${base.label} · 新增信号信任 ${binding.signalId}`,
    options.description ?? base.description,
    [...base.signalTrust, binding],
  );
}

export function updateSignalTrust(
  system: StrategySystem,
  versionNumber: number,
  signalId: string,
  patch: { readonly weight?: number },
  options: { readonly label?: string; readonly description?: string } = {},
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  if (!base.signalTrust.some((binding) => binding.signalId === signalId)) {
    throw new RangeError(`Signal trust ${signalId} does not exist in version ${versionNumber}`);
  }
  const next = base.signalTrust.map((binding) =>
    binding.signalId === signalId
      ? { signalId: binding.signalId, weight: patch.weight ?? binding.weight }
      : binding,
  );
  return revisePolicies(
    system,
    versionNumber,
    base.policies.map(policyDraftFrom),
    options.label ?? `${base.label} · 编辑信号信任 ${signalId}`,
    options.description ?? base.description,
    next,
  );
}

export function deleteSignalTrust(
  system: StrategySystem,
  versionNumber: number,
  signalId: string,
  options: { readonly label?: string; readonly description?: string } = {},
): StrategySystem {
  const base = findStrategyVersion(system, versionNumber);
  const next = base.signalTrust.filter((binding) => binding.signalId !== signalId);
  if (next.length === base.signalTrust.length) {
    throw new RangeError(`Signal trust ${signalId} does not exist in version ${versionNumber}`);
  }
  return revisePolicies(
    system,
    versionNumber,
    base.policies.map(policyDraftFrom),
    options.label ?? `${base.label} · 删除信号信任 ${signalId}`,
    options.description ?? base.description,
    next,
  );
}

export function toStrategyExtensionProfile(
  system: StrategySystem,
  version: StrategySystemVersion,
): StrategyExtensionProfile {
  const bias = compileStrategyPolicyBias(version);
  return Object.freeze({
    schemaVersion: 1,
    id: system.id,
    name: system.name,
    version: `1.0.${version.version}`,
    description: version.description,
    lightingBias: bias.lightingBias,
    playBias: bias.playBias,
    signalBias: compileSignalTrust(version),
  });
}

export async function createSessionForStrategyVersion(
  system: StrategySystem,
  version: StrategySystemVersion,
): Promise<StrategySession> {
  return createStrategySession(
    toStrategyExtensionProfile(system, version),
    version.baseImplementation,
  );
}

export interface MountedSessionBundle {
  readonly session: StrategySession;
  readonly mountedSignal: MountedSignalRuntime;
  readonly snapshot: MountSnapshot;
}

export interface MountSignalOptions {
  readonly registry?: SignalImplementationRegistry;
  /**
   * `EXPLICIT` fails when an enabled signal implementation is missing;
   * `INHERITED` degrades to `none` and records a warning.
   */
  readonly mode?: SignalMountMode;
  readonly frozenAt?: string;
}

/**
 * Mounts a concrete strategy version and signal version together, freezes the
 * pair into a `MountSnapshot`, and creates a session whose configuration hash
 * covers both halves. This is the only path that should be used at match start.
 */
export async function createSessionForMountedVersions(
  strategySystem: StrategySystem,
  strategyVersion: StrategySystemVersion,
  signalSystem: SignalSystem,
  signalVersion: SignalSystemVersion,
  options: MountSignalOptions = {},
): Promise<MountedSessionBundle> {
  const mountedSignal = compileSignalRuntime(
    signalSystem.id,
    signalVersion,
    strategyVersion,
    { registry: options.registry, mode: options.mode },
  );
  const snapshot = createMountSnapshot({
    strategySystemId: strategySystem.id,
    strategyVersion: strategyVersion.version,
    strategyConfigHash: strategyVersion.configHash,
    signalSystemId: signalSystem.id,
    signalVersion: signalVersion.version,
    signalConfigHash: signalVersion.configHash,
    hintMode: mountedSignal.hintMode,
    effectiveTrust: mountedSignal.effectiveTrust,
    warnings: mountedSignal.warnings,
    frozenAt: options.frozenAt,
  });
  const session = await createStrategySession(
    toStrategyExtensionProfile(strategySystem, strategyVersion),
    strategyVersion.baseImplementation,
    { mountedSignal, mountSnapshot: snapshot },
  );
  return { session, mountedSignal, snapshot };
}

export function strategyVersionLabel(
  system: StrategySystem,
  version: StrategySystemVersion,
): string {
  return `${system.name} · v${version.version}`;
}

export function policyEffectLabel(effect: StrategyPolicyEffect): string {
  if (effect.kind === 'LIGHTING_BIAS') {
    const card = {
      [PIG]: '猪 ♠Q',
      [SHEEP]: '羊 ♦J',
      [TRANSFORMER]: '变压器 ♣10',
      [HEART_A]: '红桃 A ♥A',
    }[effect.card] ?? `牌 ${effect.card}`;
    return `亮牌偏好 · ${card} +${effect.weight}`;
  }
  if (effect.kind === 'PLAY_BIAS') {
    const key = {
      preserveKeyCards: '保留关键牌',
      preferLowerRank: '优先低牌',
      dumpPenalty: '倾泻罚分牌',
    }[effect.key];
    return `出牌偏好 · ${key} ${effect.weight >= 0 ? '+' : ''}${effect.weight}`;
  }
  return `未知偏好`;
}

export interface TrainingStrategyInput {
  readonly systemId: string;
  readonly systemName: string;
  readonly systemDescription: string;
  readonly versionLabel: string;
  readonly versionDescription: string;
  readonly baseImplementation: StrategyImplementation;
  readonly source: StrategySystemSource;
  readonly createdAt?: string;
}

export type TrainingStrategyVersionInput = {
  readonly label: string;
  readonly description: string;
  readonly baseImplementation: StrategyImplementation;
  readonly source: StrategySystemSource;
  readonly createdAt?: string;
};

/** Builds a neutral trained version payload for appending to an existing system. */
export function createTrainedStrategyVersionInput(
  input: TrainingStrategyVersionInput,
): CreateStrategyVersionInput {
  return {
    label: input.label,
    description: input.description,
    baseImplementation: input.baseImplementation,
    policies: originalPolicyDrafts(),
    signalTrust: originalSignalTrust(),
    source: { ...input.source, kind: 'TRAINED' },
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
  };
}

/**
 * Creates the first version of a trained system. The policies start from the
 * neutral `O` policy set; the training report is recorded in `source`, and the
 * chosen A/B implementation becomes the version's base engine.
 */
export function createTrainedStrategySystem(
  input: TrainingStrategyInput,
): StrategySystem {
  return createStrategySystem({
    id: input.systemId,
    name: input.systemName,
    description: input.systemDescription,
    createdAt: input.createdAt,
    version: createTrainedStrategyVersionInput({
      label: input.versionLabel,
      description: input.versionDescription,
      source: input.source,
      createdAt: input.createdAt,
      baseImplementation: input.baseImplementation,
    }),
  });
}

function originalPolicyDrafts(): readonly StrategyPolicyDraft[] {
  return [
    {
      id: 'light.pig',
      name: '亮猪条件',
      description: '手牌持有猪 ♠Q 且基线牌型判断认为亮出安全时，亮出猪。权重越高，越倾向主动亮猪。',
      phase: 'LIGHTING',
      effect: { kind: 'LIGHTING_BIAS', card: PIG, weight: 0 },
    },
    {
      id: 'light.sheep',
      name: '亮羊条件',
      description: '手牌持有羊 ♦J 且基线牌型判断认为亮出安全时，亮出羊。权重越高，越倾向主动亮羊。',
      phase: 'LIGHTING',
      effect: { kind: 'LIGHTING_BIAS', card: SHEEP, weight: 0 },
    },
    {
      id: 'light.transformer',
      name: '亮变压器条件',
      description: '手牌持有变压器 ♣10 且基线判断认为亮出有利时，亮出变压器。',
      phase: 'LIGHTING',
      effect: { kind: 'LIGHTING_BIAS', card: TRANSFORMER, weight: 0 },
    },
    {
      id: 'light.heart-a',
      name: '亮红桃 A 条件',
      description: '手牌持有红桃 A ♥A 且基线判断认为亮出有利时，亮出红桃 A。',
      phase: 'LIGHTING',
      effect: { kind: 'LIGHTING_BIAS', card: HEART_A, weight: 0 },
    },
    {
      id: 'play.preserve-key-cards',
      name: '关键牌保留',
      description: '搭档领先或牌局尚早时，优先保留猪、羊、变压器与红桃 A，避免过早送出关键牌。',
      phase: 'PLAY',
      effect: { kind: 'PLAY_BIAS', key: 'preserveKeyCards', weight: 0 },
    },
    {
      id: 'play.prefer-lower-rank',
      name: '低牌优先',
      description: '在安全性与任务价值相同的候选中，优先打出点数更低的牌。',
      phase: 'PLAY',
      effect: { kind: 'PLAY_BIAS', key: 'preferLowerRank', weight: 0 },
    },
    {
      id: 'play.dump-penalty',
      name: '罚分牌倾泻',
      description: '非搭档领先时，优先把猪和红桃等罚分牌打给对手，而不是留在自己手里。',
      phase: 'PLAY',
      effect: { kind: 'PLAY_BIAS', key: 'dumpPenalty', weight: 0 },
    },
  ];
}

/**
 * Neutral trust list for the built-in signal catalogue: every signal is known,
 * every weight is zero, so mounting the original system is log-only.
 */
export function originalSignalTrust(): readonly SignalTrustBinding[] {
  return Object.freeze([
    { signalId: 'S-01', weight: 0 },
    { signalId: 'S-02', weight: 0 },
    { signalId: 'S-13', weight: 0 },
    { signalId: 'S-25', weight: 0 },
  ]);
}

/**
 * The merged "O system (original)". Lighting and playing policies live in the
 * same versioned container; the neutral weights reproduce the current default
 * behaviour exactly, so mounting it is safe until a user edits a policy.
 */
export function createOriginalStrategySystem(createdAt = new Date().toISOString()): StrategySystem {
  return createStrategySystem({
    id: ORIGINAL_STRATEGY_SYSTEM_ID,
    name: 'O 系统（原始）',
    description: '合并原始亮牌与出牌行为的 O 系统；所有策略都可逐条编辑、停用或删除。',
    createdAt,
    version: {
      label: '原始版本',
      description: '平台原始亮牌与出牌偏好，权重为零时等价于内置默认策略；信号默认只记录。',
      baseImplementation: 'v15-core',
      policies: originalPolicyDrafts(),
      signalTrust: originalSignalTrust(),
      source: { kind: 'ORIGINAL' },
      createdAt,
    },
  });
}

function readPolicy(value: unknown): StrategyPolicy {
  if (!isRecord(value)) throw new TypeError('Policy must be an object');
  const effect = readEffect(value.effect);
  const phase = value.phase;
  if (phase !== 'LIGHTING' && phase !== 'PLAY') {
    throw new TypeError(`Unsupported policy phase: ${String(phase)}`);
  }
  assertPhaseMatchesEffect(phase, effect);
  if (typeof value.id !== 'string' || !POLICY_ID_PATTERN.test(value.id)) {
    throw new TypeError('Policy id has an invalid format');
  }
  return Object.freeze({
    id: value.id,
    name: text(value.name, 'Policy name', MAX_NAME),
    description: text(value.description, 'Policy description', MAX_DESCRIPTION),
    phase,
    enabled: value.enabled !== false,
    effect,
    createdAt: text(value.createdAt, 'Policy createdAt', 64),
    updatedAt: text(value.updatedAt, 'Policy updatedAt', 64),
  });
}

function readVersion(value: unknown, systemId: string): StrategySystemVersion {
  if (!isRecord(value)) throw new TypeError('Version must be an object');
  if (!Number.isSafeInteger(value.version) || (value.version as number) < 1) {
    throw new TypeError('Version number must be a positive integer');
  }
  const version = value.version as number;
  const baseImplementation = value.baseImplementation;
  if (baseImplementation !== 'baseline' && baseImplementation !== 'v15-core') {
    throw new TypeError(`Unsupported base implementation: ${String(baseImplementation)}`);
  }
  if (!Array.isArray(value.policies)) throw new TypeError('Version policies must be an array');
  const seen = new Set<string>();
  const policies: StrategyPolicy[] = value.policies.map((item) => {
    const policy = readPolicy(item);
    if (seen.has(policy.id)) throw new TypeError(`Duplicate policy id: ${policy.id}`);
    seen.add(policy.id);
    return policy;
  });
  if (!isRecord(value.source)) throw new TypeError('Version source must be an object');
  const source: StrategySystemSource = {
    kind:
      value.source.kind === 'ORIGINAL' || value.source.kind === 'TRAINED'
        ? value.source.kind
        : 'MANUAL',
    ...(typeof value.source.trainingJobId === 'string'
      ? { trainingJobId: value.source.trainingJobId }
      : {}),
    ...(typeof value.source.suiteSeed === 'string' ? { suiteSeed: value.source.suiteSeed } : {}),
    ...(typeof value.source.deals === 'number' ? { deals: value.source.deals } : {}),
    ...(value.source.systemA === 'v15-core' || value.source.systemA === 'baseline'
      ? { systemA: value.source.systemA }
      : {}),
    ...(value.source.systemB === 'v15-core' || value.source.systemB === 'baseline'
      ? { systemB: value.source.systemB }
      : {}),
    ...(value.source.adoptedSystem === 'A' || value.source.adoptedSystem === 'B'
      ? { adoptedSystem: value.source.adoptedSystem }
      : {}),
    ...(typeof value.source.deltaDealMean === 'number'
      ? { deltaDealMean: value.source.deltaDealMean }
      : {}),
    ...(typeof value.source.bootstrapLower === 'number'
      ? { bootstrapLower: value.source.bootstrapLower }
      : {}),
    ...(typeof value.source.bootstrapUpper === 'number'
      ? { bootstrapUpper: value.source.bootstrapUpper }
      : {}),
    ...(Number.isSafeInteger(value.source.derivedFromVersion)
      ? { derivedFromVersion: value.source.derivedFromVersion as number }
      : {}),
  };
  const createdAt = text(value.createdAt, 'Version createdAt', 64);
  const signalTrust = buildSignalTrust(
    value.signalTrust === undefined
      ? []
      : Array.isArray(value.signalTrust)
        ? (value.signalTrust as readonly SignalTrustBinding[])
        : (() => {
            throw new TypeError('Version signalTrust must be an array');
          })(),
  );
  const configHash =
    typeof value.configHash === 'string' && value.configHash.length > 0
      ? value.configHash
      : computeStrategyVersionConfigHash(
          systemId,
          version,
          baseImplementation,
          policies,
          signalTrust,
        );
  return Object.freeze({
    schemaVersion: STRATEGY_SYSTEM_SCHEMA_VERSION,
    version,
    label: text(value.label, 'Version label', MAX_NAME),
    description: text(value.description, 'Version description', MAX_DESCRIPTION),
    baseImplementation,
    policies: Object.freeze(policies),
    signalTrust,
    source: Object.freeze(source),
    createdAt,
    configHash,
  });
}

function readSystem(value: unknown): StrategySystem {
  if (!isRecord(value)) throw new TypeError('Strategy system must be an object');
  if (typeof value.id !== 'string') throw new TypeError('System id must be a string');
  assertSystemId(value.id);
  if (!Array.isArray(value.versions) || value.versions.length === 0) {
    throw new TypeError('Strategy system must have at least one version');
  }
  const versions = value.versions
    .map((item) => readVersion(item, value.id as string))
    .sort((left, right) => left.version - right.version);
  const seen = new Set<number>();
  for (const version of versions) {
    if (seen.has(version.version)) throw new TypeError(`Duplicate version ${version.version}`);
    seen.add(version.version);
  }
  if (versions[0]?.version !== 1) {
    throw new TypeError(`Strategy system ${value.id} must start at version 1`);
  }
  const createdAt = text(value.createdAt, 'System createdAt', 64);
  return Object.freeze({
    schemaVersion: STRATEGY_SYSTEM_SCHEMA_VERSION,
    id: value.id,
    name: text(value.name, 'System name', MAX_NAME),
    description: text(value.description, 'System description', MAX_DESCRIPTION),
    createdAt,
    updatedAt: text(value.updatedAt, 'System updatedAt', 64),
    versions: Object.freeze(versions),
  });
}

/**
 * In-memory registry for strategy systems. Browser persistence is layered on
 * top by `apps/web/src/strategySystems.ts`; Node callers can use `toJson`
 * directly. The original O system is protected from deletion.
 */
export class StrategySystemStore {
  private readonly systems = new Map<string, StrategySystem>();

  constructor(initial: readonly StrategySystem[] = []) {
    for (const system of initial) this.put(system);
  }

  static withOriginal(): StrategySystemStore {
    return new StrategySystemStore([createOriginalStrategySystem()]);
  }

  static fromJson(raw: string): StrategySystemStore {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new SyntaxError(
        `Invalid strategy system store JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.systems)) {
      throw new TypeError('Strategy system store must contain a systems array');
    }
    const store = new StrategySystemStore(parsed.systems.map(readSystem));
    if (!store.get(ORIGINAL_STRATEGY_SYSTEM_ID)) {
      store.put(createOriginalStrategySystem());
    }
    return store;
  }

  private put(system: StrategySystem): void {
    const validated = readSystem(system);
    if (this.systems.has(validated.id)) {
      throw new Error(`Strategy system ${validated.id} already exists`);
    }
    this.systems.set(validated.id, validated);
  }

  list(): StrategySystem[] {
    return [...this.systems.values()].sort((left, right) => {
      if (left.id === ORIGINAL_STRATEGY_SYSTEM_ID) return -1;
      if (right.id === ORIGINAL_STRATEGY_SYSTEM_ID) return 1;
      return right.updatedAt.localeCompare(left.updatedAt);
    });
  }

  get(id: string): StrategySystem | undefined {
    return this.systems.get(id);
  }

  require(id: string): StrategySystem {
    const system = this.systems.get(id);
    if (!system) throw new RangeError(`Unknown strategy system: ${id}`);
    return system;
  }

  add(system: StrategySystem): StrategySystem {
    const validated = readSystem(system);
    if (this.systems.has(validated.id)) {
      throw new Error(`Strategy system ${validated.id} already exists`);
    }
    this.systems.set(validated.id, validated);
    return validated;
  }

  replace(system: StrategySystem): StrategySystem {
    const validated = readSystem(system);
    if (!this.systems.has(validated.id)) {
      throw new RangeError(`Unknown strategy system: ${validated.id}`);
    }
    this.systems.set(validated.id, validated);
    return validated;
  }

  create(input: CreateStrategySystemInput): StrategySystem {
    return this.add(createStrategySystem(input));
  }

  appendVersion(systemId: string, input: CreateStrategyVersionInput): StrategySystem {
    return this.replace(appendStrategyVersion(this.require(systemId), input));
  }

  addPolicy(
    systemId: string,
    version: number,
    draft: StrategyPolicyDraft,
    options: { readonly label?: string; readonly description?: string } = {},
  ): StrategySystem {
    return this.replace(addStrategyPolicy(this.require(systemId), version, draft, options));
  }

  updatePolicy(
    systemId: string,
    version: number,
    policyId: string,
    patch: PolicyPatch,
    options: { readonly label?: string; readonly description?: string } = {},
  ): StrategySystem {
    return this.replace(
      updateStrategyPolicy(this.require(systemId), version, policyId, patch, options),
    );
  }

  deletePolicy(
    systemId: string,
    version: number,
    policyId: string,
    options: { readonly label?: string; readonly description?: string } = {},
  ): StrategySystem {
    return this.replace(
      deleteStrategyPolicy(this.require(systemId), version, policyId, options),
    );
  }

  addSignalTrust(
    systemId: string,
    version: number,
    binding: SignalTrustBinding,
    options: { readonly label?: string; readonly description?: string } = {},
  ): StrategySystem {
    return this.replace(
      addSignalTrust(this.require(systemId), version, binding, options),
    );
  }

  updateSignalTrust(
    systemId: string,
    version: number,
    signalId: string,
    patch: { readonly weight?: number },
    options: { readonly label?: string; readonly description?: string } = {},
  ): StrategySystem {
    return this.replace(
      updateSignalTrust(this.require(systemId), version, signalId, patch, options),
    );
  }

  deleteSignalTrust(
    systemId: string,
    version: number,
    signalId: string,
    options: { readonly label?: string; readonly description?: string } = {},
  ): StrategySystem {
    return this.replace(
      deleteSignalTrust(this.require(systemId), version, signalId, options),
    );
  }

  deleteVersion(systemId: string, version: number): StrategySystem {
    const system = this.require(systemId);
    if (version === 1) {
      throw new RangeError('Version 1 is the identity baseline and cannot be deleted');
    }
    if (system.versions.length <= 1) {
      throw new RangeError('A strategy system must keep at least one version');
    }
    const versions = system.versions.filter((item) => item.version !== version);
    if (versions.length === system.versions.length) {
      throw new RangeError(`Strategy system ${systemId} has no version ${version}`);
    }
    return this.replace({
      ...system,
      updatedAt: new Date().toISOString(),
      versions,
    });
  }

  delete(systemId: string): void {
    if (systemId === ORIGINAL_STRATEGY_SYSTEM_ID) {
      throw new Error('The original O system is built in and cannot be deleted');
    }
    if (!this.systems.delete(systemId)) {
      throw new RangeError(`Unknown strategy system: ${systemId}`);
    }
  }

  toJson(): string {
    return JSON.stringify({
      schemaVersion: STRATEGY_SYSTEM_SCHEMA_VERSION,
      systems: this.list(),
    });
  }
}
