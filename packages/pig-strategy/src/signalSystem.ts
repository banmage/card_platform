import {
  canonicalJson,
  sha256Checksum,
  type JsonValue,
} from '@card-platform/strategy-runtime';

/**
 * Versioned, editable signal systems.
 *
 * A signal system is the stable identity of a public-information signal
 * catalogue (for example the built-in `s.o-original`). Each version bundles a
 * `hintMode`, a list of named signal definitions and shared parameters.
 *
 * Signal systems are deliberately separate from strategy systems:
 * - a strategy system answers "how to light and play";
 * - a signal system answers "how to read/express public signals";
 * - trust weights live in the strategy version (`signalTrust`), not here.
 *
 * Signals never change legal cards, scoring, settlement or hidden information.
 */
export const SIGNAL_SYSTEM_SCHEMA_VERSION = 1 as const;
export const ORIGINAL_SIGNAL_SYSTEM_ID = 's.o-original';
export const NATIVE_SIGNAL_IMPLEMENTATION_ID = 'v15-native-signals';

const SYSTEM_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SIGNAL_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const IMPLEMENTATION_ID_PATTERN = /^[a-z][a-z0-9._-]{0,63}$/;
const PARAMETER_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const MAX_NAME = 128;
const MAX_DESCRIPTION = 512;
const MAX_TEXT = 512;
const MAX_EXPIRES_IN_TRICKS = 99;

export type SignalDirection = 'SEND' | 'READ' | 'BOTH';
export type SignalHintMode = 'NONE' | 'PUBLIC_HINTS';

export interface SignalDefinition {
  readonly id: string;
  readonly name: string;
  /** Natural-language description shown in the editor and in match audits. */
  readonly description: string;
  /** Code-registry key used to resolve the runnable implementation. */
  readonly implementationId: string;
  readonly direction: SignalDirection;
  /** Public facts that justify the signal; hidden hands are forbidden. */
  readonly publicBasis: string;
  readonly defaultConfidence: number;
  readonly confidenceParams: Readonly<Record<string, number>>;
  readonly revokeCondition: string;
  readonly expiresInTricks?: number;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SignalDefinitionDraft {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly implementationId: string;
  readonly direction: SignalDirection;
  readonly publicBasis: string;
  readonly defaultConfidence: number;
  readonly confidenceParams?: Readonly<Record<string, number>>;
  readonly revokeCondition: string;
  readonly expiresInTricks?: number;
  readonly enabled?: boolean;
}

/**
 * Internal draft shape used when revising an existing version. It carries the
 * original `createdAt` so an untouched signal keeps its creation time while the
 * new version snapshot records a fresh `updatedAt`.
 */
interface StoredSignalDraft extends SignalDefinitionDraft {
  readonly createdAt?: string;
}

export interface SignalSystemSource {
  readonly kind: 'ORIGINAL' | 'MANUAL' | 'TRAINED';
  readonly trainingJobId?: string;
  readonly suiteSeed?: string;
  readonly deals?: number;
  /** Set when this version was derived from an earlier version by an edit. */
  readonly derivedFromVersion?: number;
}

export interface SignalSystemVersion {
  readonly schemaVersion: typeof SIGNAL_SYSTEM_SCHEMA_VERSION;
  readonly version: number;
  readonly label: string;
  readonly description: string;
  readonly hintMode: SignalHintMode;
  readonly signals: readonly SignalDefinition[];
  readonly parameters: Readonly<Record<string, number>>;
  readonly source: SignalSystemSource;
  readonly createdAt: string;
  readonly configHash: string;
}

export interface SignalSystem {
  readonly schemaVersion: typeof SIGNAL_SYSTEM_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly versions: readonly SignalSystemVersion[];
}

export interface CreateSignalVersionInput {
  readonly label: string;
  readonly description: string;
  readonly hintMode: SignalHintMode;
  readonly signals: readonly SignalDefinitionDraft[];
  readonly parameters?: Readonly<Record<string, number>>;
  readonly source: SignalSystemSource;
  readonly createdAt?: string;
}

export interface CreateSignalSystemInput {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: CreateSignalVersionInput;
  readonly createdAt?: string;
}

export interface SignalPatch {
  readonly name?: string;
  readonly description?: string;
  readonly direction?: SignalDirection;
  readonly publicBasis?: string;
  readonly defaultConfidence?: number;
  readonly confidenceParams?: Readonly<Record<string, number>>;
  readonly revokeCondition?: string;
  readonly expiresInTricks?: number;
  readonly enabled?: boolean;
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

function integer(value: unknown, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value)) throw new TypeError(`${label} must be an integer`);
  if ((value as number) < minimum || (value as number) > maximum) {
    throw new RangeError(`${label} must be between ${minimum} and ${maximum}`);
  }
  return value as number;
}

