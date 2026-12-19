import {
  ALL_CARDS,
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  encodeCard,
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
 * Public policy-rule bonuses. These are deterministic heuristic preferences for
 * the behavior model (not calibrated team-utility values): they only shape the
 * rollout/partner-opponent action distribution and never enter J_team.
 * They absorb the public facts from the V1.5 §14 regression rules (P-59/P-72
 * first-heart cover/feed, P-36 endgame sheep handoff, transformer self-capture
 * guard, enemy-lit-sheep opening diamond, own-lit-pig exit route and off-suit
 * heart-feed guard) so the V2 search evaluates lines with sensible public
 * follow-ups.
 */
const POLICY_RULE_BONUS = Object.freeze({
  FIRST_HEART_FEED: 40,
  FIRST_HEART_COVER: 50,
  FIRST_HEART_TAKE_MIDDLE: 45,
  TRANSFORMER_NEGATIVE_GUARD: 40,
  SHEEP_ENDGAME_HANDOFF: 45,
  SECURE_SHEEP: 12,
  UNSAFE_SHEEP_LEAD: -3,
  HEART_STOPPER_PRESERVE: 60,
  ENEMY_SHEEP_OPENING_DIAMOND_ALLOWED: 30,
  ENEMY_SHEEP_OPENING_DIAMOND_BLOCKED: 45,
  OWN_PIG_SHORT_LEAD: 20,
  OWN_PIG_SHORT_LENGTH_STEP: 4,
  OWN_PIG_SHORT_RANK_STEP: 1.5,
  OWN_PIG_SPADE_Q_FORCE: 70,
  OFF_SUIT_HEART_FEED: 45,
});

function publiclySeenCards(observation: V2PolicyObservation): Set<CardCode> {
  const seen = new Set<CardCode>(observation.hand);
  for (const play of observation.playedCards) seen.add(play.card);
  for (const play of observation.currentTrick) seen.add(play.card);
  for (const seat of SEATS) {
    for (const card of observation.capturedCards[seat]) seen.add(card);
  }
  return seen;
}

function isPubliclyHighestRemaining(
  observation: V2PolicyObservation,
  card: CardCode,
): boolean {
  const seen = publiclySeenCards(observation);
  const suit = cardSuit(card);
  const rank = cardRank(card);
  return !ALL_CARDS.some(
    (other) =>
      cardSuit(other) === suit &&
      cardRank(other) > rank &&
      !seen.has(other),
  );
}

function pendingPlayersAfter(observation: V2PolicyObservation): Seat[] {
  const remaining = Math.max(0, 3 - observation.currentTrick.length);
  const start = SEATS.indexOf(observation.seat);
  const pending: Seat[] = [];
  for (let offset = 1; offset <= remaining; offset += 1) {
    pending.push(SEATS[(start + offset) % SEATS.length] as Seat);
  }
  return pending;
}

/**
 * Completed tricks reconstructed from public play order. `playedCards` may
 * already include the current partial trick, so trim a matching tail first.
 */
function completedTrickPlays(
  observation: V2PolicyObservation,
): readonly (readonly TrickPlay[])[] {
  const current = observation.currentTrick;
  let completed = [...observation.playedCards];
  if (current.length > 0 && completed.length >= current.length) {
    const tail = completed.slice(completed.length - current.length);
    const matchesCurrent = tail.every(
      (play, index) =>
        play.seat === current[index]!.seat &&
        play.card === current[index]!.card,
    );
    if (matchesCurrent) completed = completed.slice(0, completed.length - current.length);
  }
  const tricks: TrickPlay[][] = [];
  for (let index = 0; index + 3 < completed.length; index += 4) {
    tricks.push(completed.slice(index, index + 4));
  }
  return tricks;
}

function publiclyShownVoidIn(
  observation: V2PolicyObservation,
  seat: Seat,
  suit: '♠' | '♥' | '♦' | '♣',
): boolean {
  return completedTrickPlays(observation).some((trick) => {
    const lead = trick[0];
    if (lead === undefined || cardSuit(lead.card) !== suit) return false;
    const play = trick.find((entry) => entry.seat === seat);
    return play !== undefined && cardSuit(play.card) !== suit;
  });
}

function publicSeatHasCards(
  observation: V2PolicyObservation,
  seat: Seat,
): boolean {
  const configured = observation.handCounts?.[seat];
  if (configured !== undefined) return configured > 0;
  const plays = [
    ...completedTrickPlays(observation).flat(),
    ...observation.currentTrick,
  ].filter((play) => play.seat === seat);
  return 13 - plays.length > 0;
}

function isFirstVoluntaryLead(observation: V2PolicyObservation): boolean {
  if (observation.currentTrick.length > 0) return false;
  return !completedTrickPlays(observation).some(
    (trick) => trick[0]?.seat === observation.seat,
  );
}

function ownTeamHasPublicFullRedOrSlamAnchor(
  observation: V2PolicyObservation,
): boolean {
  const ownTeam = teamForSeat(observation.seat);
  return observation.revealedLights.some(
    (light) =>
      light.card === HEART_A && teamForSeat(light.seat) === ownTeam,
  );
}

function isOwnLitPigExitRoute(observation: V2PolicyObservation): boolean {
  const ownLitPig = observation.revealedLights.some(
    (light) => light.card === PIG && light.seat === observation.seat,
  );
  if (!ownLitPig) return false;
  return !ownTeamHasPublicFullRedOrSlamAnchor(observation);
}

function publicPartnerSeat(seat: Seat): Seat {
  return SEATS[(SEATS.indexOf(seat) + 2) % SEATS.length] as Seat;
}

function publiclyResolved(observation: V2PolicyObservation, card: CardCode): boolean {
  if (observation.playedCards.some((play) => play.card === card)) return true;
  if (observation.currentTrick.some((play) => play.card === card)) return true;
  return SEATS.some((seat) => observation.capturedCards[seat].includes(card));
}

/**
 * Enemy-lit-sheep opening diamond declaration (docs 7.1):
 * - the upper seat of the lighter may lead the first diamond to disrupt the
 *   opponents' 呆傻牵羊 signal;
 * - the lower seat may lead diamonds only with 4+ diamonds including a pen
 *   honor (♦A/K/Q).
 */
function enemySheepOpeningDiamondBias(
  observation: V2PolicyObservation,
  card: CardCode,
): number {
  if (!isFirstVoluntaryLead(observation)) return 0;
  if (cardSuit(card) !== '♦') return 0;
  const lighter = observation.revealedLights.find(
    (light) =>
      light.card === SHEEP && isOpponentOf(observation.seat, light.seat),
  )?.seat;
  if (lighter === undefined) return 0;
  const seatIndex = SEATS.indexOf(observation.seat);
  const lighterIndex = SEATS.indexOf(lighter);
  if (seatIndex === (lighterIndex + 3) % 4) {
    return POLICY_RULE_BONUS.ENEMY_SHEEP_OPENING_DIAMOND_ALLOWED;
  }
  const diamonds = observation.hand.filter((held) => cardSuit(held) === '♦');
  const hasSheepPen = diamonds.some((held) => cardRank(held) >= 12);
  if (
    seatIndex === (lighterIndex + 1) % 4 &&
    diamonds.length >= 4 &&
    hasSheepPen
  ) {
    return POLICY_RULE_BONUS.ENEMY_SHEEP_OPENING_DIAMOND_ALLOWED;
  }
  return -POLICY_RULE_BONUS.ENEMY_SHEEP_OPENING_DIAMOND_BLOCKED;
}

/**
 * Own-lit-pig exit route: finish short side suits high-first and sell ♠Q when
 * only ♠A can still beat it and a pending opponent can take it.
 */
function ownLitPigExitBias(
  observation: V2PolicyObservation,
  card: CardCode,
): number {
  if (!isOwnLitPigExitRoute(observation)) return 0;
  let bonus = 0;
  const trick = observation.currentTrick;
  const suit = cardSuit(card);
  const suitCards = observation.hand.filter((held) => cardSuit(held) === suit);
  const shortSideSuit =
    suit !== '♠' && suitCards.length > 0 && suitCards.length <= 2;
  if (shortSideSuit) {
    if (trick.length === 0) {
      const partner = publicPartnerSeat(observation.seat);
      const partnerLitSheep =
        observation.revealedLights.some(
          (light) => light.card === SHEEP && light.seat === partner,
        ) && !publiclyResolved(observation, SHEEP);
      if (!partnerLitSheep) {
        bonus +=
          POLICY_RULE_BONUS.OWN_PIG_SHORT_LEAD +
          POLICY_RULE_BONUS.OWN_PIG_SHORT_LENGTH_STEP * (2 - suitCards.length) +
          POLICY_RULE_BONUS.OWN_PIG_SHORT_RANK_STEP * (cardRank(card) - 2);
      }
    } else if (cardSuit(trick[0]!.card) === suit) {
      bonus +=
        POLICY_RULE_BONUS.OWN_PIG_SHORT_RANK_STEP * (cardRank(card) - 2);
    }
  }
  if (
    card === PIG &&
    trick.length > 0 &&
    cardSuit(trick[0]!.card) === '♠' &&
    observation.legalCards.includes(PIG)
  ) {
    const winner = currentTrickWinner(trick);
    if (winner.team !== teamForSeat(observation.seat)) {
      const bestSpadeRank = Math.max(
        ...trick
          .filter((play) => cardSuit(play.card) === '♠')
          .map((play) => cardRank(play.card)),
      );
      if (bestSpadeRank < cardRank(PIG)) {
        const seen = publiclySeenCards(observation);
        const higherUnseenSpades = ALL_CARDS.filter(
          (other) =>
            cardSuit(other) === '♠' &&
            cardRank(other) > cardRank(PIG) &&
            !seen.has(other),
        );
        if (
          higherUnseenSpades.length === 1 &&
          cardRank(higherUnseenSpades[0]!) === 14
        ) {
          const canPendingOpponentWin = pendingPlayersAfter(observation).some(
            (seat) =>
              isOpponentOf(observation.seat, seat) &&
              !publiclyShownVoidIn(observation, seat, '♠') &&
              publicSeatHasCards(observation, seat),
          );
          if (canPendingOpponentWin) {
            bonus += POLICY_RULE_BONUS.OWN_PIG_SPADE_Q_FORCE;
          }
        }
      }
    }
  }
  return bonus;
}

/**
 * Off-suit heart discard into an opponent-winning non-heart trick feeds that
 * opponent's still-possible full red (1_1_2 T3: West ♠A wins, South must not
 * discard ♥9/♥6). Only public captured/played/lit facts are consulted.
 */
function offSuitHeartFeedBias(
  observation: V2PolicyObservation,
  card: CardCode,
): number {
  if (cardSuit(card) !== '♥') return 0;
  const trick = observation.currentTrick;
  if (trick.length === 0) return 0;
  if (cardSuit(trick[0]!.card) === '♥') return 0;
  const winner = currentTrickWinner(trick).seat;
  if (!isOpponentOf(observation.seat, winner)) return 0;
  const targetHasProgress =
    observation.capturedCards[winner].some(
      (held) => cardSuit(held) === '♥',
    ) ||
    observation.revealedLights.some(
      (light) => light.seat === winner && light.card === HEART_A,
    );
  if (targetHasProgress) return 0;
  const anyCapturedHearts = SEATS.some((seat) =>
    observation.capturedCards[seat].some((held) => cardSuit(held) === '♥'),
  );
  if (anyCapturedHearts) return 0;
  return -POLICY_RULE_BONUS.OFF_SUIT_HEART_FEED;
}

function isEndgameSheepHandoff(
  observation: V2PolicyObservation,
  card: CardCode,
): boolean {
  return (
    card === SHEEP &&
    observation.hand.length <= 4 &&
    observation.hand.some(
      (held) => cardSuit(held) === '♦' && cardRank(held) < cardRank(SHEEP),
    )
  );
}

function hasUnresolvedNegativeGoods(
  observation: V2PolicyObservation,
  exclude?: CardCode,
): boolean {
  const seatCards = [
    ...observation.hand.filter((card) => card !== exclude),
    ...observation.capturedCards[observation.seat].filter((card) => card !== exclude),
  ];
  return seatCards.some(
    (card) =>
      card === PIG ||
      (cardSuit(card) === '♥' && cardRank(card) >= 5),
  );
}

function isOpponentOf(seat: Seat, other: Seat): boolean {
  return teamForSeat(seat) !== teamForSeat(other);
}

function publicUnseenHeartRanks(observation: V2PolicyObservation): number[] {
  const seen = publiclySeenCards(observation);
  const ranks: number[] = [];
  for (let rank = 2; rank <= 14; rank += 1) {
    if (!seen.has(encodeCard('♥', rank))) ranks.push(rank);
  }
  return ranks;
}

function guaranteedPublicHeartStopper(
  ownHandHearts: readonly CardCode[],
  unseenRanks: readonly number[],
): CardCode | null {
  if (ownHandHearts.length === 0) return null;
  const otherHearts = ownHandHearts.length - 1;
  const sorted = [...ownHandHearts].sort(
    (left, right) => cardRank(left) - cardRank(right),
  );
  for (const card of sorted) {
    const rank = cardRank(card);
    const higherUnseen = unseenRanks.filter((unseen) => unseen > rank).length;
    if (otherHearts > higherUnseen) return card;
  }
  return null;
}

const PUBLIC_HEART_VALUES: Readonly<Record<number, number>> = {
  5: -10, 6: -10, 7: -10, 8: -10, 9: -10, 10: -10,
  11: -20, 12: -30, 13: -40, 14: -50,
};
const PUBLIC_DANGER_THRESHOLD = -800;

function publicPileScore(
  cards: readonly CardCode[],
  lit: ReadonlySet<CardCode>,
  redDoubled: boolean,
): number {
  const hasPig = cards.includes(PIG);
  const hasSheep = cards.includes(SHEEP);
  const hasTransformer = cards.includes(TRANSFORMER);
  const hearts = cards.filter((card) => cardSuit(card) === '♥');
  const heartSum = hearts.reduce(
    (sum, card) => sum + (PUBLIC_HEART_VALUES[cardRank(card)] ?? 0),
    0,
  );
  const base = (hasPig ? -100 : 0) + (hasSheep ? 100 : 0) + heartSum;
  const lighting =
    (hasPig && lit.has(PIG) ? -100 : 0) +
    (hasSheep && lit.has(SHEEP) ? 100 : 0) +
    (redDoubled ? heartSum : 0);
  const fullRed = hearts.length === 13
    ? (redDoubled ? 400 : 200) - heartSum * (redDoubled ? 2 : 1)
    : 0;
  const before = base + lighting + fullRed;
  if (!hasTransformer) return before;
  return before * (lit.has(TRANSFORMER) ? 4 : 2);
}

function preservingHeartStopperRisksDanger(
  observation: V2PolicyObservation,
  remainingHand: readonly CardCode[],
  redDoubled: boolean,
): boolean {
  const partner = SEATS.find(
    (seat) => seat !== observation.seat && !isOpponentOf(observation.seat, seat),
  );
  if (partner === undefined) return false;
  const seen = publiclySeenCards(observation);
  const transformerLoose =
    !seen.has(TRANSFORMER) &&
    !observation.currentTrick.some((play) => play.card === TRANSFORMER);
  const teamHasTransformer =
    observation.capturedCards[observation.seat].includes(TRANSFORMER) ||
    observation.capturedCards[partner].includes(TRANSFORMER) ||
    remainingHand.includes(TRANSFORMER);
  if (!transformerLoose && !teamHasTransformer) return false;
  const lit = new Set(observation.litCards);
  const ownRiskPile = [
    ...observation.capturedCards[observation.seat],
    ...remainingHand.filter(
      (card) =>
        card === PIG ||
        card === TRANSFORMER ||
        cardSuit(card) === '♥',
    ),
    ...(transformerLoose ? [TRANSFORMER] : []),
  ];
  const projected =
    (observation.teamScores?.[teamForSeat(observation.seat)] ?? 0) +
    publicPileScore(ownRiskPile, lit, redDoubled) +
    publicPileScore(observation.capturedCards[partner], lit, redDoubled);
  return projected <= PUBLIC_DANGER_THRESHOLD;
}

function heartStopperPreserveBias(
  observation: V2PolicyObservation,
  card: CardCode,
): number {
  const trick = observation.currentTrick;
  if (trick.length === 0 || pendingPlayersAfter(observation).length > 0) return 0;
  if (cardSuit(trick[0]!.card) !== '♥') return 0;
  const target = currentTrickWinner(trick).seat;
  if (!isOpponentOf(observation.seat, target)) return 0;
  if (
    SEATS.some(
      (seat) =>
        seat !== target &&
        observation.capturedCards[seat].some((held) => cardSuit(held) === '♥'),
    )
  ) {
    return 0;
  }
  if (!trick.some((play) => play.seat === target && cardSuit(play.card) === '♥')) {
    return 0;
  }
  const targetHearts = observation.capturedCards[target].filter(
    (held) => cardSuit(held) === '♥',
  ).length;
  const targetLitHeartA = observation.revealedLights.some(
    (light) => light.seat === target && light.card === HEART_A,
  );
  if (!(targetHearts >= 4 || targetLitHeartA)) return 0;
  const ownHearts = observation.hand.filter((held) => cardSuit(held) === '♥');
  if (ownHearts.length < 2) return 0;
  const legalHearts = observation.legalCards
    .filter((held) => cardSuit(held) === '♥')
    .sort((left, right) => cardRank(left) - cardRank(right));
  if (legalHearts.length < 2) return 0;
  const unseen = publicUnseenHeartRanks(observation);
  if (guaranteedPublicHeartStopper(ownHearts, unseen) === null) return 0;
  const stopperAfter = (candidate: CardCode): CardCode | null =>
    guaranteedPublicHeartStopper(
      ownHearts.filter((held) => held !== candidate),
      unseen,
    );
  const preserving = legalHearts.filter((candidate) => stopperAfter(candidate) !== null);
  const exhausting = legalHearts.filter((candidate) => stopperAfter(candidate) === null);
  if (preserving.length === 0 || exhausting.length === 0) return 0;
  if (!preserving.includes(card)) return 0;
  const redDoubled = observation.litCards.includes(HEART_A);
  if (
    preservingHeartStopperRisksDanger(
      observation,
      observation.hand.filter((held) => held !== card),
      redDoubled,
    )
  ) {
    return 0;
  }
  return POLICY_RULE_BONUS.HEART_STOPPER_PRESERVE;
}

function publicRuleBias(
  observation: V2PolicyObservation,
  card: CardCode,
): number {
  let bonus = 0;
  const hand = observation.hand;
  const trick = observation.currentTrick;
  const leadSuit = trick.length > 0 ? cardSuit(trick[0]!.card) : null;
  const firstHeartLead =
    leadSuit === '♥' && observation.firstLedSuitStatus['♥'] === 'NOT_LED';
  const handHearts = hand
    .filter((held) => cardSuit(held) === '♥')
    .sort((left, right) => cardRank(right) - cardRank(left));
  const highHearts = handHearts.filter((held) => cardRank(held) >= 11);
  const hasLowHeart = handHearts.some((held) => cardRank(held) <= 6);

  if (firstHeartLead && cardSuit(card) === '♥') {
    if (
      trick.length === 1 &&
      isOpponentOf(observation.seat, trick[0]!.seat) &&
      cardRank(trick[0]!.card) <= 9 &&
      handHearts.length >= 3 &&
      highHearts.length >= 2 &&
      hasLowHeart &&
      card === highHearts[1]
    ) {
      /*
       * P-72 public feed: enemy leads a low heart, we are second seat, partner
       * still acts, and we hold two high hearts plus a low exit. Play the
       * second-high heart so partner can take with K/A while we keep control.
       */
      bonus += POLICY_RULE_BONUS.FIRST_HEART_FEED;
    }
    if (trick.length === 3) {
      const currentBest = Math.max(
        ...trick
          .filter((play) => cardSuit(play.card) === '♥')
          .map((play) => cardRank(play.card)),
      );
      const existingWinner = currentTrickWinner(trick);
      const opponentCurrentlyWins = isOpponentOf(
        observation.seat,
        existingWinner.seat,
      );
      if (opponentCurrentlyWins) {
        const beating = handHearts
          .filter((held) => cardRank(held) > currentBest)
          .sort((left, right) => cardRank(left) - cardRank(right));
        if (beating[0] === card) {
          /* P-59 first-heart final cover: lowest beating heart. */
          bonus += POLICY_RULE_BONUS.FIRST_HEART_COVER;
        }
      } else if (currentBest >= 11) {
        /*
         * Partner deliberately fed a high heart (J or better) on the first
         * heart trick; take over with the lowest heart that beats it (K from
         * A/K/low) so partner's pile stays clean and the feed is not wasted.
         * This is the response P-72 feeds into.
         */
        const beating = handHearts
          .filter((held) => cardRank(held) > currentBest)
          .sort((left, right) => cardRank(left) - cardRank(right));
        if (beating[0] === card) {
          bonus += POLICY_RULE_BONUS.FIRST_HEART_TAKE_MIDDLE;
        }
      }
    }
  }

  if (card === TRANSFORMER && hasUnresolvedNegativeGoods(observation, card)) {
    const isLeading = trick.length === 0;
    if (isLeading) {
      /*
       * Do not lead the transformer while unresolved hearts/pig remain; the
       * multiplier can land back on our own negative pile.
       */
      bonus -= POLICY_RULE_BONUS.TRANSFORMER_NEGATIVE_GUARD;
    } else {
      const candidateWinner = currentTrickWinner([
        ...trick,
        { seat: observation.seat, card },
      ]);
      if (candidateWinner.team === teamForSeat(observation.seat)) {
        bonus -= POLICY_RULE_BONUS.TRANSFORMER_NEGATIVE_GUARD;
      }
    }
  }

  if (
    trick.length === 0 &&
    hand.includes(SHEEP) &&
    card === SHEEP
  ) {
    if (isEndgameSheepHandoff(observation, card)) {
      /*
       * P-36 endgame handoff: lead the sheep directly so partner's high diamond
       * / ♦A can take it; leading a low diamond first wastes that control.
       */
      bonus += POLICY_RULE_BONUS.SHEEP_ENDGAME_HANDOFF;
    } else if (!isPubliclyHighestRemaining(observation, card)) {
      /*
       * Do not throw an unsafe sheep into an open lead; opponents can simply
       * overtake it with a higher diamond.
       */
      bonus += POLICY_RULE_BONUS.UNSAFE_SHEEP_LEAD;
    }
  }

  if (
    !firstHeartLead &&
    trick.length > 0 &&
    trick.some((play) => play.card === SHEEP) &&
    cardSuit(card) === cardSuit(trick[0]!.card) &&
    cardRank(card) >= 13 &&
    currentTrickWinner([...trick, { seat: observation.seat, card }]).team ===
      teamForSeat(observation.seat) &&
    pendingPlayersAfter(observation).some((seat) => isOpponentOf(observation.seat, seat))
  ) {
    /*
     * Sheep security: our side currently wins the trick containing the sheep
     * and an opponent still acts behind us. Using a boss diamond (A/K) to take
     * or overcover the trick protects the sheep from a late overtake.
     */
    bonus += POLICY_RULE_BONUS.SECURE_SHEEP;
  }
  bonus += heartStopperPreserveBias(observation, card);
  bonus += enemySheepOpeningDiamondBias(observation, card);
  bonus += ownLitPigExitBias(observation, card);
  bonus += offSuitHeartFeedBias(observation, card);
  return bonus;
}

/**
 * Deterministic public heuristic used as the P2 policy model approximation.
 * It evaluates only the current trick's public cards and the acting hand:
 * the acting team prefers opponents to absorb risk cards and prefers itself to
 * take reward cards, while avoiding waste when scores tie. The added public
 * rule biases keep the behavior model from the known short-horizon traps.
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
  let base = ownTeamWins ? -netDanger : netDanger;
  if (
    observation.currentTrick.length === 0 &&
    card === SHEEP &&
    !isPubliclyHighestRemaining(observation, card) &&
    !isEndgameSheepHandoff(observation, card)
  ) {
    /*
     * Leading an unsafe sheep is not an immediate +1 reward: the current
     * winner is only the leader until three opponents/partner act.
     */
    base = 0;
  }
  return base + publicRuleBias(observation, card);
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
