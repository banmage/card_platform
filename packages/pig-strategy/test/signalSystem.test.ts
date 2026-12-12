import { describe, expect, it } from 'vitest';
import {
  NATIVE_SIGNAL_IMPLEMENTATION_ID,
  ORIGINAL_SIGNAL_SYSTEM_ID,
  SignalSystemStore,
  addSignal,
  appendSignalVersion,
  computeSignalVersionConfigHash,
  createOriginalSignalSystem,
  createSignalSystem,
  deleteSignal,
  findSignalVersion,
  latestSignalVersion,
  updateSignal,
  type SignalDefinitionDraft,
  type SignalSystem,
} from '../src/signalSystem';

function original(): SignalSystem {
  return createOriginalSignalSystem('2026-01-01T00:00:00.000Z');
}

function draftsOf(system: SignalSystem): SignalDefinitionDraft[] {
  return latestSignalVersion(system).signals.map((signal) => ({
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
  }));
}

function validDraft(id = 'S-99'): SignalDefinitionDraft {
  return {
    id,
    name: `测试信号 ${id}`,
    description: '只读取公开出牌与已亮牌，用于测试。',
    implementationId: NATIVE_SIGNAL_IMPLEMENTATION_ID,
    direction: 'BOTH',
    publicBasis: '公开出牌序列。',
    defaultConfidence: 0.5,
    revokeCondition: '与公开牌实冲突时撤销。',
    expiresInTricks: 2,
    enabled: true,
  };
}