function readNumberRecord(
  value: unknown,
  label: string,
): Readonly<Record<string, number>> {
  if (value === undefined) return Object.freeze({});
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);
  const result: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!PARAMETER_KEY_PATTERN.test(key)) {
      throw new TypeError(`${label}.${key} has an invalid format`);
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new TypeError(`${label}.${key} must be a finite number`);
    }
    result[key] = raw;
  }
  return Object.freeze(result);
}

function sortedRecord(
  value: Readonly<Record<string, number>>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)),
  );
}

/**
 * Canonical JSON rejects non-integer numbers, but confidence values are
 * fractional. Hash them as their stable decimal string form so the payload
 * stays canonical without losing precision.
 */
function hashNumber(value: number): string {
  return Object.is(value, -0) ? '0' : String(value);
}

function encodedRecord(
  value: Readonly<Record<string, number>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(sortedRecord(value)).map(([key, raw]) => [key, hashNumber(raw)]),
  );
}

function readDirection(value: unknown): SignalDirection {
  if (value !== 'SEND' && value !== 'READ' && value !== 'BOTH') {
    throw new TypeError('Signal direction must be SEND, READ or BOTH');
  }
  return value;
}

function readHintMode(value: unknown): SignalHintMode {
  if (value !== 'NONE' && value !== 'PUBLIC_HINTS') {
    throw new TypeError('Signal hintMode must be NONE or PUBLIC_HINTS');
  }
  return value;
}

function readImplementationId(value: unknown): string {
  if (typeof value !== 'string' || !IMPLEMENTATION_ID_PATTERN.test(value)) {
    throw new TypeError('Signal implementationId has an invalid format');
  }
  return value;
}

function readExpires(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  return integer(value, 'Signal expiresInTricks', 1, MAX_EXPIRES_IN_TRICKS);
}

function readSignalDefinition(value: unknown): SignalDefinition {
  if (!isRecord(value)) throw new TypeError('Signal definition must be an object');
  if (typeof value.id !== 'string' || !SIGNAL_ID_PATTERN.test(value.id)) {
    throw new TypeError('Signal id has an invalid format');
  }
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') {
    throw new TypeError('Signal enabled must be a boolean');
  }
  const expiresInTricks = readExpires(value.expiresInTricks);
  return Object.freeze({
    id: value.id,
    name: text(value.name, 'Signal name', MAX_NAME),
    description: text(value.description, 'Signal description', MAX_DESCRIPTION),
    implementationId: readImplementationId(value.implementationId),
    direction: readDirection(value.direction),
    publicBasis: text(value.publicBasis, 'Signal publicBasis', MAX_TEXT),
    defaultConfidence: bounded(value.defaultConfidence, 'Signal defaultConfidence', 0, 1),
    confidenceParams: readNumberRecord(value.confidenceParams, 'Signal confidenceParams'),
    revokeCondition: text(value.revokeCondition, 'Signal revokeCondition', MAX_TEXT),
    ...(expiresInTricks === undefined ? {} : { expiresInTricks }),
    enabled: value.enabled ?? true,
    createdAt: text(value.createdAt, 'Signal createdAt', 64),
    updatedAt: text(value.updatedAt, 'Signal updatedAt', 64),
  });
}

