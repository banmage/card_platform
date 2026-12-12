import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ORIGINAL_SIGNAL_SYSTEM_ID,
  latestSignalVersion,
  type SignalDefinitionDraft,
} from '@card-platform/pig-strategy';
import {
  getSignalSystemStore,
  reloadSignalSystemsForTests,
  resetSignalSystemsForTests,
} from './signalSystems';
import {
  reloadStrategySystemsForTests,
  resetStrategySystemsForTests,
} from './strategySystems';
import {
  createTeamMountedSession,
  previewTeamMount,
  resolveSignalMount,
  signalModeLabel,
} from './mounting';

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

function signalDrafts(implementationId?: string): SignalDefinitionDraft[] {
  return latestSignalVersion(getSignalSystemStore().require(ORIGINAL_SIGNAL_SYSTEM_ID)).signals.map(
    (signal) => ({
      id: signal.id,
      name: signal.name,
      description: signal.description,
      implementationId: implementationId ?? signal.implementationId,
      direction: signal.direction,
      publicBasis: signal.publicBasis,
      defaultConfidence: signal.defaultConfidence,
      confidenceParams: signal.confidenceParams,
      revokeCondition: signal.revokeCondition,
      expiresInTricks: signal.expiresInTricks,
      enabled: signal.enabled,
    }),
  );
}

describe('team strategy + signal mounting', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: new MemoryStorage(),
      configurable: true,
    });
    resetStrategySystemsForTests();
    resetSignalSystemsForTests();
  });

  afterEach(() => {
    resetStrategySystemsForTests();
    resetSignalSystemsForTests();
  });

  it('resolves the default inherit pairing to the log-only original signal system', () => {
    const preview = previewTeamMount('inherit', 'inherit', null, 'v15-core');

    expect(preview.error).toBe('');
    expect(preview.signal.systemId).toBe(ORIGINAL_SIGNAL_SYSTEM_ID);
    expect(preview.signal.version.version).toBe(1);
    expect(preview.snapshot?.signalSystemId).toBe(ORIGINAL_SIGNAL_SYSTEM_ID);
    expect(preview.snapshot?.hintMode).toBe('NONE');
    expect(preview.snapshot?.effectiveTrust).toEqual({
      'S-01': 0,
      'S-02': 0,
      'S-13': 0,
      'S-25': 0,
    });
    expect(signalModeLabel(preview)).toBe('只记录');
  });

  it('resolves an explicit signal version and keeps the mounting hash deterministic', async () => {
    getSignalSystemStore().appendVersion(ORIGINAL_SIGNAL_SYSTEM_ID, {
      label: '启用提示',
      description: '公开提示版本。',
      hintMode: 'PUBLIC_HINTS',
      signals: signalDrafts(),
      parameters: {},
      source: { kind: 'MANUAL' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const first = previewTeamMount('inherit', `signal:${ORIGINAL_SIGNAL_SYSTEM_ID}@2`, null, 'v15-core');
    const second = previewTeamMount('inherit', `signal:${ORIGINAL_SIGNAL_SYSTEM_ID}@2`, null, 'v15-core');
    expect(first.error).toBe('');
    expect(first.snapshot?.configurationHash).toBe(second.snapshot?.configurationHash);
    expect(first.snapshot?.hintMode).toBe('PUBLIC_HINTS');
    expect(signalModeLabel(first)).toContain('无正权重');

    const mounted = await createTeamMountedSession(
      'inherit',
      `signal:${ORIGINAL_SIGNAL_SYSTEM_ID}@2`,
      null,
      'v15-core',
    );
    expect(mounted.session.mountSnapshot?.signalVersion).toBe(2);
    expect(mounted.session.mountSnapshot?.configurationHash).toBe(first.snapshot?.configurationHash);
  });

  it('blocks explicit mounts whose implementation is missing but degrades inherited ones', () => {
    getSignalSystemStore().appendVersion(ORIGINAL_SIGNAL_SYSTEM_ID, {
      label: '缺失实现',
      description: '引用了不存在的实现。',
      hintMode: 'NONE',
      signals: signalDrafts('missing-implementation'),
      parameters: {},
      source: { kind: 'MANUAL' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const explicit = previewTeamMount(
      'inherit',
      `signal:${ORIGINAL_SIGNAL_SYSTEM_ID}@2`,
      null,
      'v15-core',
    );
    expect(explicit.error).toContain('missing-implementation');
    expect(explicit.snapshot).toBeNull();

    const none = resolveSignalMount('none');
    expect(none.systemId).toBe('none');
    expect(none.version.signals).toHaveLength(0);

    const inherited = previewTeamMount('inherit', 'inherit', null, 'v15-core');
    expect(inherited.error).toBe('');
    expect(inherited.warnings).toHaveLength(0);
  });

  it('surfaces a warning when a stored config hash no longer matches the content', () => {
    getSignalSystemStore().appendVersion(ORIGINAL_SIGNAL_SYSTEM_ID, {
      label: '被篡改的版本',
      description: '哈希与内容不一致。',
      hintMode: 'NONE',
      signals: signalDrafts(),
      parameters: {},
      source: { kind: 'MANUAL' },
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const payload = JSON.parse(getSignalSystemStore().toJson()) as {
      systems: Array<{ versions: Array<{ configHash: string }> }>;
    };
    payload.systems[0]!.versions[1]!.configHash = 'sha256:tampered';
    globalThis.localStorage.setItem('card-platform.signal-systems.v1', JSON.stringify(payload));
    reloadSignalSystemsForTests();

    const preview = previewTeamMount(
      'inherit',
      `signal:${ORIGINAL_SIGNAL_SYSTEM_ID}@2`,
      null,
      'v15-core',
    );
    expect(preview.error).toBe('');
    expect(preview.warnings.map((warning) => warning.code)).toContain('CONFIG_HASH_MISMATCH');
    expect(preview.snapshot?.warnings).toHaveLength(preview.warnings.length);
  });

  it('rejects unknown selector values instead of silently falling back', () => {
    expect(() => resolveSignalMount('signal:missing@1')).toThrow();
    expect(() =>
      previewTeamMount('system:missing@1', 'inherit', null, 'v15-core'),
    ).not.toThrow();
    const preview = previewTeamMount('system:missing@1', 'inherit', null, 'v15-core');
    expect(preview.error).toContain('missing');
    reloadSignalSystemsForTests();
    reloadStrategySystemsForTests();
  });
});
