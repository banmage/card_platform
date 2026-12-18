import type {
  CardCode,
  LightingContext,
  LightingDecision,
  PlayDecision,
  PlayDecisionContext,
} from '@card-platform/pig-domain';
import type { StrategyExtensionProfile } from '../strategyProfile';
import type { StrategySession } from '../strategySession';
import { createV15CoreSession } from '../v15/session';
import { choosePlayV2WithTrace, type V2DecisionResult } from './decision';
import { DEFAULT_V2_PACKAGE, type V2DecisionSystemPackage } from './package';
import type { V2PlayDecisionTrace } from './types';

export const V2_CORE_VERSION = '2.0.0-p3';

export interface V2CoreSessionOptions {
  readonly package?: V2DecisionSystemPackage;
  /** Frozen V1.5.1 fallback session; defaults to the V1.5 core session. */
  readonly fallback?: Pick<StrategySession, 'choosePlay' | 'chooseLighting'>;
  readonly worlds?: number;
}

export interface V2CoreSession extends StrategySession {
  choosePlayWithTrace(context: PlayDecisionContext): V2DecisionResult;
}

/**
 * V2 P3 core session. Endgame states use exact team-utility search, midgame
 * states use policy-guided bounded search/rollout, and deterministic
 * degradations return the injected frozen V1.5.1 baseline decision. The plan,
 * partner-intent and convention layers are public trace information only.
 * Lighting likewise delegates to the frozen baseline until the V2 lighting
 * package is designed.
 */
export function createV2CoreSession(
  extension: StrategyExtensionProfile | null = null,
  configurationHash = 'v2-core',
  options: V2CoreSessionOptions = {},
): V2CoreSession {
  const packageConfig = options.package ?? DEFAULT_V2_PACKAGE;
  const fallbackSession = options.fallback ??
    createV15CoreSession(extension, configurationHash);
  const optionsForDecision = {
    package: packageConfig,
    fallback: (context: PlayDecisionContext): PlayDecision =>
      fallbackSession.choosePlay(context),
    ...(options.worlds === undefined ? {} : { worlds: options.worlds }),
  };

  const session: V2CoreSession = {
    strategyId: packageConfig.systemId,
    strategyVersion: packageConfig.version,
    configurationHash,
    extension,
    chooseLighting(
      hand: readonly CardCode[],
      context?: LightingContext,
    ): LightingDecision {
      return fallbackSession.chooseLighting(hand, context);
    },
    choosePlayWithTrace(context: PlayDecisionContext): V2DecisionResult {
      return choosePlayV2WithTrace(context, optionsForDecision);
    },
    choosePlay(context: PlayDecisionContext): PlayDecision {
      return session.choosePlayWithTrace(context).decision;
    },
  };
  return Object.freeze(session);
}

export type { V2PlayDecisionTrace };
