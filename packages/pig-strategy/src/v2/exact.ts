import {
  SEATS,
  type CardCode,
  type DealScore,
  type MatchSettlement,
  type RoundSettlement,
  type Seat,
  type Team,
  type TeamValues,
} from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';
import {
  V2_MATCH_ROUND_LIMIT,
  applySimPlay,
  getSimLegalCards,
  officialMatchUtility,
  teamOfSeat,
  type DealEndOutcome,
  type DealSimState,
} from './simulation';

const DRAW_UTILITY = 0.5;

/**
 * Official final outcome plus the team utility derived from it. `official` is
 * true only when the match has fully ended; earlier leaves use a provisional
 * state utility and are explicitly marked heuristic.
 */
export interface V2FinalOutcome {
  readonly phase: 'DEAL_END' | 'MATCH_END';
  readonly dealScore: DealScore;
  readonly roundSettlement: RoundSettlement | null;
  readonly matchResult: MatchSettlement | null;
  readonly teamScores: TeamValues;
  readonly totalPigHeads: TeamValues;
  readonly wins: TeamValues;
  readonly teamUtility: number;
  readonly official: boolean;
  readonly heuristic: boolean;
}

export type ExactWorldSearchResult =
  | {
      readonly ok: true;
      readonly valuesByCard: ReadonlyMap<CardCode, number>;
      readonly outcomesByCard: ReadonlyMap<CardCode, V2FinalOutcome>;
      readonly states: number;
      readonly simulations: number;
    }
  | {
      readonly ok: false;
      readonly reason: 'BUDGET_EXCEEDED';
      readonly states: number;
      readonly simulations: number;
    };

export interface ExactWorldSearchOptions {
  readonly rootTeam: Team;
  readonly parameters: V2ParameterValues;
  readonly maxStates: number;
}