describe('versioned signal systems', () => {
  it('creates the neutral original signal system with the native catalogue', () => {
    const system = original();
    const version = latestSignalVersion(system);

    expect(system.id).toBe(ORIGINAL_SIGNAL_SYSTEM_ID);
    expect(system.name).toContain('O 信号');
    expect(version.version).toBe(1);
    expect(version.hintMode).toBe('NONE');
    expect(version.source.kind).toBe('ORIGINAL');
    expect(version.parameters).toEqual({ confidenceScale: 1, expiryTricks: 2 });
    expect(version.configHash).toMatch(/^sha256:/);

    const ids = version.signals.map((signal) => signal.id);
    expect(ids).toEqual(['S-01', 'S-02', 'S-13', 'S-25']);
    expect(new Set(ids).size).toBe(ids.length);
    for (const signal of version.signals) {
      expect(signal.implementationId).toBe(NATIVE_SIGNAL_IMPLEMENTATION_ID);
      expect(signal.enabled).toBe(true);
      expect(signal.description.length).toBeGreaterThan(8);
      expect(signal.publicBasis.length).toBeGreaterThan(0);
      expect(signal.revokeCondition.length).toBeGreaterThan(0);
      expect(signal.createdAt).toBe('2026-01-01T00:00:00.000Z');
    }
  });

  it('edits a signal into a new version without mutating the mounted version', () => {
    const first = original();
    const next = updateSignal(first, 1, 'S-02', { defaultConfidence: 0.8 });

    expect(first.versions).toHaveLength(1);
    expect(next.versions).toHaveLength(2);
    const v1 = latestSignalVersion(first);
    const v2 = latestSignalVersion(next);
    expect(v2.version).toBe(2);
    expect(v2.source.derivedFromVersion).toBe(1);
    expect(v2.source.kind).toBe('MANUAL');
    expect(v1.signals.find((signal) => signal.id === 'S-02')?.defaultConfidence).toBe(0.6);
    expect(v2.signals.find((signal) => signal.id === 'S-02')?.defaultConfidence).toBe(0.8);
    expect(v2.configHash).not.toBe(v1.configHash);
    const v1S01 = v1.signals.find((signal) => signal.id === 'S-01');
    const v2S01 = v2.signals.find((signal) => signal.id === 'S-01');
    expect(v2S01?.createdAt).toBe(v1S01?.createdAt);
    expect(v2S01?.defaultConfidence).toBe(v1S01?.defaultConfidence);
    expect(v2S01?.publicBasis).toBe(v1S01?.publicBasis);
  });

  it('adds, disables and deletes signals while preserving the remaining entries', () => {
    const added = addSignal(original(), 1, validDraft());
    expect(latestSignalVersion(added).signals).toHaveLength(5);

    const disabled = updateSignal(added, 2, 'S-01', { enabled: false });
    expect(
      latestSignalVersion(disabled).signals.find((signal) => signal.id === 'S-01')?.enabled,
    ).toBe(false);
    expect(latestSignalVersion(disabled).signals).toHaveLength(5);

    const removed = deleteSignal(disabled, 3, 'S-99');
    expect(latestSignalVersion(removed).signals).toHaveLength(4);
    expect(
      latestSignalVersion(removed).signals.some((signal) => signal.id === 'S-99'),
    ).toBe(false);
  });

  it('changes hintMode only through a new version', () => {
    const first = original();
    const v1 = latestSignalVersion(first);
    const next = appendSignalVersion(first, {
      label: '启用公开提示',
      description: '允许信号提示进入候选偏好。',
      hintMode: 'PUBLIC_HINTS',
      signals: draftsOf(first),
      parameters: v1.parameters,
      source: { kind: 'MANUAL', derivedFromVersion: 1 },
    });
    const v2 = latestSignalVersion(next);

    expect(v1.hintMode).toBe('NONE');
    expect(v2.hintMode).toBe('PUBLIC_HINTS');
    expect(v2.configHash).not.toBe(v1.configHash);
  });

  it('rejects duplicate ids and invalid signal fields', () => {
    const system = original();
    const append = (signals: readonly SignalDefinitionDraft[]) =>
      appendSignalVersion(system, {
        label: 'bad',
        description: 'bad',
        hintMode: 'NONE',
        signals,
        source: { kind: 'MANUAL' },
      });

    expect(() => append([validDraft(), validDraft()])).toThrow(/Duplicate signal id/);
    expect(() => append([{ ...validDraft(), defaultConfidence: 1.2 }])).toThrow(
      /between 0 and 1/,
    );
    expect(() => append([{ ...validDraft(), expiresInTricks: 0 }])).toThrow(
      /between 1 and 99/,
    );
    expect(() =>
      append([{ ...validDraft(), direction: 'X' as SignalDefinitionDraft['direction'] }]),
    ).toThrow(/SEND, READ or BOTH/);
    expect(() => append([{ ...validDraft(), implementationId: 'Bad Key' }])).toThrow(
      /invalid format/,
    );
    expect(() => append([{ ...validDraft(), publicBasis: ' ' }])).toThrow(
      /must not be empty/,
    );
    expect(() => append([{ ...validDraft(), revokeCondition: '' }])).toThrow(
      /must not be empty/,
    );
  });

  it('hashes version content deterministically and ignores timestamps', () => {
    const left = original();
    const right = createOriginalSignalSystem('2030-01-01T00:00:00.000Z');
    const leftVersion = latestSignalVersion(left);
    const rightVersion = latestSignalVersion(right);

    expect(leftVersion.configHash).toBe(rightVersion.configHash);

    const reordered = computeSignalVersionConfigHash(
      left.id,
      leftVersion.version,
      leftVersion.hintMode,
      leftVersion.signals,
      { expiryTricks: 2, confidenceScale: 1 },
    );
    expect(reordered).toBe(leftVersion.configHash);

    const changed = computeSignalVersionConfigHash(
      left.id,
      leftVersion.version,
      'PUBLIC_HINTS',
      leftVersion.signals,
      leftVersion.parameters,
    );
    expect(changed).not.toBe(leftVersion.configHash);
  });

  it('round-trips through JSON and protects the original system and version 1', () => {
    const store = SignalSystemStore.withOriginal();
    store.create({
      id: 'manual.signals',
      name: '练习信号',
      description: '手工创建的可挂载信号系统。',
      version: {
        label: '初始版本',
        description: '使用原生信号实现与中性参数。',
        hintMode: 'NONE',
        signals: [validDraft()],
        parameters: { confidenceScale: 1 },
        source: { kind: 'MANUAL' },
      },
    });
    store.updateSignal('manual.signals', 1, 'S-99', { defaultConfidence: 0.7 });

    const restored = SignalSystemStore.fromJson(store.toJson());
    expect(restored.list().map((system) => system.id)).toContain('manual.signals');
    expect(latestSignalVersion(restored.require('manual.signals')).version).toBe(2);
    expect(restored.require(ORIGINAL_SIGNAL_SYSTEM_ID).versions).toHaveLength(1);

    expect(() => restored.delete(ORIGINAL_SIGNAL_SYSTEM_ID)).toThrow(/cannot be deleted/);
    expect(() => restored.deleteVersion(ORIGINAL_SIGNAL_SYSTEM_ID, 1)).toThrow(
      /baseline and cannot be deleted/,
    );
    expect(() => restored.deleteVersion('manual.signals', 1)).toThrow(
      /baseline and cannot be deleted/,
    );
  });

  it('restores the original system when persisted JSON lacks it', () => {
    const restored = SignalSystemStore.fromJson(
      JSON.stringify({ schemaVersion: 1, systems: [] }),
    );
    expect(restored.require(ORIGINAL_SIGNAL_SYSTEM_ID).versions).toHaveLength(1);
  });

  it('validates shared parameters and signal lookup', () => {
    const system = original();
    expect(() =>
      createSignalSystem({
        id: 'manual.bad',
        name: 'bad',
        description: 'bad',
        version: {
          label: 'bad',
          description: 'bad',
          hintMode: 'NONE',
          signals: [],
          parameters: { 'bad key': 1 },
          source: { kind: 'MANUAL' },
        },
      }),
    ).toThrow(/invalid format/);

    expect(() => findSignalVersion(system, 99)).toThrow(/has no version 99/);
  });
});
