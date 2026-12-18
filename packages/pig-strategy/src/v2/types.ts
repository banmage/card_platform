import type { CardCode, Seat } from '@card-platform/pig-domain';

export interface V2CandidateRisk {
  readonly tailLoss: number;
  readonly worstWorldValue: number;
  readonly eventProbabilities: Readonly<Record<string, number>>;
}

export interface V2CandidateEvaluation {
  readonly card: CardCode;
  readonly legal: true;
  readonly planProposals: readonly string[];
  readonly expectedTeamValue: number;
  readonly riskAdjustedValue: number;
  readonly worldValues: readonly number[];
  readonly risk?: V2CandidateRisk;
}

export interface V2PlanStateSnapshot {
  readonly planId: string;
  readonly status: string;
  readonly stepId?: string | null;
  readonly confidence?: number;
  readonly proposalCards?: readonly CardCode[];
  readonly reason?: string;
}

export interface V2PartnerIntent {
  readonly hypothesisId: string;
  readonly confidence: number;
  readonly publicBasis: string;
  readonly evidence?: readonly string[];
  readonly contradictions?: readonly string[];
}

export interface V2ConventionTrace {
  readonly conventionId: string;
  readonly version: string;
  readonly status: string;
  readonly confidence?: number;
  readonly evidence?: readonly string[];
}

export interface V2ConflictFlag {
  readonly code: string;
  readonly detail: string;
}

export interface V2PolicyAssumption {
  readonly assumptionId: string;
  readonly detail: string;
  readonly heuristic: boolean;
  readonly calibrated: boolean;
}

export type V2SearchMode = 'EXACT_ENDGAME' | 'BOUNDED_SEARCH' | 'ROLLOUT' | 'FALLBACK';

export interface V2SearchTrace {
  readonly mode: V2SearchMode;
  readonly worlds: number;
  readonly depthTricks: number;
  readonly simulations: number;
  readonly degradedMode?: string;
  readonly lowSample: boolean;
  readonly heuristic: boolean;
  readonly calibrated: boolean;
}

export interface V2PlayDecisionTrace {
  readonly packageId: string;
  readonly packageVersion: string;
  readonly packageHash: string;
  readonly ruleEngineVersion: string;
  readonly legalCards: readonly CardCode[];
  readonly chosenCard: CardCode;
  readonly reason: string;
  readonly plans: readonly V2PlanStateSnapshot[];
  readonly partnerIntent: readonly V2PartnerIntent[];
  readonly candidates: readonly V2CandidateEvaluation[];
  readonly chosenEvaluation: V2CandidateEvaluation;
  readonly conventionLabels: readonly V2ConventionTrace[];
  readonly conflicts: readonly V2ConflictFlag[];
  readonly strategyAssumptions: readonly V2PolicyAssumption[];
  readonly search: V2SearchTrace;
  /** Present when the acting seat is reported for diagnostics. Never contains hidden hands. */
  readonly actingSeat: Seat;
}
