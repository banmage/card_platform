import {
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  teamForSeat,
  type CardCode,
  type FirstLedStatus,
  type PlayDecisionContext,
  type RevealedLight,
  type Seat,
  type Team,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';
import { getSimLegalCards, type DealSimState } from './simulation';

export type V2PolicyModelId = 'SAME_PACKAGE' | 'MIXED_BASELINE';

/**
 * Public-information observation handed to a policy model. It contains the
 * acting seat's own sorted hand plus public play facts; hidden hands are never
 * present.
 */
export interface V2PolicyObservation {
  readonly seat: Seat;
  readonly hand: readonly CardCode[];
  readonly legalCards: readonly CardCode[];
  readonly currentTrick: readonly TrickPlay[];
  readonly playedCards: readonly TrickPlay[];
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly litCards: readonly CardCode[];
  readonly revealedLights: readonly RevealedLight[];
  readonly firstLedSuitStatus: FirstLedStatus;
  /** Public hand counts; omitted when the caller does not supply them. */
  readonly handCounts?: Readonly<Record<Seat, number>>;
  readonly roundNumber?: number;
  readonly dealNumber?: number;
  readonly trickNumber?: number;
  readonly teamScores?: TeamValues;
  readonly totalPigHeads?: TeamValues;
  readonly wins?: TeamValues;
}

export interface V2PolicyAction {
  readonly card: CardCode;
  readonly probability: number;
  readonly heuristicScore: number;
  readonly modelId: V2PolicyModelId;
}

function copyRecord(
  record: Readonly<Record<Seat, readonly CardCode[]>>,
): Record<Seat, CardCode[]> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, [...record[seat]]]),
  ) as Record<Seat, CardCode[]>;
}

/**
 * Project a simulation state into a public observation for the acting seat.
 * Sort hands/cards so the model is invariant to hidden hand ordering.
 */
export function policyObservationFromState(state: DealSimState): V2PolicyObservation {
  const seat = state.turnSeat;
  return {
    seat,
    hand: [...state.hands[seat]].sort((left, right) => left - right),
    legalCards: [...getSimLegalCards(state)].sort((left, right) => left - right),
    currentTrick: state.currentTrick.map((play) => ({ ...play })),
    playedCards: state.playedCards.map((play) => ({ ...play })),
    capturedCards: copyRecord(state.capturedCards),
    litCards: [...state.litCards].sort((left, right) => left - right),
    revealedLights: state.revealedLights.map((light) => ({ ...light })),
    firstLedSuitStatus: { ...state.firstLedSuitStatus },
    handCounts: {
      S: state.hands.S.length,
      E: state.hands.E.length,
      N: state.hands.N.length,
      W: state.hands.W.length,
    },
    roundNumber: state.roundNumber,
    dealNumber: state.dealNumber,
    trickNumber: state.trickNumber,
    teamScores: { ...state.teamScores },
    totalPigHeads: { ...state.totalPigHeads },
    wins: { ...state.wins },
  };
}

const EMPTY_FIRST_LED_STATUS: FirstLedStatus = Object.freeze({
  '♠': 'NOT_LED',
  '♥': 'NOT_LED',
  '♦': 'NOT_LED',
  '♣': 'NOT_LED',
}) as FirstLedStatus;

/**
 * Project a play decision context into the same public observation shape used
 * for simulation nodes. Optional public facts stay omitted instead of being
 * invented; hidden hands are never read.
 */
export function policyObservationFromContext(
  context: PlayDecisionContext,
): V2PolicyObservation {
  return {
    seat: context.seat,
    hand: [...context.hand].sort((left, right) => left - right),
    legalCards: [...context.legalCards].sort((left, right) => left - right),
    currentTrick: context.currentTrick.map((play) => ({ ...play })),
    playedCards: (context.playedCards ?? []).map((play) => ({ ...play })),
    capturedCards: copyRecord(context.capturedCards),
    litCards: [...context.litCards].sort((left, right) => left - right),
    revealedLights: (context.revealedLights ?? []).map((light) => ({ ...light })),
    firstLedSuitStatus: {
      ...EMPTY_FIRST_LED_STATUS,
      ...(context.firstLedSuitStatus ?? {}),
    },
    ...(context.handCounts === undefined ? {} : { handCounts: { ...context.handCounts } }),
    ...(context.roundNumber === undefined ? {} : { roundNumber: context.roundNumber }),
    ...(context.dealNumber === undefined ? {} : { dealNumber: context.dealNumber }),
    ...(context.trickNumber === undefined ? {} : { trickNumber: context.trickNumber }),
    ...(context.teamScores === undefined ? {} : { teamScores: { ...context.teamScores } }),
    ...(context.totalPigHeads === undefined
      ? {}
      : { totalPigHeads: { ...context.totalPigHeads } }),
    ...(context.wins === undefined ? {} : { wins: { ...context.wins } }),
  };
}

