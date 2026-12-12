import {
  ORIGINAL_STRATEGY_SYSTEM_ID,
  StrategySystemStore,
  createOriginalStrategySystem,
  latestStrategyVersion,
  type StrategySystem,
} from './strategySystem';
import {
  NATIVE_SIGNAL_IMPLEMENTATION_ID,
  ORIGINAL_SIGNAL_SYSTEM_ID,
  SignalSystemStore,
  createOriginalSignalSystem,
  createSignalSystem,
  latestSignalVersion,
  type SignalDefinitionDraft,
  type SignalSystem,
} from './signalSystem';

/**
 * v1 → v2 strategy/system migration ("signal split").
 *
 * v1 strategy versions merged lighting, play and signal preferences into one
 * policy list (`phase: 'SIGNAL'`, `effect.kind: 'SIGNAL_BIAS'`). v2 keeps only
 * `LIGHTING | PLAY` policies and moves signal trust into `signalTrust`; signal
 * definitions themselves live in the separate `s.o-original` signal system.
 *
 * The migration is pure: it never mutates or rewrites the old store. Callers
 * persist the two returned JSON strings under the new keys and keep the v1 key
 * untouched for rollback.
 */
export type SignalMigrationWarningCode =
  | 'INVALID_STORE'
  | 'INVALID_SYSTEM'
  | 'INVALID_SIGNAL_ID'
  | 'WEIGHT_CLAMPED'
  | 'DUPLICATE_SIGNAL'
  | 'UNKNOWN_PHASE';

export interface SignalMigrationWarning {
  readonly code: SignalMigrationWarningCode;
  readonly systemId: string;
  readonly version?: number;
  readonly message: string;
}

export interface MigrateSignalSplitInput {
  readonly strategySystemsRaw?: string | null;
  readonly signalSystemsRaw?: string | null;
  readonly now?: string;
}

export interface MigrateSignalSplitResult {
  /** JSON for `card-platform.strategy-systems.v2`. */
  readonly strategySystemsJson: string;
  /** JSON for `card-platform.signal-systems.v1`. */
  readonly signalSystemsJson: string;
  readonly warnings: readonly SignalMigrationWarning[];
  /** False when the input was already a v2 store (nothing was transformed). */
  readonly migrated: boolean;
}

const SIGNAL_ID_PATTERN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const MAX_WEIGHT = 5;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStore(raw: string): { schemaVersion: number; systems: unknown[] } {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !Array.isArray(parsed.systems)) {
    throw new TypeError('Store must contain a systems array');
  }
  return {
    schemaVersion: typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 0,
    systems: parsed.systems,
  };
}

function safeSignalId(raw: unknown, warning: (message: string) => void): string | null {
  if (typeof raw !== 'string') {
    warning('Signal id must be a string');
    return null;
  }
  if (SIGNAL_ID_PATTERN.test(raw)) return raw;
  const sanitized = raw.replace(/[^A-Za-z0-9._-]/g, '-');
  const candidate = /^[A-Za-z]/.test(sanitized) ? sanitized : `S-${sanitized}`;
  if (candidate.length <= 64 && SIGNAL_ID_PATTERN.test(candidate)) {
    warning(`Mapped invalid signal id "${raw}" to "${candidate}"`);
    return candidate;
  }
  warning(`Cannot map invalid signal id "${raw}" to a safe id`);
  return null;
}

function builtinSignalDrafts(createdAt: string): SignalDefinitionDraft[] {
  return latestSignalVersion(createOriginalSignalSystem(createdAt)).signals.map((signal) => ({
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
  }));
}

function fallbackSignalDraft(id: string, originalId?: string): SignalDefinitionDraft {
  return {
    id,
    name: `迁移信号 ${id}`,
    description: originalId
      ? `由策略系统 v1 的信号条目迁移；原 ID 为 ${originalId}。`
      : '由策略系统 v1 的信号条目迁移；尚无更具体的自然语言说明。',
    implementationId: NATIVE_SIGNAL_IMPLEMENTATION_ID,
    direction: 'BOTH',
    publicBasis: '旧策略系统中的公开信号条目；迁移时未提供具体公开依据。',
    defaultConfidence: 0.5,
    revokeCondition: '与公开牌实冲突时撤销。',
    expiresInTricks: 2,
    enabled: true,
  };
}

interface SignalAccumulator {
  readonly drafts: Map<string, SignalDefinitionDraft>;
  readonly builtinIds: ReadonlySet<string>;
}