function buildSignalDefinition(
  draft: StoredSignalDraft,
  at: string,
  seen: Set<string>,
): SignalDefinition {
  if (typeof draft.id !== 'string' || !SIGNAL_ID_PATTERN.test(draft.id)) {
    throw new TypeError(
      'Signal id must start with a letter and use letters, digits, dot, underscore or hyphen',
    );
  }
  if (seen.has(draft.id)) throw new TypeError(`Duplicate signal id: ${draft.id}`);
  seen.add(draft.id);
  if (draft.enabled !== undefined && typeof draft.enabled !== 'boolean') {
    throw new TypeError('Signal enabled must be a boolean');
  }
  const expiresInTricks = readExpires(draft.expiresInTricks);
  return Object.freeze({
    id: draft.id,
    name: text(draft.name, 'Signal name', MAX_NAME),
    description: text(draft.description, 'Signal description', MAX_DESCRIPTION),
    implementationId: readImplementationId(draft.implementationId),
    direction: readDirection(draft.direction),
    publicBasis: text(draft.publicBasis, 'Signal publicBasis', MAX_TEXT),
    defaultConfidence: bounded(draft.defaultConfidence, 'Signal defaultConfidence', 0, 1),
    confidenceParams: readNumberRecord(draft.confidenceParams, 'Signal confidenceParams'),
    revokeCondition: text(draft.revokeCondition, 'Signal revokeCondition', MAX_TEXT),
    ...(expiresInTricks === undefined ? {} : { expiresInTricks }),
    enabled: draft.enabled ?? true,
    createdAt: draft.createdAt ? text(draft.createdAt, 'Signal createdAt', 64) : at,
    updatedAt: at,
  });
}

function signalDraftFrom(signal: SignalDefinition): StoredSignalDraft {
  return {
    id: signal.id,
    name: signal.name,
    description: signal.description,
    implementationId: signal.implementationId,
    direction: signal.direction,
    publicBasis: signal.publicBasis,
    defaultConfidence: signal.defaultConfidence,
    confidenceParams: signal.confidenceParams,
    revokeCondition: signal.revokeCondition,
    ...(signal.expiresInTricks === undefined ? {} : { expiresInTricks: signal.expiresInTricks }),
    enabled: signal.enabled,
    createdAt: signal.createdAt,
  };
}

function buildSignals(
  drafts: readonly StoredSignalDraft[],
  at: string,
): readonly SignalDefinition[] {
  if (!Array.isArray(drafts)) throw new TypeError('signals must be an array');
  const seen = new Set<string>();
  return Object.freeze(drafts.map((draft) => buildSignalDefinition(draft, at, seen)));
}

export function computeSignalVersionConfigHash(
  systemId: string,
  version: number,
  hintMode: SignalHintMode,
  signals: readonly SignalDefinition[],
  parameters: Readonly<Record<string, number>>,
): string {
  const payload = {
    systemId,
    version,
    hintMode,
    parameters: encodedRecord(parameters),
    signals: signals.map((signal) => ({
      id: signal.id,
      name: signal.name,
      description: signal.description,
      implementationId: signal.implementationId,
      direction: signal.direction,
      publicBasis: signal.publicBasis,
      defaultConfidence: hashNumber(signal.defaultConfidence),
      confidenceParams: encodedRecord(signal.confidenceParams),
      revokeCondition: signal.revokeCondition,
      ...(signal.expiresInTricks === undefined
        ? {}
        : { expiresInTricks: signal.expiresInTricks }),
      enabled: signal.enabled,
    })),
  };
  return sha256Checksum(canonicalJson(payload as unknown as JsonValue));
}

function buildVersion(
  systemId: string,
  version: number,
  input: CreateSignalVersionInput,
): SignalSystemVersion {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError('Signal version must be a positive integer');
  }
  const at = input.createdAt ?? new Date().toISOString();
  const hintMode = readHintMode(input.hintMode);
  const signals = buildSignals(input.signals, at);
  const parameters = readNumberRecord(input.parameters, 'Signal version parameters');
  return Object.freeze({
    schemaVersion: SIGNAL_SYSTEM_SCHEMA_VERSION,
    version,
    label: text(input.label, 'Version label', MAX_NAME),
    description: text(input.description, 'Version description', MAX_DESCRIPTION),
    hintMode,
    signals,
    parameters,
    source: Object.freeze({ ...input.source }),
    createdAt: at,
    configHash: computeSignalVersionConfigHash(systemId, version, hintMode, signals, parameters),
  });
}

