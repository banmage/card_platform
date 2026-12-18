import {
  type MatchSettlement,
  type RoundSettlement,
  type Team,
} from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';
import {
  V2_MATCH_ROUND_LIMIT,
  officialMatchUtility,
  type DealSimState,
} from './simulation';

export const V2_DRAW_UTILITY = 0.5;
export const V2_STATE_VALUE_PORT_ID = 'v2-state-value-heuristic/1';

export type V2StateValueSource =
  | 'OFFICIAL_MATCH'
  | 'ROUND_RESULT'
  | 'PROVISIONAL_STATE';

export interface V2StateValueComponents {
  /** Difference of team scores divided by `stateValue.scoreScale`, scaled into utility space. */
  readonly scoreTerm: number;
  /** Difference of round wins divided by the five-round limit, weighted by `stateValue.winLeadWeight`. */
  readonly winTerm: number;
}

export interface V2StateValueEstimate {
  readonly portId: typeof V2_STATE_VALUE_PORT_ID;
  readonly phase: DealSimState['phase'];
  readonly source: V2StateValueSource;
  readonly teamUtility: number;
  /** Official match settlement only; earlier states are provisional estimates. */
  readonly official: boolean;
  /** True whenever the value is not an official match outcome. */
  readonly heuristic: boolean;
  readonly calibrated: false;
  readonly components: V2StateValueComponents;
}

export interface V2StateValuePort {
  readonly id: typeof V2_STATE_VALUE_PORT_ID;
  readonly heuristic: true;
  readonly calibrated: false;
  estimate(
    state: DealSimState,
    rootTeam: Team,
  ): V2StateValueEstimate;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function roundResultUtility(
  result: RoundSettlement['result'],
  rootTeam: Team,
): number {
  if (result === 'DRAW') return V2_DRAW_UTILITY;
  const winnerTeam: Team = result === 'A_WIN' ? 'A' : 'B';
  return winnerTeam === rootTeam ? 1 : 0;
}

function matchUtility(
  settlement: MatchSettlement,
  rootTeam: Team,
): number {
  return officialMatchUtility(settlement, rootTeam);
}

/**
 * Shared terminal/provisional utility logic. Uses only official settlement
 * results and public match progress (`teamScores`, `wins`); hidden hands are
 * never inspected. Uncalibrated by design until P2 evaluation/calibration.
 */
export function estimateV2StateValue(
  state: DealSimState,
  rootTeam: Team,
  parameters: V2ParameterValues,
): V2StateValueEstimate {
  const outcome = state.outcome;
  if (outcome?.matchResult !== null && outcome?.matchResult !== undefined) {
    const utility = matchUtility(outcome.matchResult, rootTeam);
    return {
      portId: V2_STATE_VALUE_PORT_ID,
      phase: state.phase,
      source: 'OFFICIAL_MATCH',
      teamUtility: utility,
      official: true,
      heuristic: false,
      calibrated: false,
      components: { scoreTerm: 0, winTerm: 0 },
    };
  }
  if (outcome?.roundSettlement !== null && outcome?.roundSettlement !== undefined) {
    const utility = roundResultUtility(outcome.roundSettlement.result, rootTeam);
    return {
      portId: V2_STATE_VALUE_PORT_ID,
      phase: state.phase,
      source: 'ROUND_RESULT',
      teamUtility: utility,
      official: false,
      heuristic: true,
      calibrated: false,
      components: { scoreTerm: 0, winTerm: 0 },
    };
  }

  const opponentTeam: Team = rootTeam === 'A' ? 'B' : 'A';
  const scoreScale = Math.max(1, parameters['stateValue.scoreScale']);
  const scoreDiff = state.teamScores[rootTeam] - state.teamScores[opponentTeam];
  const winsDiff = state.wins[rootTeam] - state.wins[opponentTeam];
  const scoreTerm =
    V2_DRAW_UTILITY * (scoreDiff / scoreScale);
  const winTerm =
    parameters['stateValue.winLeadWeight'] *
    (winsDiff / V2_MATCH_ROUND_LIMIT);
  const teamUtility = clamp01(V2_DRAW_UTILITY + scoreTerm + winTerm);
  return {
    portId: V2_STATE_VALUE_PORT_ID,
    phase: state.phase,
    source: 'PROVISIONAL_STATE',
    teamUtility,
    official: false,
    heuristic: true,
    calibrated: false,
    components: { scoreTerm, winTerm },
  };
}

export function createV2StateValuePort(
  parameters: V2ParameterValues,
): V2StateValuePort {
  return Object.freeze({
    id: V2_STATE_VALUE_PORT_ID,
    heuristic: true,
    calibrated: false,
    estimate(state: DealSimState, rootTeam: Team): V2StateValueEstimate {
      return estimateV2StateValue(state, rootTeam, parameters);
    },
  });
}
