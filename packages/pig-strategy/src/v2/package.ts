import { sha256Hex } from '@card-platform/strategy-runtime';
import {
  V2_PARAMETER_VERSION,
  defaultV2ParameterValues,
  validateV2ParameterValues,
  type V2ParameterValues,
} from './parameters';

export const V2_SCHEMA_VERSION = 2 as const;
export const V2_SYSTEM_ID = 'v2-team-search' as const;
export const V2_SYSTEM_VERSION = '2.0.0-p3' as const;

export type V2SearchTier = 'FAST' | 'STANDARD' | 'DEEP';

export interface V2SearchConfig {
  readonly tier: V2SearchTier;
  readonly worlds: number;
  readonly exactMaxHandCards: number;
  readonly maxSearchStates: number;
  readonly lowSampleWorldsThreshold: number;
  readonly tieEpsilon: number;
  readonly boundedDepthPlies: number;
  readonly boundedMaxStatesPerWorld: number;
  readonly rolloutMaxPlies: number;
  readonly rolloutMaxStatesPerWorld: number;
  readonly policyBranching: number;
  readonly policyAltActionWeight: number;
}

export interface V2RiskProfile {
  readonly rho: number;
  readonly tailAlpha: number;
}

export interface V2ConventionRef {
  readonly conventionId: string;
  readonly version: string;
  readonly note: string;
}

export interface V2DecisionSystemPackage {
  readonly schemaVersion: typeof V2_SCHEMA_VERSION;
  readonly systemId: typeof V2_SYSTEM_ID;
  readonly version: string;
  readonly policyConfig: {
    readonly profile: 'CORE';
    readonly branching: number;
    readonly altActionWeight: number;
  };
  readonly parameters: V2ParameterValues;
  readonly parameterVersion: string;
  readonly searchConfig: V2SearchConfig;
  readonly riskProfile: V2RiskProfile;
  readonly stateValue: {
    readonly scoreScale: number;
    readonly winLeadWeight: number;
  };
  readonly planConfig: {
    readonly maxTricks: number;
    readonly maxDeviations: number;
    readonly candidateConfidence: number;
  };
  readonly intentConfig: {
    readonly unknownPrior: number;
    readonly litEvidenceWeight: number;
    readonly maxHypotheses: number;
  };
  readonly conventionConfig: {
    readonly signalConfidence: number;
  };
  /** Existing V1.5.1 conventions referenced (no new signal IDs). */
  readonly conventions: readonly V2ConventionRef[];
  readonly partnerModel: 'SAME_PACKAGE';
  readonly opponentModel: 'MIXED_BASELINE';
  readonly compatibility: {
    readonly readHiddenHands: false;
    readonly mergeTeamHands: false;
  };
  readonly hash: string;
}

export interface V2PackageOverrides {
  readonly parameters?: Partial<Record<string, number>>;
  readonly version?: string;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    .join(',')}}`;
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value as Record<string, unknown>)) {
      freezeDeep(item);
    }
  }
  return value;
}

function packageContent(pkg: Omit<V2DecisionSystemPackage, 'hash'>): unknown {
  return pkg;
}

export function computeV2PackageHash(pkg: Omit<V2DecisionSystemPackage, 'hash'>): string {
  return `sha256:${sha256Hex(stableStringify(packageContent(pkg)))}`;
}

export function createV2Package(
  overrides: V2PackageOverrides = {},
): V2DecisionSystemPackage {
  const parameters = validateV2ParameterValues(
    (overrides.parameters ?? {}) as Partial<Record<keyof V2ParameterValues, number>>,
  );
  const content: Omit<V2DecisionSystemPackage, 'hash'> = {
    schemaVersion: V2_SCHEMA_VERSION,
    systemId: V2_SYSTEM_ID,
    version: overrides.version ?? V2_SYSTEM_VERSION,
    policyConfig: {
      profile: 'CORE',
      branching: Math.max(1, Math.floor(parameters['policy.branching'])),
      altActionWeight: parameters['policy.altActionWeight'],
    },
    parameters,
    parameterVersion: V2_PARAMETER_VERSION,
    searchConfig: {
      tier: 'STANDARD',
      worlds: Math.max(1, Math.floor(parameters['search.standard.worlds'])),
      exactMaxHandCards: Math.max(1, Math.floor(parameters['endgame.exactMaxHandCards'])),
      maxSearchStates: Math.max(1, Math.floor(parameters['endgame.maxSearchStates'])),
      lowSampleWorldsThreshold: Math.max(
        1,
        Math.floor(parameters['search.lowSampleWorldsThreshold']),
      ),
      tieEpsilon: Math.max(0, parameters['search.tieEpsilon']),
      boundedDepthPlies: Math.max(1, Math.floor(parameters['search.bounded.depthPlies'])),
      boundedMaxStatesPerWorld: Math.max(
        1,
        Math.floor(parameters['search.bounded.maxStatesPerWorld']),
      ),
      rolloutMaxPlies: Math.max(1, Math.floor(parameters['search.rollout.maxPlies'])),
      rolloutMaxStatesPerWorld: Math.max(
        1,
        Math.floor(parameters['search.rollout.maxStatesPerWorld']),
      ),
      policyBranching: Math.max(1, Math.floor(parameters['policy.branching'])),
      policyAltActionWeight: parameters['policy.altActionWeight'],
    },
    riskProfile: {
      rho: parameters['risk.rho'],
      tailAlpha: parameters['risk.tailAlpha'],
    },
    stateValue: {
      scoreScale: Math.max(1, parameters['stateValue.scoreScale']),
      winLeadWeight: parameters['stateValue.winLeadWeight'],
    },
    planConfig: {
      maxTricks: Math.max(1, Math.floor(parameters['plan.maxTricks'])),
      maxDeviations: Math.max(1, Math.floor(parameters['plan.maxDeviations'])),
      candidateConfidence: parameters['plan.candidateConfidence'],
    },
    intentConfig: {
      unknownPrior: parameters['intent.unknownPrior'],
      litEvidenceWeight: parameters['intent.litEvidenceWeight'],
      maxHypotheses: Math.max(1, Math.floor(parameters['intent.maxHypotheses'])),
    },
    conventionConfig: {
      signalConfidence: parameters['convention.signalConfidence'],
    },
    conventions: [
      { conventionId: 'S-25', version: 'V1.5.1', note: '出2表示该门最后一张；保留现有语义。' },
      { conventionId: 'S-11B', version: 'V1.5.1', note: '呆傻牵羊首次领出条件；保留现有语义。' },
      { conventionId: 'S-24', version: 'V1.5.1', note: '羊圈宣誓；仅日志/读牌语义。' },
      { conventionId: 'CARDING_ORDER', version: 'V1.5.1', note: '双张先大后小、三张中间→最大→最小。' },
      { conventionId: 'SHEEP_ADD', version: '2026-12-18', note: '同伴垫♦J亮羊；领出♠须为除♠Q外当前最大剩余♠。' },
    ],
    partnerModel: 'SAME_PACKAGE',
    opponentModel: 'MIXED_BASELINE',
    compatibility: {
      readHiddenHands: false,
      mergeTeamHands: false,
    },
  };
  const hash = computeV2PackageHash(content);
  return freezeDeep({ ...content, hash });
}

export const DEFAULT_V2_PACKAGE = createV2Package({
  parameters: defaultV2ParameterValues(),
});
