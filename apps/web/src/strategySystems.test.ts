import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ORIGINAL_SIGNAL_SYSTEM_ID,
  ORIGINAL_STRATEGY_SYSTEM_ID,
  latestStrategyVersion,
} from '@card-platform/pig-strategy';
import {
  LEGACY_STRATEGY_STORAGE_KEY,
  MIGRATION_MARKER_KEY,
  STRATEGY_STORAGE_KEY,
  exportLegacyStrategySystems,
  getStrategySystemStore,
  hasLegacyStrategySystems,
  listStrategySystems,
  persistStrategySystems,
  reloadStrategySystemsForTests,
  resetStrategySystemsForTests,
  resolveStrategySystemVersion,
  strategyMigrationState,
} from './strategySystems';
import {
  SIGNAL_STORAGE_KEY,
  getSignalSystemStore,
  resetSignalSystemsForTests,
} from './signalSystems';
import { PIG } from '@card-platform/pig-domain';

class MemoryStorage implements Storage {
  private readonly data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  clear(): void {
    this.data.clear();
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

const NOW = '2026-01-01T00:00:00.000Z';

function legacyV1Payload(): string {
  return JSON.stringify({
    schemaVersion: 1,
    systems: [
      {
        schemaVersion: 1,
        id: ORIGINAL_STRATEGY_SYSTEM_ID,
        name: 'O 系统（原始）',
        description: '旧版本。',
        createdAt: NOW,
        updatedAt: NOW,
        versions: [
          {
            schemaVersion: 1,
            version: 1,
            label: '原始版本',
            description: '旧版本。',
            baseImplementation: 'v15-core',
            policies: [
              {
                id: 'light.pig',
                name: '亮猪条件',
                description: '旧亮牌策略。',
                phase: 'LIGHTING',
                enabled: true,
                effect: { kind: 'LIGHTING_BIAS', card: PIG, weight: 2 },
                createdAt: NOW,
                updatedAt: NOW,
              },
              {
                id: 'signal.native',
                name: '公开信号提示',
                description: '旧信号策略。',
                phase: 'SIGNAL',
                enabled: true,
                effect: { kind: 'SIGNAL_BIAS', signalId: 'S-02', weight: 3 },
                createdAt: NOW,
                updatedAt: NOW,
              },
            ],
            source: { kind: 'ORIGINAL' },
            createdAt: NOW,
            configHash: 'sha256:old',
          },
        ],
      },
    ],
  });
}

describe('browser strategy system persistence', () => {
  beforeEach(() => {
    const storage = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    });
    resetStrategySystemsForTests();
    resetSignalSystemsForTests();
  });

  afterEach(() => {
    resetStrategySystemsForTests();
    resetSignalSystemsForTests();
  });

  it('always exposes the built-in O system', () => {
    const systems = listStrategySystems();
    expect(systems[0]?.id).toBe(ORIGINAL_STRATEGY_SYSTEM_ID);
    expect(latestStrategyVersion(systems[0]!).version).toBe(1);
  });

  it('persists edits and reloads them with the same version history', () => {
    const store = getStrategySystemStore();
    const original = store.require(ORIGINAL_STRATEGY_SYSTEM_ID);
    store.updatePolicy(ORIGINAL_STRATEGY_SYSTEM_ID, 1, 'light.pig', {
      description: '本地保存后的亮猪说明。',
    });
    persistStrategySystems();

    expect(globalThis.localStorage.getItem(STRATEGY_STORAGE_KEY)).toContain('本地保存后的亮猪说明。');

    reloadStrategySystemsForTests();
    const reloaded = resolveStrategySystemVersion(ORIGINAL_STRATEGY_SYSTEM_ID);
    expect(reloaded.version.version).toBe(2);
    expect(reloaded.version.policies.find((policy) => policy.id === 'light.pig')?.description).toBe(
      '本地保存后的亮猪说明。',
    );
    expect(latestStrategyVersion(original).version).toBe(1);
  });

  it('replaces a corrupt persisted payload with the original system', () => {
    globalThis.localStorage.setItem(STRATEGY_STORAGE_KEY, '{not-json');
    reloadStrategySystemsForTests();
    expect(listStrategySystems()[0]?.id).toBe(ORIGINAL_STRATEGY_SYSTEM_ID);
    expect(strategyMigrationState.value).toBe('failed');
  });

  it('migrates v1 SIGNAL policies into v2 trust and a separate signal store', () => {
    const legacy = legacyV1Payload();
    globalThis.localStorage.setItem(LEGACY_STRATEGY_STORAGE_KEY, legacy);
    reloadStrategySystemsForTests();

    const version = resolveStrategySystemVersion(ORIGINAL_STRATEGY_SYSTEM_ID).version;
    expect(version.version).toBe(1);
    expect(version.policies.some((policy) => (policy.phase as string) === 'SIGNAL')).toBe(false);
    expect(version.signalTrust).toContainEqual({ signalId: 'S-02', weight: 3 });
    expect(strategyMigrationState.value).toBe('migrated');

    // The old key is never removed and can still be exported for rollback.
    expect(hasLegacyStrategySystems()).toBe(true);
    expect(exportLegacyStrategySystems()).toBe(legacy);
    expect(globalThis.localStorage.getItem(MIGRATION_MARKER_KEY)).toBe('1');

    const signalStore = getSignalSystemStore();
    expect(signalStore.require(ORIGINAL_SIGNAL_SYSTEM_ID)).toBeDefined();
    expect(globalThis.localStorage.getItem(SIGNAL_STORAGE_KEY)).toContain('S-02');

    // Reloading keeps the migrated v2 store instead of re-running the migration.
    reloadStrategySystemsForTests();
    expect(resolveStrategySystemVersion(ORIGINAL_STRATEGY_SYSTEM_ID).version.signalTrust).toContainEqual(
      { signalId: 'S-02', weight: 3 },
    );
    expect(strategyMigrationState.value).toBe('idle');
  });
});