function collectVersionSignals(
  version: Record<string, unknown>,
  accumulator: SignalAccumulator,
  warn: (code: SignalMigrationWarningCode, message: string) => void,
): { policies: unknown[]; signalTrust: { signalId: string; weight: number }[] } {
  const rawPolicies = Array.isArray(version.policies) ? version.policies : [];
  const policies: unknown[] = [];
  const trust = new Map<string, number>();
  for (const raw of rawPolicies) {
    if (!isRecord(raw)) {
      warn('UNKNOWN_PHASE', 'Skipped a policy that is not an object');
      continue;
    }
    if (raw.phase === 'SIGNAL') {
      const effect = isRecord(raw.effect) ? raw.effect : null;
      if (!effect || effect.kind !== 'SIGNAL_BIAS') {
        warn('UNKNOWN_PHASE', `Skipped SIGNAL policy ${String(raw.id)} with an unknown effect`);
        continue;
      }
      const id = safeSignalId(effect.signalId, (message) => warn('INVALID_SIGNAL_ID', message));
      if (!id) continue;
      const originalId =
        typeof effect.signalId === 'string' && effect.signalId !== id
          ? effect.signalId
          : undefined;
      let weight = typeof effect.weight === 'number' && Number.isFinite(effect.weight)
        ? effect.weight
        : 0;
      if (weight < 0 || weight > MAX_WEIGHT) {
        warn(
          'WEIGHT_CLAMPED',
          `Clamped trust weight ${weight} for ${id} to 0..${MAX_WEIGHT}`,
        );
        weight = Math.max(0, Math.min(MAX_WEIGHT, weight));
      }
      weight = Math.round(weight);
      if (trust.has(id)) {
        warn('DUPLICATE_SIGNAL', `Merged duplicate signal ${id}`);
      }
      trust.set(id, Math.min(MAX_WEIGHT, (trust.get(id) ?? 0) + weight));
      if (!accumulator.drafts.has(id) && !accumulator.builtinIds.has(id)) {
        accumulator.drafts.set(id, fallbackSignalDraft(id, originalId));
      }
      continue;
    }
    if (raw.phase !== 'LIGHTING' && raw.phase !== 'PLAY') {
      warn('UNKNOWN_PHASE', `Skipped policy ${String(raw.id)} with phase ${String(raw.phase)}`);
      continue;
    }
    policies.push(raw);
  }
  return {
    policies,
    signalTrust: [...trust.entries()]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([signalId, weight]) => ({ signalId, weight })),
  };
}

function migrateSystem(
  raw: unknown,
  warnings: SignalMigrationWarning[],
  accumulator: SignalAccumulator,
): StrategySystem | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') {
    warnings.push({
      code: 'INVALID_SYSTEM',
      systemId: 'unknown',
      message: 'Skipped a strategy system that is not an object with an id',
    });
    return null;
  }
  const systemId = raw.id;
  if (!Array.isArray(raw.versions) || raw.versions.length === 0) {
    warnings.push({
      code: 'INVALID_SYSTEM',
      systemId,
      message: 'Skipped a strategy system without versions',
    });
    return null;
  }
  const versions: Record<string, unknown>[] = [];
  for (const rawVersion of raw.versions) {
    if (!isRecord(rawVersion)) {
      warnings.push({
        code: 'INVALID_SYSTEM',
        systemId,
        message: 'Skipped a version that is not an object',
      });
      continue;
    }
    const versionNumber =
      typeof rawVersion.version === 'number' ? rawVersion.version : undefined;
    const warn = (code: SignalMigrationWarningCode, message: string) => {
      warnings.push({ code, systemId, ...(versionNumber ? { version: versionNumber } : {}), message });
    };
    const collected = collectVersionSignals(rawVersion, accumulator, warn);
    versions.push({
      ...rawVersion,
      schemaVersion: 2,
      policies: collected.policies,
      signalTrust: collected.signalTrust,
      configHash: undefined,
    });
  }
  try {
    const store = StrategySystemStore.fromJson(
      JSON.stringify({ schemaVersion: 2, systems: [{ ...raw, schemaVersion: 2, versions }] }),
    );
    return store.require(systemId);
  } catch (error) {
    warnings.push({
      code: 'INVALID_SYSTEM',
      systemId,
      message: `Skipped strategy system after validation: ${
        error instanceof Error ? error.message : String(error)
      }`,
    });
    return null;
  }
}

function originalSignalSystemWith(
  drafts: readonly SignalDefinitionDraft[],
  createdAt: string,
): SignalSystem {
  const byId = new Map<string, SignalDefinitionDraft>();
  for (const draft of drafts) byId.set(draft.id, draft);
  return createSignalSystem({
    id: ORIGINAL_SIGNAL_SYSTEM_ID,
    name: 'O 信号（原始）',
    description: '平台原始公开信号目录；默认只记录，不改变选牌。',
    createdAt,
    version: {
      label: '原始版本',
      description: 'V1.5 原生公开信号日志；迁移时合并旧信号条目，只记录，不改变选牌。',
      hintMode: 'NONE',
      signals: [...byId.values()],
      parameters: { confidenceScale: 1, expiryTricks: 2 },
      source: { kind: 'ORIGINAL' },
      createdAt,
    },
  });
}

function ensureOriginalStrategySystem(
  store: StrategySystemStore,
  now: string,
): StrategySystemStore {
  if (!store.get(ORIGINAL_STRATEGY_SYSTEM_ID)) {
    store.add(createOriginalStrategySystem(now));
  }
  return store;
}