function assertSystemId(id: string): void {
  if (!SYSTEM_ID_PATTERN.test(id)) {
    throw new TypeError(
      'Signal system id must use lowercase letters, digits, dot, underscore or hyphen',
    );
  }
}

export function createSignalSystem(input: CreateSignalSystemInput): SignalSystem {
  assertSystemId(input.id);
  const at = input.createdAt ?? new Date().toISOString();
  const version = buildVersion(input.id, 1, {
    ...input.version,
    createdAt: input.version.createdAt ?? at,
  });
  return Object.freeze({
    schemaVersion: SIGNAL_SYSTEM_SCHEMA_VERSION,
    id: input.id,
    name: text(input.name, 'System name', MAX_NAME),
    description: text(input.description, 'System description', MAX_DESCRIPTION),
    createdAt: at,
    updatedAt: at,
    versions: Object.freeze([version]),
  });
}

export function latestSignalVersion(system: SignalSystem): SignalSystemVersion {
  const version = system.versions[system.versions.length - 1];
  if (!version) throw new RangeError(`Signal system ${system.id} has no versions`);
  return version;
}

export function findSignalVersion(
  system: SignalSystem,
  version: number,
): SignalSystemVersion {
  const found = system.versions.find((item) => item.version === version);
  if (!found) {
    throw new RangeError(`Signal system ${system.id} has no version ${version}`);
  }
  return found;
}

export function appendSignalVersion(
  system: SignalSystem,
  input: CreateSignalVersionInput,
): SignalSystem {
  const next = Math.max(...system.versions.map((item) => item.version)) + 1;
  const version = buildVersion(system.id, next, input);
  return Object.freeze({
    ...system,
    updatedAt: version.createdAt,
    versions: Object.freeze([...system.versions, version]),
  });
}

function reviseSignals(
  system: SignalSystem,
  versionNumber: number,
  signals: readonly SignalDefinitionDraft[],
  label: string,
  description: string,
): SignalSystem {
  const base = findSignalVersion(system, versionNumber);
  const next = Math.max(...system.versions.map((item) => item.version)) + 1;
  return appendSignalVersion(system, {
    label: label || `${base.label} · 修订 ${next}`,
    description: description || base.description,
    hintMode: base.hintMode,
    signals,
    parameters: base.parameters,
    source: {
      ...base.source,
      kind: base.source.kind === 'ORIGINAL' ? 'MANUAL' : base.source.kind,
      derivedFromVersion: versionNumber,
    },
  });
}

export function addSignal(
  system: SignalSystem,
  versionNumber: number,
  draft: SignalDefinitionDraft,
  options: { readonly label?: string; readonly description?: string } = {},
): SignalSystem {
  const base = findSignalVersion(system, versionNumber);
  return reviseSignals(
    system,
    versionNumber,
    [...base.signals.map(signalDraftFrom), draft],
    options.label ?? `${base.label} · 新增信号`,
    options.description ?? base.description,
  );
}

export function updateSignal(
  system: SignalSystem,
  versionNumber: number,
  signalId: string,
  patch: SignalPatch,
  options: { readonly label?: string; readonly description?: string } = {},
): SignalSystem {
  const base = findSignalVersion(system, versionNumber);
  if (!base.signals.some((signal) => signal.id === signalId)) {
    throw new RangeError(`Signal ${signalId} does not exist in version ${versionNumber}`);
  }
  const drafts = base.signals.map((signal) => {
    if (signal.id !== signalId) return signalDraftFrom(signal);
    return {
      ...signalDraftFrom(signal),
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.direction !== undefined ? { direction: patch.direction } : {}),
      ...(patch.publicBasis !== undefined ? { publicBasis: patch.publicBasis } : {}),
      ...(patch.defaultConfidence !== undefined
        ? { defaultConfidence: patch.defaultConfidence }
        : {}),
      ...(patch.confidenceParams !== undefined
        ? { confidenceParams: patch.confidenceParams }
        : {}),
      ...(patch.revokeCondition !== undefined
        ? { revokeCondition: patch.revokeCondition }
        : {}),
      ...(patch.expiresInTricks !== undefined
        ? { expiresInTricks: patch.expiresInTricks }
        : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    };
  });
  return reviseSignals(
    system,
    versionNumber,
    drafts,
    options.label ?? `${base.label} · 编辑 ${signalId}`,
    options.description ?? base.description,
  );
}

