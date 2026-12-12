import { canonicalJson, sha256Checksum, type JsonValue } from '@card-platform/strategy-runtime';
import type { SignalHintMode } from './signalSystem';

export interface MountWarning {
  readonly code: string;
  readonly message: string;
  readonly signalId?: string;
  readonly implementationId?: string;
}

/**
 * Frozen record of both mounted systems at match start.
 *
 * A match records concrete versions and hashes, never "follow latest". The
 * configuration hash covers strategy, signal, hint mode and effective trust so
 * two matches with different signal wiring cannot share a fingerprint.
 */
export interface MountSnapshot {
  readonly strategySystemId: string;
  readonly strategyVersion: number;
  readonly strategyConfigHash: string;
  readonly signalSystemId: string;
  readonly signalVersion: number;
  readonly signalConfigHash: string;
  readonly hintMode: SignalHintMode;
  readonly effectiveTrust: Readonly<Record<string, number>>;
  readonly warnings: readonly MountWarning[];
  readonly frozenAt: string;
  readonly configurationHash: string;
}

export interface MountSnapshotInput {
  readonly strategySystemId: string;
  readonly strategyVersion: number;
  readonly strategyConfigHash: string;
  readonly signalSystemId: string;
  readonly signalVersion: number;
  readonly signalConfigHash: string;
  readonly hintMode: SignalHintMode;
  readonly effectiveTrust: Readonly<Record<string, number>>;
  readonly warnings?: readonly MountWarning[];
  readonly frozenAt?: string;
}

function sortedTrust(
  trust: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(trust).sort(([left], [right]) => (left < right ? -1 : 1)),
    ),
  );
}

export function computeMountConfigurationHash(
  input: Omit<MountSnapshot, 'configurationHash' | 'frozenAt' | 'warnings'>,
): string {
  const payload = {
    strategySystemId: input.strategySystemId,
    strategyVersion: input.strategyVersion,
    strategyConfigHash: input.strategyConfigHash,
    signalSystemId: input.signalSystemId,
    signalVersion: input.signalVersion,
    signalConfigHash: input.signalConfigHash,
    hintMode: input.hintMode,
    effectiveTrust: sortedTrust(input.effectiveTrust),
  };
  return sha256Checksum(canonicalJson(payload as unknown as JsonValue));
}

export function createMountSnapshot(input: MountSnapshotInput): MountSnapshot {
  if (!Number.isSafeInteger(input.strategyVersion) || input.strategyVersion < 1) {
    throw new RangeError('strategyVersion must be a positive integer');
  }
  if (!Number.isSafeInteger(input.signalVersion) || input.signalVersion < 1) {
    throw new RangeError('signalVersion must be a positive integer');
  }
  if (input.hintMode !== 'NONE' && input.hintMode !== 'PUBLIC_HINTS') {
    throw new TypeError('hintMode must be NONE or PUBLIC_HINTS');
  }
  const effectiveTrust = sortedTrust(input.effectiveTrust);
  for (const [signalId, weight] of Object.entries(effectiveTrust)) {
    if (!Number.isSafeInteger(weight) || weight < 0 || weight > 5) {
      throw new RangeError(`effectiveTrust.${signalId} must be an integer between 0 and 5`);
    }
  }
  const partial = {
    strategySystemId: input.strategySystemId,
    strategyVersion: input.strategyVersion,
    strategyConfigHash: input.strategyConfigHash,
    signalSystemId: input.signalSystemId,
    signalVersion: input.signalVersion,
    signalConfigHash: input.signalConfigHash,
    hintMode: input.hintMode,
    effectiveTrust,
  };
  return Object.freeze({
    ...partial,
    warnings: Object.freeze(input.warnings ?? []),
    frozenAt: input.frozenAt ?? new Date().toISOString(),
    configurationHash: computeMountConfigurationHash(partial),
  });
}