class SearchBudgetExceededError extends Error {
  constructor() {
    super('Exact endgame search state budget exceeded');
    this.name = 'SearchBudgetExceededError';
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function roundResultUtility(result: RoundSettlement['result'], rootTeam: Team): number {
  if (result === 'DRAW') return DRAW_UTILITY;
  const winnerTeam: Team = result === 'A_WIN' ? 'A' : 'B';
  return winnerTeam === rootTeam ? 1 : 0;
}

/**
 * Terminal utility: official match result when available; otherwise the
 * official round result or a clearly marked provisional state utility.
 */
export function finalOutcomeFromState(
  state: DealSimState,
  rootTeam: Team,
  parameters: V2ParameterValues,
): V2FinalOutcome {
  if (state.outcome === null) {
    throw new Error('Cannot derive a final outcome from an unfinished simulation state');
  }
  const outcome: DealEndOutcome = state.outcome;
  if (outcome.matchResult !== null) {
    const utility = officialMatchUtility(outcome.matchResult, rootTeam);
    return {
      phase: state.phase as 'DEAL_END' | 'MATCH_END',
      dealScore: outcome.score,
      roundSettlement: outcome.roundSettlement,
      matchResult: outcome.matchResult,
      teamScores: { ...state.teamScores },
      totalPigHeads: { ...state.totalPigHeads },
      wins: { ...state.wins },
      teamUtility: utility,
      official: true,
      heuristic: false,
    };
  }
  if (outcome.roundSettlement !== null) {
    const utility = roundResultUtility(outcome.roundSettlement.result, rootTeam);
    return {
      phase: state.phase as 'DEAL_END' | 'MATCH_END',
      dealScore: outcome.score,
      roundSettlement: outcome.roundSettlement,
      matchResult: null,
      teamScores: { ...state.teamScores },
      totalPigHeads: { ...state.totalPigHeads },
      wins: { ...state.wins },
      teamUtility: utility,
      official: false,
      heuristic: true,
    };
  }
  const opponentTeam: Team = rootTeam === 'A' ? 'B' : 'A';
  const scoreScale = Math.max(1, parameters['stateValue.scoreScale']);
  const scoreDiff = state.teamScores[rootTeam] - state.teamScores[opponentTeam];
  const winsDiff = state.wins[rootTeam] - state.wins[opponentTeam];
  const utility = clamp01(
    DRAW_UTILITY +
      DRAW_UTILITY * (scoreDiff / scoreScale) +
      parameters['stateValue.winLeadWeight'] * (winsDiff / V2_MATCH_ROUND_LIMIT),
  );
  return {
    phase: state.phase as 'DEAL_END' | 'MATCH_END',
    dealScore: outcome.score,
    roundSettlement: null,
    matchResult: null,
    teamScores: { ...state.teamScores },
    totalPigHeads: { ...state.totalPigHeads },
    wins: { ...state.wins },
    teamUtility: utility,
    official: false,
    heuristic: true,
  };
}

function encodeHands(hands: Readonly<Record<Seat, readonly CardCode[]>>): string {
  return SEATS.map(
    (seat) => `${seat}:${[...hands[seat]].sort((left, right) => left - right).join(',')}`,
  ).join('|');
}

function encodeCaptured(
  captured: Readonly<Record<Seat, readonly CardCode[]>>,
): string {
  return SEATS.map(
    (seat) => `${seat}:${[...captured[seat]].sort((left, right) => left - right).join(',')}`,
  ).join('|');
}

function stateKey(state: DealSimState): string {
  const trick = state.currentTrick.map((play) => `${play.seat}${play.card}`).join(',');
  const led = (['♠', '♥', '♦', '♣'] as const)
    .map((suit) => (state.firstLedSuitStatus[suit] === 'LED' ? '1' : '0'))
    .join('');
  return [
    state.turnSeat,
    encodeHands(state.hands),
    encodeCaptured(state.capturedCards),
    trick,
    led,
    state.leaderSeat,
  ].join(';');
}

/**
 * Exhaustive perfect-information team-utility search for one sampled world.
 *
 * At every node the acting seat's team maximizes the root team's official
 * terminal utility and the opposing team minimizes it. The search never
 * mutates the input state and degrades deterministically when the configured
 * state budget is exceeded.
 */
export function searchExactWorld(
  initialState: DealSimState,
  candidates: readonly CardCode[],
  options: ExactWorldSearchOptions,
): ExactWorldSearchResult {
  if (!Number.isInteger(options.maxStates) || options.maxStates < 1) {
    throw new RangeError('maxStates must be a positive integer');
  }
  const memo = new Map<string, { readonly value: number; readonly outcome: V2FinalOutcome }>();
  let states = 0;
  let simulations = 0;

  const solve = (
    state: DealSimState,
  ): { readonly value: number; readonly outcome: V2FinalOutcome } => {
    if (state.phase !== 'PLAYING') {
      const outcome = finalOutcomeFromState(state, options.rootTeam, options.parameters);
      return { value: outcome.teamUtility, outcome };
    }
    const key = stateKey(state);
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    states += 1;
    if (states > options.maxStates) throw new SearchBudgetExceededError();

    const legal = getSimLegalCards(state);
    if (legal.length === 0) throw new Error('Playing simulation state has no legal card');
    const maximizing = teamOfSeat(state.turnSeat) === options.rootTeam;
    let best: { readonly value: number; readonly outcome: V2FinalOutcome } | undefined;
    for (const card of legal) {
      simulations += 1;
      const next = applySimPlay(state, state.turnSeat, card);
      const child = solve(next);
      if (
        best === undefined ||
        (maximizing ? child.value > best.value : child.value < best.value)
      ) {
        best = child;
      }
    }
    const result = best as { readonly value: number; readonly outcome: V2FinalOutcome };
    memo.set(key, result);
    return result;
  };

  try {
    if (initialState.phase !== 'PLAYING') {
      throw new Error('Exact endgame search requires a PLAYING root state');
    }
    const rootLegal = getSimLegalCards(initialState);
    for (const card of candidates) {
      if (!rootLegal.includes(card)) {
        throw new Error(`Candidate ${card} is not legal in the sampled world`);
      }
    }
    const valuesByCard = new Map<CardCode, number>();
    const outcomesByCard = new Map<CardCode, V2FinalOutcome>();
    for (const card of candidates) {
      simulations += 1;
      const next = applySimPlay(initialState, initialState.turnSeat, card);
      const child = solve(next);
      valuesByCard.set(card, child.value);
      outcomesByCard.set(card, child.outcome);
    }
    return {
      ok: true,
      valuesByCard,
      outcomesByCard,
      states,
      simulations,
    };
  } catch (error) {
    if (error instanceof SearchBudgetExceededError) {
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