export function deleteSignal(
  system: SignalSystem,
  versionNumber: number,
  signalId: string,
  options: { readonly label?: string; readonly description?: string } = {},
): SignalSystem {
  const base = findSignalVersion(system, versionNumber);
  const drafts = base.signals
    .filter((signal) => signal.id !== signalId)
    .map(signalDraftFrom);
  if (drafts.length === base.signals.length) {
    throw new RangeError(`Signal ${signalId} does not exist in version ${versionNumber}`);
  }
  return reviseSignals(
    system,
    versionNumber,
    drafts,
    options.label ?? `${base.label} · 删除 ${signalId}`,
    options.description ?? base.description,
  );
}

function originalSignalDrafts(): readonly SignalDefinitionDraft[] {
  return [
    {
      id: 'S-01',
      name: '无猪黑桃',
      description:
        '某座位首次领出非猪黑桃时，读作“我大概率无猪/无短猪圈”。只作公开推断，不是约定承诺。',
      implementationId: NATIVE_SIGNAL_IMPLEMENTATION_ID,
      direction: 'BOTH',
      publicBasis: '某座位第一次领出的一墩，首张为非猪黑桃。',
      defaultConfidence: 0.55,
      revokeCondition: '该座位持 ♠A/♠K 且黑桃 ≤3 时不成立；公开牌实与关键牌归属优先。',
      expiresInTricks: 2,
      enabled: true,
    },
    {
      id: 'S-02',
      name: '呆傻牵羊',
      description:
        '某座位首次领出小方块且 ♦A 未公开时，读作“我仍持 ♦A，可帮你压羊”。亮羊者可据此判断落羊。',
      implementationId: NATIVE_SIGNAL_IMPLEMENTATION_ID,
      direction: 'BOTH',
      publicBasis: '该座位本副第一次领出方块，首张非 ♦A，且此前没有任何方块出现。',
      defaultConfidence: 0.6,
      revokeCondition: '方块已出过，或该座位此前领过其他花色；信号失效后不套用。',
      expiresInTricks: 2,
      enabled: true,
    },
    {
      id: 'S-13',
      name: '续领示控',
      description:
        '某座位再次领出同花色，且此前已领出高点时，读作“我仍控制该花色”。只作候选裁决的软输入。',
      implementationId: NATIVE_SIGNAL_IMPLEMENTATION_ID,
      direction: 'BOTH',
      publicBasis: '同花色再次领出，且该座位此前领出的同花色牌点数 ≥11。',
      defaultConfidence: 0.55,
      revokeCondition: '该花色已落地，或相关控制牌已公开；与公开牌实冲突时撤销。',
      expiresInTricks: 2,
      enabled: true,
    },
    {
      id: 'S-25',
      name: '单张示缺',
      description:
        '某座位打出 2 时，读作“这是我该花色的最后一张”。若仍持同花色更大牌，则视为战术例外。',
      implementationId: NATIVE_SIGNAL_IMPLEMENTATION_ID,
      direction: 'BOTH',
      publicBasis: '打出点数为 2 的牌，且该座位该花色仅剩一张。',
      defaultConfidence: 0.5,
      revokeCondition: '仍持同花色更大牌时视为战术例外，不按“最后一张”解读。',
      expiresInTricks: 2,
      enabled: true,
    },
  ];
}

/**
 * The built-in original signal system. Version 1 is log-only (`NONE`) and
 * carries the four signals already implemented by the V1.5 native runtime.
 */