function readProvidedStrategyStore(
  raw: string,
  now: string,
  warnings: SignalMigrationWarning[],
): StrategySystemStore {
  const store = new StrategySystemStore();
  let parsed: { schemaVersion: number; systems: unknown[] };
  try {
    parsed = readStore(raw);
  } catch (error) {
    warnings.push({
      code: 'INVALID_STORE',
      systemId: 'unknown',
      message: `Invalid strategy store: ${error instanceof Error ? error.message : String(error)}`,
    });
    return ensureOriginalStrategySystem(store, now);
  }
  for (const system of parsed.systems) {
    if (!isRecord(system) || typeof system.id !== 'string') {
      warnings.push({
        code: 'INVALID_SYSTEM',
        systemId: 'unknown',
        message: 'Skipped a strategy system that is not an object with an id',
      });
      continue;
    }
    try {
      const single = StrategySystemStore.fromJson(
        JSON.stringify({ schemaVersion: 2, systems: [system] }),
      );
      store.add(single.require(system.id));
    } catch (error) {
      warnings.push({
        code: 'INVALID_SYSTEM',
        systemId: system.id,
        message: `Skipped strategy system after validation: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  }
  return ensureOriginalStrategySystem(store, now);
}

function readProvidedSignalStore(
  raw: string,
  now: string,
  warnings: SignalMigrationWarning[],
): SignalSystemStore {
  try {
    return SignalSystemStore.fromJson(raw);
  } catch (error) {
    warnings.push({
      code: 'INVALID_STORE',
      systemId: 'unknown',
      message: `Invalid signal store: ${error instanceof Error ? error.message : String(error)}`,
    });
    const store = new SignalSystemStore();
    store.add(originalSignalSystemWith(builtinSignalDrafts(now), now));
    return store;
  }
}

export function migrateSignalSplit(
  input: MigrateSignalSplitInput = {},
): MigrateSignalSplitResult {
  const now = input.now ?? new Date().toISOString();
  const warnings: SignalMigrationWarning[] = [];

  if (!input.strategySystemsRaw) {
    const strategyStore = ensureOriginalStrategySystem(new StrategySystemStore(), now);
    const signalStore = input.signalSystemsRaw
      ? readProvidedSignalStore(input.signalSystemsRaw, now, warnings)
      : new SignalSystemStore([originalSignalSystemWith(builtinSignalDrafts(now), now)]);
    return {
      strategySystemsJson: strategyStore.toJson(),
      signalSystemsJson: signalStore.toJson(),
      warnings,
      migrated: false,
    };
  }

  let parsed: { schemaVersion: number; systems: unknown[] };
  try {
    parsed = readStore(input.strategySystemsRaw);
  } catch (error) {
    warnings.push({
      code: 'INVALID_STORE',
      systemId: 'unknown',
      message: `Invalid strategy store: ${error instanceof Error ? error.message : String(error)}`,
    });
    const strategyStore = ensureOriginalStrategySystem(new StrategySystemStore(), now);
    const signalStore = new SignalSystemStore([
      originalSignalSystemWith(builtinSignalDrafts(now), now),
    ]);
    return {
      strategySystemsJson: strategyStore.toJson(),
      signalSystemsJson: signalStore.toJson(),
      warnings,
      migrated: false,
    };
  }

  if (parsed.schemaVersion >= 2) {
    const strategyStore = readProvidedStrategyStore(input.strategySystemsRaw, now, warnings);
    const signalStore = input.signalSystemsRaw
      ? readProvidedSignalStore(input.signalSystemsRaw, now, warnings)
      : new SignalSystemStore([originalSignalSystemWith(builtinSignalDrafts(now), now)]);
    return {
      strategySystemsJson: strategyStore.toJson(),
      signalSystemsJson: signalStore.toJson(),
      warnings,
      migrated: false,
    };
  }

  const accumulator: SignalAccumulator = {
    drafts: new Map(),
    builtinIds: new Set(builtinSignalDrafts(now).map((draft) => draft.id)),
  };
  const migratedSystems: StrategySystem[] = [];
  for (const system of parsed.systems) {
    const migrated = migrateSystem(system, warnings, accumulator);
    if (migrated) migratedSystems.push(migrated);
  }
  const strategyStore = new StrategySystemStore();
  for (const system of migratedSystems) {
    try {
      strategyStore.add(system);
    } catch (error) {
      warnings.push({
        code: 'INVALID_SYSTEM',
        systemId: system.id,
        message: `Skipped duplicate strategy system: ${
          error instanceof Error ? error.message : String(error)
        }`,
      });
    }
  }
  ensureOriginalStrategySystem(strategyStore, now);

  const signalDrafts = [...accumulator.drafts.values()];
  const signalStore = new SignalSystemStore([
    originalSignalSystemWith([...builtinSignalDrafts(now), ...signalDrafts], now),
  ]);
  if (input.signalSystemsRaw) {
    const provided = readProvidedSignalStore(input.signalSystemsRaw, now, warnings);
    for (const system of provided.list()) {
      if (system.id === ORIGINAL_SIGNAL_SYSTEM_ID) continue;
      try {
        signalStore.add(system);
      } catch {
        // A duplicate id cannot happen for a fresh store, but never fail startup.
      }
    }
  }

  return {
    strategySystemsJson: strategyStore.toJson(),
    signalSystemsJson: signalStore.toJson(),
    warnings,
    migrated: true,
  };
}
