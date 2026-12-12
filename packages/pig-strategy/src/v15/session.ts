import type {
  CardCode,
  LightingContext,
  LightingDecision,
  PlayDecision,
  PlayDecisionContext,
} from '@card-platform/pig-domain';
import { chooseLighting, choosePlay } from '../baselineStrategy';
import type { StrategyExtensionProfile } from '../strategyProfile';
import type { StrategySession } from '../strategySession';
import { withSignalHints, type PlaySignalSystem } from '../playSignal';
import { chooseLightingV15 } from './lighting';
import { choosePlayV15, hasV15PlayFields } from './play';
import { V15_SIGNAL_SYSTEM } from './signals';

export const V15_CORE_VERSION = '1.0.0';

function fallbackLighting(
  hand: readonly CardCode[],
  extension: StrategyExtensionProfile | null,
  reason: string,
): LightingDecision {
  const decision = chooseLighting(hand, extension);
  return {
    cards: decision.cards,
    reasons: [...decision.reasons, `v15-core 回退 baseline：${reason}`],
  };
}

function fallbackPlay(
  context: PlayDecisionContext,
  extension: StrategyExtensionProfile | null,
  signalSystem: PlaySignalSystem,
  reason: string,
): PlayDecision {
  const enriched = withSignalHints(context, signalSystem.hints(context));
  const decision = choosePlay(enriched, extension);
  return {
    card: decision.card,
    reason: `${decision.reason}；v15-core 回退 baseline：${reason}`,
  };
}

/**
 * Creates the platform-native V1.5-lite session.
 *
 * PR2 implements lighting and PR3 implements the play core. Missing public
 * context or an internal error falls back to baseline instead of throwing into
 * the match loop.
 */
export function createV15CoreSession(
  extension: StrategyExtensionProfile | null,
  configurationHash: string,
  signalSystem: PlaySignalSystem = V15_SIGNAL_SYSTEM,
): StrategySession {
  return Object.freeze({
    strategyId: extension ? `v15-core+${extension.id}` : 'v15-core',
    strategyVersion: extension ? `${V15_CORE_VERSION}+${extension.version}` : V15_CORE_VERSION,
    configurationHash,
    signalSystemId: signalSystem.id,
    signalSystemVersion: signalSystem.version,
    extension,
    chooseLighting(hand: readonly CardCode[], context?: LightingContext): LightingDecision {
      if (!context) return fallbackLighting(hand, extension, '缺少公开亮牌上下文');
      try {
        return chooseLightingV15(hand, context, extension);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return fallbackLighting(hand, extension, detail);
      }
    },
    choosePlay(context: PlayDecisionContext): PlayDecision {
      if (!hasV15PlayFields(context)) {
        return fallbackPlay(context, extension, signalSystem, '缺少完整公开出牌上下文');
      }
      try {
        return choosePlayV15(context, signalSystem);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return fallbackPlay(context, extension, signalSystem, detail);
      }
    },
  });
}
