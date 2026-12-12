import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
} from '@card-platform/pig-domain';
import type { ResolvedStrategy } from '@card-platform/strategy-runtime';
import type { StrategySession } from '@card-platform/pig-domain';
import { createStrategySession, type StrategyImplementation } from './strategySession';
import type { StrategyExtensionProfile } from './strategyProfile';

function profileIdFor(packageId: string): string {
  const normalized = `pkg-${packageId}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .slice(0, 64);
  return normalized.length > 0 ? normalized : 'pkg-strategy';
}

/**
 * Transitional bridge between the formal strategy package/Profile model and
 * the parameter-adapter baseline. The MVP profile is the first, deliberately
 * small subset of the declarative parameter model:
 *
 *   light.*                -> lightingBias
 *   play.preserveKeyCards  -> playBias.preserveKeyCards
 *   play.preferLowerRank   -> playBias.preferLowerRank
 *   play.dumpPenalty       -> playBias.dumpPenalty
 *
 * A later declarative interpreter can replace this adapter without changing
 * registry, package or profile storage.
 *
 * Bound packages keep the baseline adapter by default so Profile play
 * parameters remain effective. The platform-wide `v15-core` default applies to
 * unbound matches; callers can still pass an explicit implementation for
 * experiments that understand the reduced parameter scope.
 */
/** Adapts a resolved strategy package/profile into the session profile shape. */
export function profileFromResolvedStrategy(
  resolved: ResolvedStrategy,
): StrategyExtensionProfile {
  const parameters = resolved.parameters;
  return {
    schemaVersion: 1,
    id: profileIdFor(resolved.binding.packageId),
    name: resolved.binding.packageId,
    version: resolved.binding.version,
    description: `Adapted from ${resolved.binding.packageId}@${resolved.binding.version} (${resolved.binding.paramsHash})`,
    lightingBias: {
      [PIG]: parameters['light.pig'] ?? 0,
      [SHEEP]: parameters['light.sheep'] ?? 0,
      [TRANSFORMER]: parameters['light.transformer'] ?? 0,
      [HEART_A]: parameters['light.heartA'] ?? 0,
    },
    playBias: {
      preserveKeyCards: parameters['play.preserveKeyCards'] ?? 0,
      preferLowerRank: parameters['play.preferLowerRank'] ?? 0,
      dumpPenalty: parameters['play.dumpPenalty'] ?? 0,
    },
    signalBias: {},
  };
}

export async function createSessionFromResolvedStrategy(
  resolved: ResolvedStrategy,
  implementation: StrategyImplementation = 'baseline',
): Promise<StrategySession> {
  return createStrategySession(profileFromResolvedStrategy(resolved), implementation);
}