export function createOriginalSignalSystem(
  createdAt = new Date().toISOString(),
): SignalSystem {
  return createSignalSystem({
    id: ORIGINAL_SIGNAL_SYSTEM_ID,
    name: 'O 信号（原始）',
    description: '平台原始公开信号目录；默认只记录，不改变选牌。',
    createdAt,
    version: {
      label: '原始版本',
      description: 'V1.5 原生公开信号日志；只记录，不改变选牌。',
      hintMode: 'NONE',
      signals: originalSignalDrafts(),
      parameters: { confidenceScale: 1, expiryTricks: 2 },
      source: { kind: 'ORIGINAL' },
      createdAt,
    },
  });
}

function readVersion(value: unknown, systemId: string): SignalSystemVersion {
  if (!isRecord(value)) throw new TypeError('Version must be an object');
  if (!Number.isSafeInteger(value.version) || (value.version as number) < 1) {
    throw new TypeError('Version number must be a positive integer');
  }
  const version = value.version as number;
  const hintMode = readHintMode(value.hintMode);
  if (!Array.isArray(value.signals)) throw new TypeError('Version signals must be an array');
  const seen = new Set<string>();
  const signals: SignalDefinition[] = value.signals.map((item) => {
    const signal = readSignalDefinition(item);
    if (seen.has(signal.id)) throw new TypeError(`Duplicate signal id: ${signal.id}`);
    seen.add(signal.id);
    return signal;
  });
  if (!isRecord(value.source)) throw new TypeError('Version source must be an object');
  const source: SignalSystemSource = {
    kind:
      value.source.kind === 'ORIGINAL' || value.source.kind === 'TRAINED'
        ? value.source.kind
        : 'MANUAL',
    ...(typeof value.source.trainingJobId === 'string'
      ? { trainingJobId: value.source.trainingJobId }
      : {}),
    ...(typeof value.source.suiteSeed === 'string'
      ? { suiteSeed: value.source.suiteSeed }
      : {}),
    ...(typeof value.source.deals === 'number' ? { deals: value.source.deals } : {}),
    ...(Number.isSafeInteger(value.source.derivedFromVersion)
      ? { derivedFromVersion: value.source.derivedFromVersion as number }
      : {}),
  };
  const parameters = readNumberRecord(value.parameters, 'Version parameters');
  const createdAt = text(value.createdAt, 'Version createdAt', 64);
  const configHash =
    typeof value.configHash === 'string' && value.configHash.length > 0
      ? value.configHash
      : computeSignalVersionConfigHash(systemId, version, hintMode, signals, parameters);
  return Object.freeze({
    schemaVersion: SIGNAL_SYSTEM_SCHEMA_VERSION,
    version,
    label: text(value.label, 'Version label', MAX_NAME),
    description: text(value.description, 'Version description', MAX_DESCRIPTION),
    hintMode,
    signals: Object.freeze(signals),
    parameters,
    source: Object.freeze(source),
    createdAt,
    configHash,
  });
}

function readSystem(value: unknown): SignalSystem {
  if (!isRecord(value)) throw new TypeError('Signal system must be an object');
  if (typeof value.id !== 'string') throw new TypeError('System id must be a string');
  assertSystemId(value.id);
  if (!Array.isArray(value.versions) || value.versions.length === 0) {
    throw new TypeError('Signal system must have at least one version');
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
    throw new TypeError(`Signal system ${value.id} must start at version 1`);
  }
  const createdAt = text(value.createdAt, 'System createdAt', 64);
  return Object.freeze({
    schemaVersion: SIGNAL_SYSTEM_SCHEMA_VERSION,
    id: value.id,
    name: text(value.name, 'System name', MAX_NAME),
    description: text(value.description, 'System description', MAX_DESCRIPTION),
    createdAt,
    updatedAt: text(value.updatedAt, 'System updatedAt', 64),
    versions: Object.freeze(versions),
  });
}

/**
 * In-memory registry for signal systems. Browser persistence is layered on top
 * by `apps/web/src/signalSystems.ts`; Node callers can use `toJson` directly.
 * The original signal system is protected from deletion.
 */
export class SignalSystemStore {
  private readonly systems = new Map<string, SignalSystem>();

  constructor(initial: readonly SignalSystem[] = []) {
    for (const system of initial) this.put(system);
  }

