import { ref } from 'vue';
import {
  StrategySystemStore,
  ORIGINAL_STRATEGY_SYSTEM_ID,
  createOriginalStrategySystem,
  latestStrategyVersion,
  migrateSignalSplit,
  type SignalMigrationWarning,
  type StrategySystem,
  type StrategySystemVersion,
} from '@card-platform/pig-strategy';
import {
  SIGNAL_STORAGE_KEY,
  installMigratedSignalSystems,
} from './signalSystems';

export const STRATEGY_STORAGE_KEY = 'card-platform.strategy-systems.v2';
export const LEGACY_STRATEGY_STORAGE_KEY = 'card-platform.strategy-systems.v1';
export const MIGRATION_MARKER_KEY = 'card-platform.migrations.signal-split';
const MIGRATION_MARKER_VALUE = '1';

let store: StrategySystemStore | null = null;

/** Incremented after every committed change so components can re-render. */
export const strategySystemsRevision = ref(0);

/** Migration diagnostics for the banner; empty when nothing needed attention. */
export const strategyMigrationWarnings = ref<readonly SignalMigrationWarning[]>([]);
export const strategyMigrationState = ref<'idle' | 'migrated' | 'failed'>('idle');

function browserStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

function load(): StrategySystemStore {
  const storage = browserStorage();
  const v2 = storage?.getItem(STRATEGY_STORAGE_KEY);
  if (v2) {
    try {
      return StrategySystemStore.fromJson(v2);
    } catch {
      strategyMigrationWarnings.value = [];
      strategyMigrationState.value = 'failed';
      // A corrupt v2 store must never prevent the app starting.
      return StrategySystemStore.withOriginal();
    }
  }

  const legacy = storage?.getItem(LEGACY_STRATEGY_STORAGE_KEY);
  if (!legacy) return StrategySystemStore.withOriginal();

  const result = migrateSignalSplit({
    strategySystemsRaw: legacy,
    signalSystemsRaw: storage?.getItem(SIGNAL_STORAGE_KEY) ?? null,
  });
  if (result.warnings.some((warning) => warning.code === 'INVALID_STORE')) {
    strategyMigrationWarnings.value = result.warnings;
    strategyMigrationState.value = 'failed';
    return StrategySystemStore.withOriginal();
  }

  try {
    const migrated = StrategySystemStore.fromJson(result.strategySystemsJson);
    storage?.setItem(STRATEGY_STORAGE_KEY, result.strategySystemsJson);
    storage?.setItem(SIGNAL_STORAGE_KEY, result.signalSystemsJson);
    storage?.setItem(MIGRATION_MARKER_KEY, MIGRATION_MARKER_VALUE);
    installMigratedSignalSystems(result.signalSystemsJson);
    strategyMigrationWarnings.value = result.warnings;
    strategyMigrationState.value = 'migrated';
    return migrated;
  } catch {
    strategyMigrationWarnings.value = result.warnings;
    strategyMigrationState.value = 'failed';
    return StrategySystemStore.withOriginal();
  }
}

export function getStrategySystemStore(): StrategySystemStore {
  store ??= load();
  return store;
}

export function hasLegacyStrategySystems(): boolean {
  return browserStorage()?.getItem(LEGACY_STRATEGY_STORAGE_KEY) !== null;
}

/** Raw v1 payload for the "export old data" escape hatch. */
export function exportLegacyStrategySystems(): string | null {
  return browserStorage()?.getItem(LEGACY_STRATEGY_STORAGE_KEY) ?? null;
}

export function dismissMigrationWarnings(): void {
  strategyMigrationWarnings.value = [];
  strategyMigrationState.value = 'idle';
}

export function persistStrategySystems(): void {
  browserStorage()?.setItem(STRATEGY_STORAGE_KEY, getStrategySystemStore().toJson());
  strategySystemsRevision.value += 1;
}

export function listStrategySystems(): StrategySystem[] {
  // Reading the revision keeps callers that use this inside `computed` reactive.
  void strategySystemsRevision.value;
  return getStrategySystemStore().list();
}

export function resolveStrategySystemVersion(
  systemId: string,
  version?: number,
): { system: StrategySystem; version: StrategySystemVersion } {
  const system = getStrategySystemStore().require(systemId);
  const found =
    version === undefined
      ? latestStrategyVersion(system)
      : system.versions.find((item) => item.version === version);
  if (!found) throw new RangeError(`策略系统 ${systemId} 没有版本 ${version}`);
  return { system, version: found };
}

export function getOriginalStrategySystem(): StrategySystem {
  return getStrategySystemStore().require(ORIGINAL_STRATEGY_SYSTEM_ID) ?? createOriginalStrategySystem();
}

/** Test-only: forget the in-memory singleton, keeping persisted data. */
export function reloadStrategySystemsForTests(): void {
  store = null;
  strategySystemsRevision.value = 0;
  strategyMigrationWarnings.value = [];
  strategyMigrationState.value = 'idle';
}

/** Test-only: forget the singleton and the persisted browser copy. */
export function resetStrategySystemsForTests(): void {
  reloadStrategySystemsForTests();
  const storage = browserStorage();
  storage?.removeItem(STRATEGY_STORAGE_KEY);
  storage?.removeItem(LEGACY_STRATEGY_STORAGE_KEY);
  storage?.removeItem(SIGNAL_STORAGE_KEY);
  storage?.removeItem(MIGRATION_MARKER_KEY);
}
