import type { CardCode, Team } from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';
import {
  policyActionDistribution,
  policyObservationFromState,
  type V2PolicyModelId,
} from './policy';
import { evaluatePlans, orderedPlanProposals } from './plans';
import {
  applySimPlay,
  getSimLegalCards,
  teamOfSeat,
  type DealSimState,
} from './simulation';
import { estimateV2StateValue } from './stateValue';

export type V2BoundedSearchMode = 'BOUNDED_SEARCH' | 'ROLLOUT';

export interface BoundedWorldSearchOptions {
  readonly rootTeam: Team;
  readonly parameters: V2ParameterValues;
  readonly mode: V2BoundedSearchMode;
  readonly depthPlies: number;
  readonly maxStates: number;
  readonly rolloutMaxPlies: number;
  readonly partnerModel: V2PolicyModelId;
  readonly opponentModel: V2PolicyModelId;
}

export type BoundedWorldSearchResult =
  | {
      readonly ok: true;
      readonly mode: V2BoundedSearchMode;
      readonly valuesByCard: ReadonlyMap<CardCode, number>;
      readonly states: number;
      readonly simulations: number;
      readonly rollouts: number;
      readonly stateValueLeaves: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'BUDGET_EXCEEDED';
      readonly states: number;
      readonly simulations: number;
    };

class BoundedBudgetExceededError extends Error {
  constructor() {
    super('Bounded search state budget exceeded');
    this.name = 'BoundedBudgetExceededError';
  }
}

/**
 * Bounded midgame search for one sampled world.
 *
 * - `BOUNDED_SEARCH`: expands the deterministic policy distribution (top-k
 *   from `policy.branching`) for `depthPlies` after the root card, then runs a
 *   deterministic rollout and evaluates official/StateValue leaves.
 * - `ROLLOUT`: follows the top-1 policy deterministically from each root card
 *   until official settlement or the rollout ply cap.
 *
 * All budgets are deterministic state counts. Hidden hands are never passed
 * to policy models; they receive only the acting seat's public observation.
 */
export function searchBoundedWorld(
  initialState: DealSimState,
  candidates: readonly CardCode[],
  options: BoundedWorldSearchOptions,
): BoundedWorldSearchResult {
  if (initialState.phase !== 'PLAYING') {
    throw new Error('Bounded search requires a PLAYING root state');
  }
  if (!Number.isInteger(options.maxStates) || options.maxStates < 1) {
    throw new RangeError('maxStates must be a positive integer');
  }
  if (!Number.isInteger(options.depthPlies) || options.depthPlies < 1) {
    throw new RangeError('depthPlies must be a positive integer');
  }
  if (!Number.isInteger(options.rolloutMaxPlies) || options.rolloutMaxPlies < 1) {
    throw new RangeError('rolloutMaxPlies must be a positive integer');
  }
  const rootLegal = getSimLegalCards(initialState);
  for (const card of candidates) {
    if (!rootLegal.includes(card)) {
      throw new Error(`Candidate ${card} is not legal in the sampled world`);
    }
  }

  let states = 0;
  let simulations = 0;
  let rollouts = 0;
  let stateValueLeaves = 0;

  const advance = (state: DealSimState, card: CardCode): DealSimState => {
    states += 1;
    if (states > options.maxStates) throw new BoundedBudgetExceededError();
    simulations += 1;
    return applySimPlay(state, state.turnSeat, card);
  };

  const modelForSeat = (state: DealSimState): V2PolicyModelId =>
    teamOfSeat(state.turnSeat) === options.rootTeam
      ? options.partnerModel
      : options.opponentModel;

  const distributionFor = (state: DealSimState) => {
    const observation = policyObservationFromState(state);
    const plans = evaluatePlans(observation, options.parameters);
    return policyActionDistribution(
      observation,
      modelForSeat(state),
      options.parameters,
      orderedPlanProposals(plans),
    );
  };

  const leafUtility = (state: DealSimState): number => {
    if (state.phase === 'PLAYING') stateValueLeaves += 1;
    return estimateV2StateValue(state, options.rootTeam, options.parameters).teamUtility;
  };

  const rollout = (start: DealSimState): number => {
    rollouts += 1;
    let current = start;
    let plies = 0;
    while (current.phase === 'PLAYING' && plies < options.rolloutMaxPlies) {
      const distribution = distributionFor(current);
      const action = distribution[0];
      if (action === undefined) {
        throw new Error('Policy model returned an empty distribution in rollout');
      }
      current = advance(current, action.card);
      plies += 1;
    }
    return leafUtility(current);
  };

  const solve = (state: DealSimState, remainingPlies: number): number => {
    if (state.phase !== 'PLAYING') return leafUtility(state);
    if (remainingPlies <= 0) return rollout(state);
    const distribution = distributionFor(state);
    let expected = 0;
    for (const action of distribution) {
      const next = advance(state, action.card);
      expected += action.probability * solve(next, remainingPlies - 1);
    }
    return expected;
  };

  try {
    const valuesByCard = new Map<CardCode, number>();
    for (const card of candidates) {
      const next = advance(initialState, card);
      const value = options.mode === 'BOUNDED_SEARCH'
        ? solve(next, options.depthPlies - 1)
        : rollout(next);
      valuesByCard.set(card, value);
    }
    return {
      ok: true,
      mode: options.mode,
      valuesByCard,
      states,
      simulations,
      rollouts,
      stateValueLeaves,
    };
  } catch (error) {
    if (error instanceof BoundedBudgetExceededError) {
      return {
        ok: false,
        reason: 'BUDGET_EXCEEDED',
        states,
        simulations,
      };
    }
    throw error;
  }
}