  static withOriginal(): SignalSystemStore {
    return new SignalSystemStore([createOriginalSignalSystem()]);
  }

  static fromJson(raw: string): SignalSystemStore {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new SyntaxError(
        `Invalid signal system store JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.systems)) {
      throw new TypeError('Signal system store must contain a systems array');
    }
    const store = new SignalSystemStore(parsed.systems.map(readSystem));
    if (!store.get(ORIGINAL_SIGNAL_SYSTEM_ID)) {
      store.put(createOriginalSignalSystem());
    }
    return store;
  }

  private put(system: SignalSystem): void {
    const validated = readSystem(system);
    if (this.systems.has(validated.id)) {
      throw new Error(`Signal system ${validated.id} already exists`);
    }
    this.systems.set(validated.id, validated);
  }

  list(): SignalSystem[] {
    return [...this.systems.values()].sort((left, right) => {
      if (left.id === ORIGINAL_SIGNAL_SYSTEM_ID) return -1;
      if (right.id === ORIGINAL_SIGNAL_SYSTEM_ID) return 1;
      return right.updatedAt.localeCompare(left.updatedAt);
    });
  }

  get(id: string): SignalSystem | undefined {
    return this.systems.get(id);
  }

  require(id: string): SignalSystem {
    const system = this.systems.get(id);
    if (!system) throw new RangeError(`Unknown signal system: ${id}`);
    return system;
  }

  add(system: SignalSystem): SignalSystem {
    const validated = readSystem(system);
    if (this.systems.has(validated.id)) {
      throw new Error(`Signal system ${validated.id} already exists`);
    }
    this.systems.set(validated.id, validated);
    return validated;
  }

  replace(system: SignalSystem): SignalSystem {
    const validated = readSystem(system);
    if (!this.systems.has(validated.id)) {
      throw new RangeError(`Unknown signal system: ${validated.id}`);
    }
    this.systems.set(validated.id, validated);
    return validated;
  }

  create(input: CreateSignalSystemInput): SignalSystem {
    return this.add(createSignalSystem(input));
  }

  appendVersion(systemId: string, input: CreateSignalVersionInput): SignalSystem {
    return this.replace(appendSignalVersion(this.require(systemId), input));
  }

  addSignal(
    systemId: string,
    version: number,
    draft: SignalDefinitionDraft,
    options: { readonly label?: string; readonly description?: string } = {},
  ): SignalSystem {
    return this.replace(addSignal(this.require(systemId), version, draft, options));
  }

  updateSignal(
    systemId: string,
    version: number,
    signalId: string,
    patch: SignalPatch,
    options: { readonly label?: string; readonly description?: string } = {},
  ): SignalSystem {
    return this.replace(
      updateSignal(this.require(systemId), version, signalId, patch, options),
    );
  }

  deleteSignal(
    systemId: string,
    version: number,
    signalId: string,
    options: { readonly label?: string; readonly description?: string } = {},
  ): SignalSystem {
    return this.replace(
      deleteSignal(this.require(systemId), version, signalId, options),
    );
  }

  deleteVersion(systemId: string, version: number): SignalSystem {
    const system = this.require(systemId);
    if (version === 1) {
      throw new RangeError('Version 1 is the identity baseline and cannot be deleted');
    }
    if (system.versions.length <= 1) {
      throw new RangeError('A signal system must keep at least one version');
    }
    const versions = system.versions.filter((item) => item.version !== version);
    if (versions.length === system.versions.length) {
      throw new RangeError(`Signal system ${systemId} has no version ${version}`);
    }
    return this.replace({
      ...system,
      updatedAt: new Date().toISOString(),
      versions,
    });
  }

  delete(systemId: string): void {
    if (systemId === ORIGINAL_SIGNAL_SYSTEM_ID) {
      throw new Error('The original signal system is built in and cannot be deleted');
    }
    if (!this.systems.delete(systemId)) {
      throw new RangeError(`Unknown signal system: ${systemId}`);
    }
  }

  toJson(): string {
    return JSON.stringify({
      schemaVersion: SIGNAL_SYSTEM_SCHEMA_VERSION,
      systems: this.list(),
    });
  }
}