function isRiskTrickCard(card: CardCode): boolean {
  if (card === PIG || card === TRANSFORMER) return true;
  return cardSuit(card) === '♥' && cardRank(card) >= 5;
}

function isRewardTrickCard(card: CardCode): boolean {
  return card === SHEEP;
}

function currentTrickWinner(
  trick: readonly TrickPlay[],
): { readonly seat: Seat; readonly team: Team } {
  const leadSuit = cardSuit(trick[0]!.card);
  let winner = trick[0]!;
  for (const play of trick.slice(1)) {
    if (
      cardSuit(play.card) === leadSuit &&
      cardRank(play.card) > cardRank(winner.card)
    ) {
      winner = play;
    }
  }
  return { seat: winner.seat, team: teamForSeat(winner.seat) };
}

/**
 * Deterministic public heuristic used as the P2 policy model approximation.
 * It evaluates only the current trick's public cards and the acting hand:
 * the acting team prefers opponents to absorb risk cards and prefers itself to
 * take reward cards, while avoiding waste when scores tie.
 */
function scoreCandidate(
  observation: V2PolicyObservation,
  card: CardCode,
): number {
  const objectiveTeam = teamForSeat(observation.seat);
  const trick: TrickPlay[] = [
    ...observation.currentTrick,
    { seat: observation.seat, card },
  ];
  const winner = currentTrickWinner(trick);
  const ownTeamWins = winner.team === objectiveTeam;
  let riskCount = 0;
  let rewardCount = 0;
  for (const play of trick) {
    if (isRiskTrickCard(play.card)) riskCount += 1;
    if (isRewardTrickCard(play.card)) rewardCount += 1;
  }
  const netDanger = riskCount - rewardCount;
  return ownTeamWins ? -netDanger : netDanger;
}

function comparePolicyCards(
  left: { readonly card: CardCode; readonly score: number },
  right: { readonly card: CardCode; readonly score: number },
  preferenceRank: (card: CardCode) => number,
): number {
  if (left.score !== right.score) return right.score - left.score;
  const preferenceDiff = preferenceRank(left.card) - preferenceRank(right.card);
  if (preferenceDiff !== 0) return preferenceDiff;
  const rankDiff = cardRank(left.card) - cardRank(right.card);
  if (rankDiff !== 0) return rankDiff;
  return left.card - right.card;
}

/**
 * Return a normalized deterministic action distribution over the top
 * `policy.branching` public-ranked legal cards. No random sampling and no
 * hidden card information is used.
 *
 * `preferredCards` is only an ordering hint from the plan layer (candidate
 * enumeration/tie-break); it never adds or removes legal actions and never
 * becomes a value term.
 */
export function policyActionDistribution(
  observation: V2PolicyObservation,
  modelId: V2PolicyModelId,
  parameters: V2ParameterValues,
  preferredCards: readonly CardCode[] = [],
): readonly V2PolicyAction[] {
  const legal = [...new Set(observation.legalCards)].sort((left, right) => left - right);
  if (legal.length === 0) {
    throw new Error('Policy model requires at least one legal card');
  }
  const ownHand = new Set(observation.hand);
  if (legal.some((card) => !ownHand.has(card))) {
    throw new Error('Policy observation legal card is not in the acting hand');
  }
  const preference = new Map<CardCode, number>();
  for (const card of preferredCards) {
    if (!preference.has(card)) preference.set(card, preference.size);
  }
  const preferenceRank = (card: CardCode): number =>
    preference.get(card) ?? Number.MAX_SAFE_INTEGER;
  const ranked = legal
    .map((card) => ({ card, score: scoreCandidate(observation, card) }))
    .sort((left, right) => comparePolicyCards(left, right, preferenceRank));
  const requested = Math.max(1, Math.floor(parameters['policy.branching']));
  const topCount = Math.min(ranked.length, requested);
  const altWeight = Math.max(0, parameters['policy.altActionWeight']);
  const selected = ranked.slice(0, topCount);
  const weights = selected.map((_, index) => (index === 0 ? 1 : altWeight));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const actions: V2PolicyAction[] = [];
  for (let index = 0; index < selected.length; index += 1) {
    const weight = weights[index]!;
    if (weight <= 0) continue;
    actions.push({
      card: selected[index]!.card,
      probability: weight / totalWeight,
      heuristicScore: selected[index]!.score,
      modelId,
    });
  }
  return actions;
}
