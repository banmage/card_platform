import { ref } from 'vue';
import {
  ORIGINAL_SIGNAL_SYSTEM_ID,
  SignalSystemStore,
  createOriginalSignalSystem,
  latestSignalVersion,
  type SignalDefinition,
  type SignalDefinitionDraft,
  type SignalSystem,
  type SignalSystemVersion,
} from '@card-platform/pig-strategy';

export const SIGNAL_STORAGE_KEY = 'card-platform.signal-systems.v1';

let store: SignalSystemStore | null = null;

/** Incremented after every committed change so components can re-render. */
export const signalSystemsRevision = ref(0);

function browserStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

function load(): SignalSystemStore {
  const raw = browserStorage()?.getItem(SIGNAL_STORAGE_KEY);
  if (raw) {
    try {
      return SignalSystemStore.fromJson(raw);
    } catch {
      // Corrupt signal data must never prevent the app starting; the built-in
      // original catalogue is reconstructed instead.
    }
  }
  return SignalSystemStore.withOriginal();
}

export function getSignalSystemStore(): SignalSystemStore {
  store ??= load();
  return store;
}

/**
 * Adopts signal data produced by the v1→v2 strategy migration without waiting
 * for a reload. Called by the strategy storage layer right after migration.
 */
export function installMigratedSignalSystems(raw: string): void {
  try {
    store = SignalSystemStore.fromJson(raw);
    signalSystemsRevision.value += 1;
  } catch {
    store = SignalSystemStore.withOriginal();
    signalSystemsRevision.value += 1;
  }
}

export function persistSignalSystems(): void {
  browserStorage()?.setItem(SIGNAL_STORAGE_KEY, getSignalSystemStore().toJson());
  signalSystemsRevision.value += 1;
}

export function listSignalSystems(): SignalSystem[] {
  void signalSystemsRevision.value;
  return getSignalSystemStore().list();
}

export function resolveSignalSystemVersion(
  systemId: string,
  version?: number,
): { system: SignalSystem; version: SignalSystemVersion } {
  const system = getSignalSystemStore().require(systemId);
  const found =
    version === undefined
      ? latestSignalVersion(system)
      : system.versions.find((item) => item.version === version);
  if (!found) throw new RangeError(`信号系统 ${systemId} 没有版本 ${version}`);
  return { system, version: found };
}

export function getOriginalSignalSystem(): SignalSystem {
  return (
    getSignalSystemStore().require(ORIGINAL_SIGNAL_SYSTEM_ID) ??
    createOriginalSignalSystem()
  );
}

export function signalDraftOf(signal: SignalDefinition): SignalDefinitionDraft {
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
    ...(signal.expiresInTricks === undefined
      ? {}
      : { expiresInTricks: signal.expiresInTricks }),
    enabled: signal.enabled,
  };
}

/** The code-registered templates users may add; no free-form signal logic. */
export function registeredSignalTemplates(): readonly SignalDefinitionDraft[] {
  return latestSignalVersion(createOriginalSignalSystem()).signals.map(signalDraftOf);
}

/** Human-readable signal name lookup backed by the registered templates. */
export function signalNameLookup(
  systems: readonly SignalSystem[] = listSignalSystems(),
): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const template of registeredSignalTemplates()) names.set(template.id, template.name);
  for (const system of systems) {
    for (const version of system.versions) {
      for (const signal of version.signals) {
        if (!names.has(signal.id)) names.set(signal.id, signal.name);
      }
    }
  }
  return names;
}

/** Test-only: forget the in-memory singleton, keeping persisted data. */
export function reloadSignalSystemsForTests(): void {
  store = null;
  signalSystemsRevision.value = 0;
}

/** Test-only: forget the singleton and the persisted browser copy. */
export function resetSignalSystemsForTests(): void {
  reloadSignalSystemsForTests();
  browserStorage()?.removeItem(SIGNAL_STORAGE_KEY);
}
