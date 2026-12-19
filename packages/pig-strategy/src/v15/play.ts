import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardLabel,
  cardRank,
  cardSuit,
  encodeCard,
  isScoringCard,
  slamRoundScores,
  settleRoundAfterDeal,
  teamForSeat,
  type CardCode,
  type PlayDecision,
  type PlayDecisionContext,
  type Seat,
  type Suit,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { assertDecisionIsLegal } from '@card-platform/pig-domain';
import {
  DYNAMIC_SCORE,
  PLAY_PARAMETER_VERSION,
  PLAY_SCORE,
  POSTURE_WEIGHT,
  STRATEGY_DANGER_THRESHOLD,
} from './constants';
import {
  expectedTrickTeamValue,
  isHighestRemaining,
  isPubliclyHighestRemaining,
  isSheepCaptureControl,
  isTeammate,
  knownPlayedSet,
  knownTrickWinner,
  projectTrickWinner,
  projectedSeatScore,
  partnerPubliclyVoidOrEmptied,
  partnerShortSuitProfile,
  remainingGoodsValue,
  shownVoidIn,
  suitLength,
  trickRawValue,
  trickTeamValue,
  unseenSuitCards,
} from './evaluate';
import { evaluateLightingPosture, type LightingPosture } from './posture';
import {
  evaluateCandidatesWithLookahead,
  isEndgameLookaheadContext,
  shouldUseLookahead,
  type PolicyChooser,
} from './lookahead';
import {
  evaluateCardWithTaskPlan,
  ownLitPigExitRoute,
  partnerSheepLongSuitLeadCard,
  partnerShowedDiamondAce,
} from './planner';
import {
  analyzeDynamicPlay,
  dynamicBiasForCandidate,
} from './dynamic';
import { V15_SIGNAL_SYSTEM, type SignalLogEntry } from './signals';
import type { PlaySignalSystem } from '../playSignal';
import {
  buildTaskPlan,
  formatTaskPlan,
  guaranteedHeartStopper,
} from './tasks';
import { projectScoreOutlook } from '../valueJudgment';

export interface PlayTrace {
  readonly decision: PlayDecision;
  readonly signals: readonly SignalLogEntry[];
}

interface Candidate {
  readonly card: CardCode;
  readonly score: number;
  readonly reasons: readonly string[];
  /** Number of positive task-planner reasons; dynamic bias yields to them. */
  readonly taskReasonCount?: number;
  readonly staticScore?: number;
}

/**
 * Phase 1 requires the full public observation so the play core never guesses
 * from a partial context. Missing fields make the session fall back to baseline.
 */
export function hasV15PlayFields(context: PlayDecisionContext): boolean {
  return context.teamScores !== undefined &&
    context.totalPigHeads !== undefined &&
    context.wins !== undefined &&
    context.roundNumber !== undefined &&
    context.dealNumber !== undefined &&
    context.trickNumber !== undefined &&
    context.firstLedSuitStatus !== undefined &&
    context.playedCards !== undefined &&
    context.handCounts !== undefined &&
    context.leaderSeat !== undefined &&
    context.lightingStatus !== undefined;
}

function assertUnique<T>(values: readonly T[], name: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${name} contains duplicates`);
}

function assertCards(cards: readonly CardCode[], name: string): void {
  for (const card of cards) cardRank(card);
  assertUnique(cards, name);
}

function assertContext(context: PlayDecisionContext): void {
  const { seat, hand, legalCards, currentTrick } = context;
  if (legalCards.length === 0) throw new Error('Cannot choose from an empty legal set');
  assertCards(hand, 'Hand');
  assertCards(legalCards, 'Legal card set');
  const owned = new Set(hand);
  if (legalCards.some((card) => !owned.has(card))) {
    throw new Error('Legal card set contains a card not held by the acting seat');
  }
  assertUnique(currentTrick.map(({ seat: playedSeat }) => playedSeat), 'Current trick seats');
  assertUnique(currentTrick.map(({ card }) => card), 'Current trick cards');
  if (currentTrick.some(({ seat: playedSeat }) => playedSeat === seat)) {
    throw new Error('Acting seat has already played in the current trick');
  }
  if (currentTrick.length > 3) throw new Error('Current trick already has four cards');
  assertCards(context.litCards, 'Lit card set');
  for (const capturedSeat of ['S', 'E', 'N', 'W'] as const) {
    assertCards(context.capturedCards[capturedSeat], `Captured cards for ${capturedSeat}`);
  }
}

function isMiddle(rank: number): boolean {
  return rank >= 6 && rank <= 10;
}

/**
 * "中间留两头": relative to the cards we actually hold in a suit, a card with
 * both a lower and a higher same-suit companion is a middle card. This lets a
 * J (or Q) count as the middle card of e.g. 8/J/A or 10/J/K instead of only
 * fixed ranks 6-10.
 */
function isRelativeMiddleCard(
  card: CardCode,
  hand: readonly CardCode[],
): boolean {
  const suit = cardSuit(card);
  const rank = cardRank(card);
  const sameSuit = hand.filter((held) => cardSuit(held) === suit);
  return sameSuit.some((held) => cardRank(held) < rank) &&
    sameSuit.some((held) => cardRank(held) > rank);
}

/** Fixed 6–10 middle or a relative J/Q middle (e.g. 8/J/A or 10/Q/K). */
function isMiddlePlay(card: CardCode, hand: readonly CardCode[]): boolean {
  const rank = cardRank(card);
  if (isMiddle(rank)) return true;
  if (rank !== 11 && rank !== 12) return false;
  /*
   * A J/Q that has a connected higher sibling (e.g. ♦K/Q/x) is the lower half
   * of a connected top sequence: the connected "先大后小" convention wants K
   * before Q, so Q must stay in the J/Q secondary branch instead of being
   * promoted to a middle-card bonus that would invert that protocol.
   */
  const hasHigherConnected = hand.some(
    (held) =>
      cardSuit(held) === cardSuit(card) &&
      cardRank(held) === rank + 1,
  );
  return !hasHigherConnected && isRelativeMiddleCard(card, hand);
}

/** Connected cards (e.g. ♥5/♥6, ♥3/♥4) lead/follow with the larger one first. */
function hasLowerConnectedCard(card: CardCode, hand: readonly CardCode[]): boolean {
  const suit = cardSuit(card);
  const rank = cardRank(card);
  return rank >= 3 && rank <= 10 &&
    hand.some((held) => cardSuit(held) === suit && cardRank(held) === rank - 1);
}

/** The lowest card we still hold of this suit. */
function isSuitMinimumCard(card: CardCode, hand: readonly CardCode[]): boolean {
  const sameSuit = hand.filter((held) => cardSuit(held) === cardSuit(card));
  return sameSuit.length >= 2 &&
    cardRank(card) === Math.min(...sameSuit.map(cardRank));
}

/** Exactly two cards left in this suit: prefer the larger one first. */
function isHigherOfTwoCardSuit(card: CardCode, hand: readonly CardCode[]): boolean {
  const sameSuit = hand.filter((held) => cardSuit(held) === cardSuit(card));
  return sameSuit.length === 2 &&
    cardRank(card) === Math.max(...sameSuit.map(cardRank));
}

/**
 * "某花色全大": every card we still hold in this suit outranks every unseen
 * card of the suit held outside our hand. With no unseen outside card (for
 * example only North still has hearts), the suit is trivially all-big.
 */
function isAllBigSuit(
  card: CardCode,
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  const suit = cardSuit(card);
  const own = context.hand.filter((held) => cardSuit(held) === suit);
  if (own.length < 2) return false;
  const lowestOwn = Math.min(...own.map(cardRank));
  return unseenSuitCards(suit, context.hand, knownPlayed)
    .every((unseen) => cardRank(unseen) < lowestOwn);
}

/**
 * 残局“需要用最小牌脱手”的例外。残局中最小牌若用于安全垫出（缺门垫牌，
 * 或跟牌时本来就赢不了本墩），允许放弃“先大后小/保留最小牌”，免得为了
 * 牌序把最小牌留到被迫上手。领出时只对非计分牌放行，避免把负分牌当脱手张。
 */
function endgameMinimumShedAllowed(
  card: CardCode,
  context: PlayDecisionContext,
): boolean {
  if (!isEndgame(context)) return false;
  if (!isSuitMinimumCard(card, context.hand)) return false;
  if (context.currentTrick.length === 0) return !isScoringCard(card);
  const leadSuit = cardSuit(context.currentTrick[0].card);
  const suit = cardSuit(card);
  if (suit !== leadSuit) return true;
  const bestLeadRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === suit)
      .map((play) => cardRank(play.card)),
  );
  return cardRank(card) < bestLeadRank;
}

/**
 * 残局跟牌时，若本门最小牌必输而手里还有能赢的同门牌，用最小牌安全脱手
 * 可以避免上手。这条也是 S-25 “最小牌=末张”信号的显式例外。
 */
function endgameSafeMinimumAvoidsLead(
  card: CardCode,
  context: PlayDecisionContext,
): boolean {
  if (!isEndgame(context)) return false;
  if (!isSuitMinimumCard(card, context.hand)) return false;
  if (context.currentTrick.length === 0) return false;
  const leadSuit = cardSuit(context.currentTrick[0].card);
  if (cardSuit(card) !== leadSuit) return false;
  const bestLeadRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === leadSuit)
      .map((play) => cardRank(play.card)),
  );
  const cardLoses = cardRank(card) < bestLeadRank;
  const otherWinningCard = context.legalCards.some((other) =>
    other !== card &&
    cardSuit(other) === leadSuit &&
    cardRank(other) > bestLeadRank,
  );
  return cardLoses && otherWinningCard;
}

function isPartnerShortSellSuit(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  suit: Suit,
): boolean {
  const profile = partnerShortSuitProfile(context, taskPlan.partner);
  if (profile === null) return false;
  if (profile.suit === suit && profile.emptied) return true;
  return profile.secondShortSuit === suit && profile.secondShortEmptied;
}

/**
 * P-51 最小牌纪律的例外：收全红/满贯/收满贯时垫小留大、只剩羊需要控牌、
 * 残局阶段需要用最小牌脱手、主动用最小牌给同伴卖货。
 */
/**
 * Whether keeping the minimum card would block an explicit partnership sell:
 * partner's short suit has been emptied, partner lit the sheep and we are
 * working the diamond sheep suit, or partner lit negative goods and is
 * publicly void/emptied in this suit. This deliberately does NOT exempt every
 * suit just because HELP_PARTNER_SELL is active (1_1_3 (1) T1 ♥2).
 */
function minimumCardHelpsPartnerSell(
  card: CardCode,
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): boolean {
  const suit = cardSuit(card);
  if (isPartnerShortSellSuit(context, taskPlan, suit)) return true;
  const partner = taskPlan.partner;
  const partnerLights = taskPlan.lightsBySeat[partner];
  const partnerLightSheep = partnerLights.includes(SHEEP) && taskPlan.sheepOwner === null;
  if (partnerLightSheep && suit === '♦') return true;
  const partnerLitNegative = [PIG, HEART_A].some((goods) =>
    partnerLights.includes(goods) &&
    !Object.values(context.capturedCards).some((cards) => cards.includes(goods)),
  );
  return partnerLitNegative && partnerPubliclyVoidOrEmptied(context, partner, suit);
}

function minimumCardException(
  card: CardCode,
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): boolean {
  if (endgameMinimumShedAllowed(card, context)) return true;
  const tasks = taskPlan.tasks;
  if (tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM' ||
    task.kind === 'CAPTURE_OPP_SHEEP' ||
    task.kind === 'SELL_OWN_SHEEP' ||
    task.kind === 'CLEAR_PIG_EXIT'
  )) {
    return true;
  }
  if (context.hand.includes(SHEEP)) return true;
  if (
    tasks.some((task) => task.kind === 'HELP_PARTNER_SELL') &&
    minimumCardHelpsPartnerSell(card, context, taskPlan)
  ) {
    return true;
  }
  if (isPartnerShortSellSuit(context, taskPlan, cardSuit(card))) return true;
  return partnerLedSuitTwice(context, taskPlan.partner, cardSuit(card));
}

/**
 * 首墩无猪/足长猪圈、且没有敌方亮牌时，首引小♠是 P-01/S-01 宣告，不按
 * 常规牌序处理。自己亮出的羊/变仍在手里，不应阻断这条首引宣告。
 */
function isOpeningSmallSpadeLeadContext(
  context: PlayDecisionContext,
): boolean {
  if (context.currentTrick.length > 0) return false;
  if ((context.trickNumber ?? 1) !== 1) return false;
  const hand = context.hand;
  if (context.litCards.some((card) => !hand.includes(card))) return false;
  if (hand.includes(PIG)) return false;
  const spadeCount = suitLength(hand, '♠');
  const spadePenCount = hand.filter(
    (held) => cardSuit(held) === '♠' && cardRank(held) >= 13,
  ).length;
  return spadePenCount === 0 || (spadePenCount === 1 && spadeCount >= 4);
}

/**
 * Second half of a deal whose remaining hand is mostly negative scoring cards
 * (hearts / the pig). In that shape the remaining non-scoring cards are pure
 * exit cards: shed the biggest one first instead of mechanically keeping the
 * middle rank and dragging a boss into a later forced trick.
 */
function isLateNegativeShedCard(
  card: CardCode,
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): boolean {
  if (isScoringCard(card)) return false;
  if ((context.trickNumber ?? 1) < 7) return false;
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM'
    )
  ) {
    return false;
  }
  /*
   * While an opponent's lit sheep is still live and we hold its capture
   * control, high cards are not dead negative-shed exits: they are the future
   * sheep-capture controls. Shed small cards and keep the big ones.
   */
  if (
    taskPlan.tasks.some(
      (task) => task.kind === 'CAPTURE_OPP_SHEEP' && task.status === 'ACTIVE',
    )
  ) {
    return false;
  }
  const negativeCount = context.hand.filter(
    (held) => cardSuit(held) === '♥' || held === PIG,
  ).length;
  return negativeCount * 2 > context.hand.length;
}

function isEndgame(context: PlayDecisionContext): boolean {
  return context.hand.length <= 5;
}

/** Seats still to act in the current trick after the acting seat has played. */
function pendingSeatsAfterActingSeat(context: PlayDecisionContext): Seat[] {
  if (context.currentTrick.length === 0) return [];
  const played = new Set(context.currentTrick.map((play) => play.seat));
  played.add(context.seat);
  const lastIndex = SEATS.indexOf(context.seat);
  const pending: Seat[] = [];
  for (let offset = 1; offset < SEATS.length; offset += 1) {
    const seat = SEATS[(lastIndex + offset) % SEATS.length] as Seat;
    if (!played.has(seat)) pending.push(seat);
  }
  return pending;
}

/**
 * Any negative scoring card still unseen by the acting seat: an unplayed heart
 * or the pig. Public voids alone do not create risk if there is nothing left
 * to dump.
 */
function hasUnseenNegativeCard(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  const seen = new Set<CardCode>(knownPlayed);
  for (const card of context.hand) seen.add(card);
  for (const play of context.currentTrick) seen.add(play.card);
  for (let rank = 2; rank <= 14; rank += 1) {
    if (!seen.has(encodeCard('♥', rank))) return true;
  }
  return !seen.has(PIG);
}

/**
 * Positive remaining goods mean the team still has something worth winning,
 * typically a lit sheep. In that state the endgame discard order flips: small
 * cards go first and boss cards stay as future controls. If the pool is
 * negative, the old "shed the boss" order still applies.
 */
function positiveEndgamePoolValue(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): number | null {
  const value = remainingGoodsValue(context, knownPlayed);
  if (value <= 0) return null;
  if (knownPlayed.has(SHEEP) ||
    context.currentTrick.some((play) => play.card === SHEEP)) {
    return null;
  }
  return value;
}

/**
 * Partner already captured the transformer, the lit sheep is still live, and
 * both opponents are publicly void in diamonds. In this safe sheep-route the
 * partner should take the sheep, so we dump big diamonds and keep small ones
 * instead of competing for the lead. If partner has a visible difficulty
 * (pig/negative hearts), keep the controls to protect that transformer pile.
 */
function partnerTransformerTakesSheepSafely(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  if (knownPlayed.has(SHEEP)) return false;
  if (context.currentTrick.some((play) => play.card === SHEEP)) return false;
  if (!new Set(context.litCards).has(SHEEP)) return false;
  const partner = SEATS.find(
    (candidate) => candidate !== context.seat && isTeammate(context.seat, candidate),
  );
  if (partner === undefined) return false;
  const transformerOwner = SEATS.find(
    (candidate) => context.capturedCards[candidate].includes(TRANSFORMER),
  );
  if (transformerOwner !== partner) return false;
  const opponents = SEATS.filter((candidate) => !isTeammate(context.seat, candidate));
  if (!opponents.every((opponent) => shownVoidIn(context, opponent, '♦'))) return false;
  return !context.capturedCards[partner].some(
    (card) =>
      card === PIG ||
      (cardSuit(card) === '♥' && cardRank(card) >= 5),
  );
}

const DIAMOND_A = encodeCard('♦', 14);
const SPADE_A = encodeCard('♠', 14);
const DIAMOND_K = encodeCard('♦', 13);
const DIAMOND_Q = encodeCard('♦', 12);
const CLUB_A = encodeCard('♣', 14);
/** J or better counts as a "big card" for the slam convention. */
const BIG_CARD_MIN_RANK = 11;

interface OpeningPermission {
  readonly allowed: boolean;
  readonly reason: string;
}

function completedTrickPlays(
  context: PlayDecisionContext,
): readonly (readonly TrickPlay[])[] {
  const played = context.playedCards ?? [];
  const current = context.currentTrick;
  let completed = played;
  if (current.length > 0 && played.length >= current.length) {
    const tail = played.slice(played.length - current.length);
    const matchesCurrent = tail.every(
      (play, index) => play.seat === current[index].seat && play.card === current[index].card,
    );
    if (matchesCurrent) completed = played.slice(0, played.length - current.length);
  }
  const tricks: TrickPlay[][] = [];
  for (let index = 0; index + 3 < completed.length; index += 4) {
    tricks.push(completed.slice(index, index + 4));
  }
  return tricks;
}

/**
 * Principle a: on our first voluntary lead of the deal, a diamond is only
 * allowed for the five team agreements below. The gate is card-aware because
 * the ♦A declaration (a.4) is a specific card, while the other routes may use
 * any diamond in the suit.
 */
function openingDiamondPermission(
  card: CardCode,
  context: PlayDecisionContext,
  plan: ReturnType<typeof buildTaskPlan>,
): OpeningPermission {
  const { hand } = context;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const lit = new Set(context.litCards);
  const sheepUnlit = !lit.has(SHEEP);
  const partnerLights = plan.lightsBySeat[plan.partner];
  const ownLights = plan.lightsBySeat[plan.seat];
  const partnerLitSheep = partnerLights.includes(SHEEP);
  const ownLitPig = ownLights.includes(PIG) && hand.includes(PIG);
  const diamondCount = suitLength(hand, '♦');
  const hasDiamondA = hand.includes(DIAMOND_A);
  const hasDiamondK = hand.includes(DIAMOND_K);
  const hasDiamondQ = hand.includes(DIAMOND_Q);

  if (card === SHEEP) {
    if (isHighestRemaining(SHEEP, hand, knownPlayed)) {
      return { allowed: true, reason: '羊已是最大剩余方片，首轮可直接落羊' };
    }
    if (partnerShowedDiamondAce(context, plan)) {
      return {
        allowed: true,
        reason: '同伴首圈小方片示♦A，领♦J让同伴♦A收羊（呆傻牵羊）',
      };
    }
    return { allowed: false, reason: '羊仍可能被更大方片压住，首轮不主动送羊' };
  }

  /*
   * Principle b: once partner has opened diamonds, continuing that suit is a
   * response to partner intent rather than a fresh declaration, so the
   * first-lead gate does not apply.
   */
  const partnerOpenedDiamond = completedTrickPlays(context).some(
    (trick) =>
      trick[0]?.seat === plan.partner && cardSuit(trick[0].card) === '♦',
  );
  if (partnerOpenedDiamond) {
    return { allowed: true, reason: '同伴已领方片，续领方片与同伴意图一致' };
  }

  const hasSmallDiamond = hand.some(
    (held) => cardSuit(held) === '♦' && held !== DIAMOND_A && cardRank(held) <= 10,
  );
  if (partnerLitSheep && hasDiamondA) {
    if (card === DIAMOND_A && hasSmallDiamond) {
      return {
        allowed: false,
        reason: '同伴亮羊且持♦A：首轮应出小方片示♦A（呆傻牵羊），保留♦A擒羊',
      };
    }
    return {
      allowed: true,
      reason: card === DIAMOND_A
        ? '同伴亮羊且仅持♦A，可直接领羊'
        : '同伴亮羊且持♦A，首轮小方片示♦A（保留♦A）',
    };
  }
  if (partnerLitSheep && hasDiamondK && hasDiamondQ && diamondCount >= 2) {
    return { allowed: true, reason: '同伴亮羊且持♦KQ，先♦K否认♦A，续♦Q肃清羊圈' };
  }
  if (
    partnerLitSheep &&
    !hasDiamondA &&
    diamondCount === 2 &&
    hasDiamondK &&
    card === DIAMOND_K
  ) {
    return { allowed: true, reason: '同伴亮羊且持♦K+小双张，先♦K否认♦A，续小♦示D短卖货' };
  }
  if (ownLitPig && diamondCount >= 1 && diamondCount <= 2) {
    return { allowed: true, reason: '自己亮猪且方片短门，领短方片表示从羊门卖猪' };
  }
  /*
   * 敌方亮羊（docs/出牌策略_1.txt 7.1）：
   * - 位于亮羊者上家：争取首轮领♦，破坏敌方同伴上手后的呆傻牵羊信号；
   * - 位于亮羊者下家：持4张以上方片且带羊圈（♦A/K/Q）时可主动领♦守羊。
   * 相对座位按行动顺序 SEATS 判定：上家是亮羊者前一位，下家是后一位。
   */
  const opponentSheepLighter = SEATS.find(
    (lighter) =>
      plan.lightsBySeat[lighter].includes(SHEEP) &&
      !isTeammate(context.seat, lighter),
  );
  if (opponentSheepLighter !== undefined) {
    const seatIndex = SEATS.indexOf(context.seat);
    const lighterIndex = SEATS.indexOf(opponentSheepLighter);
    if (seatIndex === (lighterIndex + 3) % 4) {
      return {
        allowed: true,
        reason: '敌方亮羊：位于亮羊者上家，首轮领♦破坏敌方呆傻牵羊信号',
      };
    }
    const hasSheepPen = hand.some(
      (held) => cardSuit(held) === '♦' && cardRank(held) >= 12,
    );
    if (seatIndex === (lighterIndex + 1) % 4 && diamondCount >= 4 && hasSheepPen) {
      return {
        allowed: true,
        reason: '敌方亮羊：位于亮羊者下家且持4张以上♦带羊圈，首轮领♦守羊',
      };
    }
  }
  if (sheepUnlit && card === DIAMOND_A && hasDiamondA && hasDiamondK && diamondCount >= 3) {
    return { allowed: true, reason: '羊未亮且持♦AK，领♦A后换门示控' };
  }
  if (
    sheepUnlit &&
    hand.includes(SHEEP) &&
    hand.every((held) => held === SHEEP || cardRank(held) >= BIG_CARD_MIN_RANK)
  ) {
    return { allowed: true, reason: '除羊外全是大牌，领方片冲满贯' };
  }
  return {
    allowed: false,
    reason: '首次上手方片闸门：未满足同伴亮羊、亮猪短门、♦AK示控或满贯条件',
  };
}

/** True when partner has already led `suit` in at least two completed tricks. */
function partnerLedSuitTwice(
  context: PlayDecisionContext,
  partner: Seat,
  suit: Suit,
): boolean {
  return completedTrickPlays(context).filter(
    (trick) => trick[0]?.seat === partner && cardSuit(trick[0].card) === suit,
  ).length >= 2;
}

/**
 * Endgame sheep-capture exception for the 2 convention. When partner still
 * owns the lit sheep and can shed it on the led suit, a lost trick is a
 * "keep the boss, dump the lowest" moment. Playing the 2 here is the correct
 * low discard even though another card of the suit remains in hand.
 */
function losingTwoKeepsSheepControl(
  card: CardCode,
  context: PlayDecisionContext,
  plan: ReturnType<typeof buildTaskPlan>,
): boolean {
  if (context.currentTrick.length === 0) return false;
  if (!plan.lightsBySeat[plan.partner].includes(SHEEP)) return false;
  if (plan.sheepOwner !== null) return false;
  const leadSuit = cardSuit(context.currentTrick[0].card);
  if (cardSuit(card) !== leadSuit) return false;
  if (leadSuit !== '♦' && !shownVoidIn(context, plan.partner, leadSuit)) {
    return false;
  }
  const suitRanks = context.hand
    .filter((held) => cardSuit(held) === leadSuit)
    .map((held) => cardRank(held));
  if (suitRanks.length < 2 || cardRank(card) !== Math.min(...suitRanks)) {
    return false;
  }
  const candidateTrick: readonly TrickPlay[] = [
    ...context.currentTrick,
    { seat: context.seat, card },
  ];
  const winner = projectTrickWinner(
    context,
    candidateTrick,
    knownPlayedSet(context.playedCards ?? [], context.capturedCards),
  ).winner;
  return winner !== context.seat && !isTeammate(context.seat, winner);
}

/**
 * Principle c: a 2 means "last card of this suit", except for the agreed
 * exceptions:
 *
 * - partner has led the short suit twice, so the third-round 2 helps sell;
 * - every other card in hand is big, so the 2 is part of a slam sprint;
 * - partner still owns the lit sheep and this lost trick should preserve the
 *   higher card for the future sheep-capture trick.
 *
 * The caller still keeps a 2 that is the strictly best card of its suit; this
 * preserves must-lose negative tricks and boss-control retention (see
 * `applyTwoSignalRule`).
 */
function twoAllowedDespiteSignal(
  card: CardCode,
  context: PlayDecisionContext,
  plan: ReturnType<typeof buildTaskPlan>,
  leading: boolean,
): boolean {
  const suit = cardSuit(card);
  if (suitLength(context.hand, suit) === 1) return true;
  /*
   * The first-round small diamond is the explicit S-02 / 呆傻牵羊 declaration.
   * Keep a 2 in that role even when the ordinary "2 = last card" convention
   * would otherwise filter it.
   */
  if (
    leading &&
    suit === '♦' &&
    card !== DIAMOND_A &&
    plan.lightsBySeat[plan.partner].includes(SHEEP) &&
    plan.sheepOwner === null &&
    context.hand.includes(DIAMOND_A) &&
    context.firstLedSuitStatus?.['♦'] === 'NOT_LED'
  ) {
    return true;
  }
  const leadSuit = leading ? null : cardSuit(context.currentTrick[0].card);
  /*
   * A void discard cannot win the trick, so a 2 here is a safe signal rather
   * than a misleading "last card" claim that costs control.
   */
  if (isSafeVoidTwoSignalCard(card, context)) return true;
  if (partnerLedSuitTwice(context, plan.partner, suit) && (leading || leadSuit === suit)) {
    return true;
  }
  /*
   * Explicit exceptions to the "smallest card = last card" convention:
   * - 收满贯时垫小留大：满贯/配合满贯路线中允许用最小牌脱手；
   * - 主动用最小牌给同伴卖货：卖货任务中的最小牌是配合动作；
   * - 最后残局跟唯一最小牌避免上手：残局跟牌时若只有这张最小牌不会赢墩，
   *   允许用它安全脱手，不要求为了信号浪费更大的牌。
   */
  if (plan.tasks.some((task) =>
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM' ||
    task.kind === 'SELL_OWN_HEART_A' ||
    task.kind === 'SELL_OWN_SHEEP' ||
    task.kind === 'SELL_OWN_TRANSFORMER' ||
    task.kind === 'CLEAR_PIG_EXIT'
  )) {
    return true;
  }
  if (
    plan.tasks.some((task) => task.kind === 'HELP_PARTNER_SELL') &&
    minimumCardHelpsPartnerSell(card, context, plan)
  ) {
    return true;
  }
  if (isPartnerShortSellSuit(context, plan, suit)) return true;
  if (endgameSafeMinimumAvoidsLead(card, context)) return true;
  /*
   * A following 2 that cannot possibly beat the current winning card is also
   * harmless: it preserves the suit's boss/exit structure instead of forcing
   * a wasteful overtake.
   */

  if (losingTwoKeepsSheepControl(card, context, plan)) return true;
  /*
   * A two-card hand such as ♠A + ♠2 is a must-lose trick, not a slam. Require
   * a genuinely big hand before treating the 2 as a slam-sprint exception.
   */
  return (
    context.hand.length >= 5 &&
    context.hand.every(
      (held) => held === card || cardRank(held) >= BIG_CARD_MIN_RANK,
    )
  );
}

/**
 * A 2 discarded while void in the led suit cannot win the trick, so it is a
 * safe signal rather than a misleading "last card" claim.
 */
function isSafeVoidTwoSignalCard(
  card: CardCode,
  context: PlayDecisionContext,
): boolean {
  if (context.currentTrick.length === 0) return false;
  if (cardRank(card) !== 2) return false;
  return cardSuit(card) !== cardSuit(context.currentTrick[0].card);
}

/** Drops misleading 2s unless they are last, an agreed exception, or strictly best. */
export function applyTwoSignalRule(
  context: PlayDecisionContext,
  plan: ReturnType<typeof buildTaskPlan>,
  candidates: readonly Candidate[],
): Candidate[] {
  const leading = context.currentTrick.length === 0;
  const kept: Candidate[] = [];
  for (const candidate of candidates) {
    if (cardRank(candidate.card) !== 2) {
      kept.push(candidate);
      continue;
    }
    if (twoAllowedDespiteSignal(candidate.card, context, plan, leading)) {
      const exceptionReason = isSafeVoidTwoSignalCard(candidate.card, context)
        ? '2字约定战术例外：缺门垫牌安全信号'
        : endgameSafeMinimumAvoidsLead(candidate.card, context)
          ? '2字约定战术例外：残局最小牌安全脱手避免上手'
          : null;
      kept.push(
        exceptionReason === null
          ? candidate
          : {
              ...candidate,
              reasons: [...candidate.reasons, exceptionReason],
            },
      );
      continue;
    }
    const sameSuitAlternatives = candidates.filter(
      (other) =>
        other.card !== candidate.card &&
        cardSuit(other.card) === cardSuit(candidate.card),
    );
    if (sameSuitAlternatives.length === 0) {
      kept.push(candidate);
      continue;
    }
    const bestAlternative = Math.max(
      ...sameSuitAlternatives.map((other) => other.staticScore ?? other.score),
    );
    if ((candidate.staticScore ?? candidate.score) > bestAlternative) {
      kept.push({
        ...candidate,
        reasons: [...candidate.reasons, '2字约定战术例外：本门唯一更优解'],
      });
    }
  }
  return kept.length > 0 ? kept : [...candidates];
}

function addReason(reasons: string[], condition: boolean, text: string): void {
  if (condition) reasons.push(text);
}

export function scoreLead(
  card: CardCode,
  context: PlayDecisionContext,
  posture: LightingPosture,
  knownPlayed: ReadonlySet<CardCode>,
  preserveBigForSlam: boolean,
  firstOwnLead: boolean,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  reasons: string[],
): number {
  const { hand, litCards, trickNumber } = context;
  const lit = new Set(litCards);
  const rank = cardRank(card);
  const suit = cardSuit(card);
  const firstTrick = (trickNumber ?? 1) === 1;
  const ownDanger = posture.kind === 'OWN_DANGER';
  const ownSurge = posture.kind === 'OWN_SURGE';
  const pigIsLitElsewhere = lit.has(PIG) && !hand.includes(PIG);
  const otherLights = [SHEEP, TRANSFORMER, HEART_A].some(
    (keyCard) => lit.has(keyCard) && !hand.includes(keyCard),
  );
  const noExternalLights = [...lit].every((litCard) => hand.includes(litCard));
  const hasPig = hand.includes(PIG);
  const spadeCount = suitLength(hand, '♠');
  const spadePenCount = hand.filter(
    (held) => cardSuit(held) === '♠' && cardRank(held) >= 13,
  ).length;
  /**
   * P-01 branch A / S-01 only apply to a genuinely "no pig / no pig pen"
   * spade lead. A single pig pen is acceptable only with a fourth spade;
   * otherwise opening spades can gift the pig to the acting team.
   */
  const spadeLeadShowsNoDifficulty =
    !hasPig && (spadePenCount === 0 || (spadePenCount === 1 && spadeCount >= 4));
  /*
   * Partner lit sheep and we deliberately lead the third-highest card of our
   * long suit (P-56 branch A). This is not the "no difficulty" S-01 spade
   * declaration, so the two-pig-pen guard must not punish exactly that card;
   * other spade leads with two pens keep the guard.
   */
  const partnerSheepLongSuitLead = partnerSheepLongSuitLeadCard(context, taskPlan);
  const isPartnerSheepLongSuitLead =
    partnerSheepLongSuitLead !== null && card === partnerSheepLongSuitLead;
  const pigUnlanded = !knownPlayed.has(PIG);
  /** 亮猪归谁：`revealedLights` 里猪的亮牌者，可能缺席（信息不全）。 */
  const pigLighter = context.revealedLights?.find((light) => light.card === PIG)?.seat ?? null;
  const opponentLitPig = pigLighter !== null && !isTeammate(context.seat, pigLighter);
  /**
   * P-04/P-57（V1.5.2 重写）：敌方亮猪未落时，这头猪早晚要落进我们队 —— 亮猪者只要
   * 在一墩黑桃里有人能赢，就会把♠Q 垫给赢家；真正可选的只是“由谁收”：
   *   - 我们自己收：自己这堆通常不带变压器，−200 按 ×1 记；
   *   - 让带亮变（×4）的同伴收：−200 被放大成 −800。
   * 所以持♠K/♠A 时应主动用猪圈把亮猪接过来，而且**第一次有机会就接**（第一手上手
   * 就领，别先出小♠把时机拖后）。拖到后面，亮猪者一旦把♠Q 垫给带亮变（×4）的
   * 同伴，−200 就会变成 −800；自己早接只按 ×1 计。
   * 亮猪者只剩♠Q 时改领小♠逼其自收窝猪 −400（更便宜）；满贯路线保留 K/A。
   */
  const enemyLitPigLive = pigUnlanded && opponentLitPig && !preserveBigForSlam;
  /**
   * P-04/P-57: an opponent's lit pig also lifts the S-01/P-01 “don't open spades”
   * guard below: opening a *low* spade here is the chase itself.
   */
  const runningOpponentPigPen = lit.has(PIG) && !hasPig;
  let score = 0;

  if (firstTrick) {
    /*
     * P-01 分支C：敌方亮猪、己方濒危（SA≤−800）或接近规则破产阈值时才改领
     * 安全短套。OWN_BUFFER（如 −720）只是缓冲带，不应压过分支A的无猪黑桃
     * 首引；1_1_7 北家即因此错过首引♠。
     */
    const branchC = ownDanger || pigIsLitElsewhere;
    if (branchC) {
      const safeExit = !isScoringCard(card) && suit !== '♥';
      if (safeExit) {
        score += PLAY_SCORE.SHORT_SUIT_EXIT;
        reasons.push('P-01 分支C：危险/敌方亮猪，改领安全短套');
      }
      if (suit === '♥') {
        score += PLAY_SCORE.EARLY_HEART_LEAD;
        reasons.push('P-01 分支C：避免主动领红桃');
      }
    } else if (noExternalLights && spadeLeadShowsNoDifficulty) {
      if (suit === '♠' && !isScoringCard(card)) {
        score += PLAY_SCORE.EARLY_SPADE_LEAD;
        reasons.push('P-01 分支A：无猪/无猪圈，非猪黑桃首引，示 S 无困难');
        if (rank === 14) {
          score += PLAY_SCORE.EARLY_SPADE_ACE;
          reasons.push('P-01 分支A：合法则兑现♠A');
        } else if (rank <= 5) {
          score += PLAY_SCORE.EARLY_SMALL_SPADE;
          reasons.push('P-01 分支A：优先小♠等待首引解除');
        }
      }
      if (suit === '♥') {
        score += PLAY_SCORE.EARLY_HEART_LEAD;
        reasons.push('P-01 分支A：首墩不主动领红桃');
      }
    }
    if (otherLights && suit === '♥') {
      score += PLAY_SCORE.EARLY_HEART_LEAD;
      reasons.push('P-01：有亮牌时首墩避免送红桃');
    }
  }

  if (enemyLitPigLive && suit === '♠') {
    if (rank >= 13 && !hand.includes(TRANSFORMER)) {
      score += PLAY_SCORE.PIG_PEN_CAPTURE_LEAD +
        (firstOwnLead ? PLAY_SCORE.PIG_PEN_CAPTURE_FIRST_LEAD : 0) +
        (14 - rank) * 2;
      reasons.push(firstOwnLead
        ? 'P-04/P-57 敌方亮猪未落：第一手用♠K/♠A把亮猪接到自家墩（−200×1），别拖到亮变的同伴吃×4'
        : 'P-04/P-57 敌方亮猪未落：用♠K/♠A把亮猪接到自家墩，别让亮变的同伴吃×4');
    } else if (rank < 12) {
      score += PLAY_SCORE.CHASE_PIG_SPADE_LEAD;
      reasons.push('P-04/P-57 敌方亮猪未落：领小♠逼亮猪者自收窝猪（−400）优于己方接猪');
    }
  }

  if (
    suit === '♠' &&
    pigUnlanded &&
    !spadeLeadShowsNoDifficulty &&
    !runningOpponentPigPen &&
    !isPartnerSheepLongSuitLead
  ) {
    if (hasPig) {
      /*
       * With four or more spades the pig is not exposed by one low lead:
       * three spades remain to duck with. Prefer a small spade as a waiting
       * move instead of cashing a suit where both opponents are singleton,
       * which creates the voids they later use to dump pigs/hearts.
       */
      const waitingSmallSpade =
        !firstOwnLead &&
        !firstTrick &&
        spadeCount >= 4 &&
        card !== PIG &&
        rank <= 5;
      if (waitingSmallSpade) {
        score += PLAY_SCORE.WAITING_SMALL_SPADE;
        reasons.push('P-35/P-51 持猪且黑桃≥4：领最小♠等待，不主动卖猪、也不替敌方做缺门');
      } else {
        score += PLAY_SCORE.SPADE_OWN_PIG_LEAD;
        reasons.push('P-01/P-35 自己持猪，不主动领黑桃，避免自收猪');
      }
    } else {
      score += PLAY_SCORE.SPADE_PIG_PEN_LEAD;
      reasons.push('P-01 持猪圈但黑桃不足4张，不主动领黑桃');
    }
  }

  const lateNegativeShed = isLateNegativeShedCard(card, context, taskPlan);
  if (!isScoringCard(card)) {
    if (lateNegativeShed) {
      score += PLAY_SCORE.LATE_NEGATIVE_SHED + (rank - 2) * PLAY_SCORE.LATE_NEGATIVE_SHED_STEP;
      reasons.push('P-51 后半副余牌多为负分：脱手张优先扔大牌，不机械留中间张');
    } else if (isMiddlePlay(card, hand)) {
      score += PLAY_SCORE.MIDDLE_RANK + (rank - 6) * PLAY_SCORE.MIDDLE_RANK_HIGH_STEP;
      reasons.push('P-16 常规中间张：优先6–10，先大后小保留小牌脱手');
    } else if (rank === 11 || rank === 12) {
      score += PLAY_SCORE.JACK_QUEEN + (rank - 11) * PLAY_SCORE.JACK_QUEEN_HIGH_STEP;
      reasons.push('P-16/S-10 次选：J/Q，连张先大');
    } else if ((rank === 2 || rank === 3) && !isEndgame(context)) {
      score +=
        PLAY_SCORE.LOW_EXIT + (rank - 2) * PLAY_SCORE.LOW_EXIT_HIGH_STEP;
      reasons.push('P-51 保留2/3脱手张，连张先出较大一张');
    }
    if (suitLength(hand, suit) >= 4 && hand.some(
      (candidate) => cardSuit(candidate) === suit && (cardRank(candidate) === 14 || cardRank(candidate) === 13),
    )) {
      score += PLAY_SCORE.LONG_SUIT_ENTRY;
      reasons.push(`P-03 长套建立：${suit}${suitLength(hand, suit)}张且有上手张`);
    }
  }

  const ownFullRedHeartOrdering =
    cardSuit(card) === '♥' &&
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' || task.kind === 'OWN_SLAM',
    );
  if (
    !lateNegativeShed &&
    hasLowerConnectedCard(card, hand) &&
    rank >= 4 &&
    (rank <= 6 || ownFullRedHeartOrdering) &&
    rank <= 10 &&
    !(
      isEndgame(context) &&
      !isScoringCard(card) &&
      positiveEndgamePoolValue(context, knownPlayed) !== null
    )
  ) {
    score += PLAY_SCORE.LOW_EXIT_HIGH_STEP;
    reasons.push('P-51 连张先出较大一张');
  }

  const openingSmallSpadeContext =
    firstTrick && noExternalLights && spadeLeadShowsNoDifficulty && suit === '♠';
  if (
    !lateNegativeShed &&
    !openingSmallSpadeContext &&
    isSuitMinimumCard(card, hand) &&
    !minimumCardException(card, context, taskPlan)
  ) {
    score += PLAY_SCORE.MIN_CARD_HOLD;
    reasons.push('P-51 最小牌纪律：本门最小牌留作安全脱手/末张信号');
  }

  if (lit.has(card)) {
    score += PLAY_SCORE.LEAD_LIT_PENALTY;
    reasons.push('P-19 不主动领已亮牌');
  }

  if (card === SHEEP) {
    if (isHighestRemaining(SHEEP, hand, knownPlayed)) {
      score += PLAY_SCORE.SHEEP_HIGHEST;
      reasons.push('P-36 羊已是最大剩余方块，直接落');
    } else if (
      context.hand.length <= 4 &&
      hand.some((held) => cardSuit(held) === '♦' && cardRank(held) < cardRank(SHEEP))
    ) {
      score += PLAY_SCORE.SHEEP_ENDGAME_HANDOFF;
      reasons.push('P-36 残局持羊+低方片：直接领羊让同伴高方片/♦A收羊，避免先领低方片浪费同伴控制后羊被敌方大牌带走');
    } else {
      score += PLAY_SCORE.SHEEP_NOT_HIGHEST;
      reasons.push('P-36 羊仍可能被更大方块压住，不主动送羊');
    }
  }

  if (
    suit === '♦' &&
    card !== SHEEP &&
    !knownPlayed.has(SHEEP) &&
    !lit.has(SHEEP) &&
    !hand.includes(SHEEP) &&
    !lit.has(PIG)
  ) {
    const diamondControls = hand.filter(
      (candidate) => cardSuit(candidate) === '♦' && cardRank(candidate) > cardRank(SHEEP),
    ).length;
    score += diamondControls === 0
      ? PLAY_SCORE.DIAMOND_UNKNOWN_SHEEP
      : PLAY_SCORE.DIAMOND_UNKNOWN_SHEEP_WITH_CONTROL;
    if (rank <= 10) {
      score += PLAY_SCORE.DIAMOND_UNKNOWN_SHEEP_LOW;
      reasons.push('P-09 羊未亮：不主动领小方片，避免消耗同伴争羊控制张');
    }
    reasons.push(
      diamondControls === 0
        ? 'P-09 羊未亮且归属不明，不主动攻方片'
        : 'P-09 羊未亮，暂不主动动方片，避免把羊放跑',
    );
  }

  if (
    suit === '♠' &&
    rank >= 13 &&
    hand.includes(PIG) &&
    !knownPlayed.has(PIG) &&
    suitLength(hand, '♠') >= 4
  ) {
    score += PLAY_SCORE.PIG_PEN_LEAD;
    reasons.push('P-40 猪圈保护：持猪且黑桃≥4，不轻易下♠A/K');
  }

  if (card === PIG) {
    score -= 40;
    reasons.push('常规：不主动领猪，保留让对手自收的机会');
  }
  if (card === TRANSFORMER) {
    const solo = hand.every((candidate) => candidate === TRANSFORMER || !isScoringCard(candidate));
    const opponentSlamOrFullRed = taskPlan.tasks.some(
      (task) =>
        (task.kind === 'BREAK_OPP_FULL_RED' || task.kind === 'BREAK_OPP_SLAM') &&
        task.status === 'ACTIVE',
    );
    if (solo && opponentSlamOrFullRed) {
      score -= 120;
      reasons.push('P-61 敌方正在收全红/满贯：独拿变压器也不能主动领出送关键牌');
    } else {
      score += solo ? 80 : -40;
      reasons.push(solo ? '独拿变结构，可领出' : '非独拿变，避免主动领出放大风险');
    }
  }
  if (card === HEART_A) {
    score -= 40;
    reasons.push('P-11 不轻易领♥A，优先寻找垫牌路线');
  }

  if (ownDanger) {
    if (card === PIG) {
      score += PLAY_SCORE.OWN_DANGER_PIG;
      reasons.push('P-46 己方濒危：不主动领猪');
    }
    if (suit === '♥' && rank >= 11) {
      score += PLAY_SCORE.OWN_DANGER_HEART;
      reasons.push('P-46 己方濒危：不主动领大红桃');
    }
    if (card === SHEEP) {
      score += PLAY_SCORE.OWN_DANGER_SHEEP;
      reasons.push('P-46 己方濒危：正分牌小幅加权');
    }
  }
  if (ownSurge && card === SHEEP) {
    score += 20;
    reasons.push('P-37 己方冲线：正分牌加权');
  }

  if (isEndgame(context) && !isScoringCard(card)) {
    if (positiveEndgamePoolValue(context, knownPlayed) !== null) {
      if (rank <= 5) {
        score += PLAY_SCORE.POSITIVE_POOL_KEEP_LOW;
        reasons.push('P-52 正剩余货值：先领小牌，保留大牌后续控羊');
      } else if (rank >= 11) {
        score += PLAY_SCORE.POSITIVE_POOL_KEEP_HIGH;
        reasons.push('P-52 正剩余货值：不轻易领出大牌，留作后续控羊');
      }
    } else if (isHighestRemaining(card, hand, knownPlayed)) {
      score += PLAY_SCORE.ENDGAME_SHED;
      reasons.push('P-34 残局：优先脱手场最大非计分张');
    }
  }

  return score * POSTURE_WEIGHT[posture.kind];
}

/**
 * P-72 首次红桃喂同伴：敌方用小红桃首引、自己坐在第二家、同伴尚未行动，
 * 手里同时有至少两张 ♥J 以上的大红桃和一张 ♥6 以下的小红桃脱手张时，打
 * 次大红桃（例如 ♥Q/J 打 ♥J）而不是最低小红桃或最大红桃。这样同伴可以用
 * ♥K/♥A 收下本墩，自己保留最大红桃作后控并清理一张负分红桃；只读自己的
 * 手牌、当前墩与公开首引状态。
 */
function firstHeartPartnerFeedCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length !== 1) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♥') return null;
  if (context.firstLedSuitStatus?.['♥'] !== 'NOT_LED') return null;
  const leader = context.currentTrick[0].seat;
  if (isTeammate(context.seat, leader)) return null;
  if (cardRank(context.currentTrick[0].card) > 9) return null;
  const partner = taskPlan.partner;
  if (context.currentTrick.some((play) => play.seat === partner)) return null;
  if (!pendingSeatsAfterActingSeat(context).includes(partner)) return null;
  if (taskPlan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'HELP_PARTNER_SLAM' ||
    task.kind === 'BREAK_OPP_FULL_RED' ||
    task.kind === 'BREAK_OPP_SLAM'
  )) {
    return null;
  }
  const hearts = context.legalCards
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(right) - cardRank(left));
  if (hearts.length < 3) return null;
  const highHearts = hearts.filter((card) => cardRank(card) >= 11);
  if (highHearts.length < 2) return null;
  if (!hearts.some((card) => cardRank(card) <= 6)) return null;
  return highHearts[1] ?? null;
}

export function scoreFollow(
  card: CardCode,
  context: PlayDecisionContext,
  posture: LightingPosture,
  knownPlayed: ReadonlySet<CardCode>,
  preserveBigForSlam: boolean,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  reasons: string[],
): number {
  const { seat, hand, currentTrick, capturedCards, litCards, redDoubled } = context;
  const lit = new Set(litCards);
  const leadSuit = cardSuit(currentTrick[0].card);
  const existingWinner = knownTrickWinner(currentTrick);
  const finalPlayer = currentTrick.length === 3;
  const baselineValue = trickTeamValue(
    currentTrick,
    existingWinner,
    seat,
    capturedCards,
    lit,
    redDoubled,
  );
  const candidateTrick: readonly TrickPlay[] = [...currentTrick, { seat, card }];
  /*
   * The current partial-trick leader is only the final winner when this is the
   * last play. Otherwise a pending opponent may still beat it; use the public
   * projection so the immediate value reflects the likely winner.
   */
  const projection = projectTrickWinner(context, candidateTrick, knownPlayed);
  const winner = projection.winner;
  const ourTeamWinProbability = SEATS.reduce(
    (total, candidateSeat) => isTeammate(seat, candidateSeat)
      ? total + (projection.probabilities[candidateSeat] ?? 0)
      : total,
    0,
  );
  const opponentWinProbability = 1 - ourTeamWinProbability;
  /*
   * Price the whole win-probability distribution, not just the most likely
   * winner. A lit pig dumped on a 54%-likely opponent is not worth its full
   * face value because the remaining 46% self-captures it.
   */
  const immediate = expectedTrickTeamValue(context, candidateTrick, seat, knownPlayed);
  const raw = trickRawValue(candidateTrick, lit, redDoubled);
  const partnerWinning = existingWinner !== seat && isTeammate(seat, existingWinner);
  const opponentWinning = !isTeammate(seat, existingWinner);
  /*
   * `weWin` is a team-level projection; `candidateWins` asks whether the card
   * being scored can actually win the trick. Off-suit discards can never win,
   * so "overtake" penalties must use `candidateWins`, not the team projection.
   * Otherwise a void seat discarding ♥Q into a diamond trick is punished for
   * "overtaking" merely because the projection expects the partner to win.
   */
  const weWin = isTeammate(seat, winner);
  const candidateWins = winner === seat;
  const projectedOpponentWins = !isTeammate(seat, winner);
  const takesPartnerLead =
    partnerWinning && candidateWins && winner !== existingWinner;
  /*
   * P-20 不是“永远不反超同伴”的基本策略，只在少数确有理由的场合让墩：
   *   1. 自己收全红仍活着（OWN_FULL_RED 活跃）：红桃墩必须自己拿，P-20 不适用。
   *      否则南家一张♥8 暂时领先，就会把北家♥A/K/Q/9/7 的绝对全红压死。
   *   2. 同伴已经实际收过红桃：同伴是负分集中方，继续让他收，自己保持干净。
   *   3. 同伴亮着未落的变压器：让同伴保持干净，红桃负分由自己吸收。
   *   4. 自己亮着未落的变压器：自己要保持干净，红桃负分让同伴吸收。
   *   5. 普通红桃墩：若自己后续还能躲开同伴的大红桃，可以让；若躲不开（红桃
   *      已占手牌多数，后面每轮都被迫跟红桃），现在不接手也迟早会在后面吃进
   *      红桃，两家一起变负，不如从本墩开始把负分集中到一家，另一家负责领
   *      变压器。非红桃的安全墩仍按普通让墩处理，避免用♠A/♣A 白盖同伴的赢张。
   */
  const partnerSeat = taskPlan.partner;
  const partnerCapturedHearts = capturedCards[partnerSeat]
    .filter((held) => cardSuit(held) === '♥').length;
  const ownFullRedLive = taskPlan.tasks.some((task) => task.kind === 'OWN_FULL_RED');
  const partnerAlreadyCollectingHearts = partnerCapturedHearts > 0;
  const ownHearts = hand.filter((held) => cardSuit(held) === '♥');
  const nonHeartCount = hand.length - ownHearts.length;
  /*
   * 手里只剩一两张♥A/K 并不等于“躲不开”：只要还有足够的非红桃脱手张，就
   * 可以一直用小牌跟过同伴的大红桃，把♥A 留到自己选定的时机。真正躲不开的
   * 是红桃已经占手牌多数、后续每一轮都被迫跟红桃的情况。这时再不接手，红桃
   * 会轮流落到两家，两堆都变负；不如现在把负分集中到自己一家。
   */
  const cannotAvoidFutureHearts =
    ownHearts.length > 0 && ownHearts.length > nonHeartCount;
  const transformerStillLoose =
    !knownPlayed.has(TRANSFORMER) &&
    !currentTrick.some((play) => play.card === TRANSFORMER);
  const partnerHasLooseLitTransformer =
    transformerStillLoose &&
    taskPlan.lightsBySeat[partnerSeat].includes(TRANSFORMER);
  const ownHasLooseLitTransformer =
    transformerStillLoose &&
    hand.includes(TRANSFORMER) &&
    taskPlan.lightsBySeat[seat].includes(TRANSFORMER);
  const yieldsTrickToPartner =
    takesPartnerLead &&
    !ownFullRedLive &&
    (leadSuit === '♥'
      ? partnerAlreadyCollectingHearts ||
        ownHasLooseLitTransformer ||
        (!partnerHasLooseLitTransformer && !cannotAvoidFutureHearts)
      : true);
  const followingSuit = cardSuit(card) === leadSuit;
  const ownsLeadSuit = hand.some((candidate) => cardSuit(candidate) === leadSuit);
  const holdsSheep = hand.includes(SHEEP);
  const rank = cardRank(card);
  const ownDanger = posture.kind === 'OWN_DANGER';
  const firstHeartCover =
    finalPlayer &&
    leadSuit === '♥' &&
    context.firstLedSuitStatus?.['♥'] === 'NOT_LED' &&
    opponentWinning &&
    candidateWins &&
    cardSuit(card) === '♥';
  const pendingSeats = pendingSeatsAfterActingSeat(context);
  const pendingOpponents = pendingSeats.filter(
    (pendingSeat) => !isTeammate(seat, pendingSeat),
  );
  const protectingSheepWithWin =
    holdsSheep && card !== SHEEP && !isScoringCard(card) && immediate >= 0;
  /*
   * P-62: an opponent already wins, we overtake, and opponents still behind us
   * can dump hearts/pig into the trick. The partial trick often looks harmless
   * (raw = 0), so neither P-23 nor the immediate value sees the incoming
   * negative points. In the endgame a clean trick is not worth overtaking with
   * a boss card: the free negative dump is exactly how the boss turns into a
   * loss. This intentionally gives "do not take a negative trick" priority over
   * P-34 "shed the boss". Winning a clean trick to protect our own sheep
   * (P-55) is a deliberate exception.
   */
  const endgameNegativeDumpRisk =
    isEndgame(context) &&
    !finalPlayer &&
    opponentWinning &&
    candidateWins &&
    winner !== existingWinner &&
    raw === 0 &&
    pendingOpponents.length > 0 &&
    !protectingSheepWithWin &&
    hasUnseenNegativeCard(context, knownPlayed);

  /*
   * P-61: an opponent's lit transformer is still loose and that opponent is
   * behind us in this trick. If our side wins while our pile is negative, the
   * ×4 lands on that negative pile. Avoid overtaking such a trick.
   */
  const litTransformerLighter =
    context.revealedLights?.find((light) => light.card === TRANSFORMER)?.seat ??
    (lit.has(TRANSFORMER) && hand.includes(TRANSFORMER) ? seat : null);
  const enemyLooseLitTransformer =
    lit.has(TRANSFORMER) &&
    litTransformerLighter !== null &&
    !isTeammate(seat, litTransformerLighter) &&
    !knownPlayed.has(TRANSFORMER) &&
    !currentTrick.some((play) => play.card === TRANSFORMER) &&
    !hand.includes(TRANSFORMER);
  const winnerPileAfter = projectedSeatScore(
    [...capturedCards[winner], ...candidateTrick.map((play) => play.card)],
    lit,
    redDoubled,
  );
  const litTransformerDumpRisk =
    enemyLooseLitTransformer &&
    pendingSeats.includes(litTransformerLighter) &&
    (leadSuit === '♣' || shownVoidIn(context, litTransformerLighter, leadSuit)) &&
    weWin &&
    raw >= 0 &&
    winnerPileAfter < 0;

  /*
   * P-61 mirror: the partner is about to take a lit transformer (×4). Feeding
   * a pig or heart into that trick multiplies our own negative points, even
   * when a sell/avoid task otherwise rewards shedding the card.
   */
  const partnerReceivesLitTransformer =
    winner !== seat &&
    isTeammate(seat, winner) &&
    lit.has(TRANSFORMER) &&
    (capturedCards[winner].includes(TRANSFORMER) ||
      candidateTrick.some((play) => play.card === TRANSFORMER));
  const litTransformerPartnerDonation =
    partnerReceivesLitTransformer &&
    (card === PIG || cardSuit(card) === '♥');

  /*
   * P-61: donating our lit transformer to an opponent who is actively
   * collecting all red. The pile still looks negative while the hearts are
   * incomplete, so `immediate` rewards the ×4 today; after the full-red flip
   * the same ×4 multiplies a positive pile. Treat the active plan as the
   * signal, not the current pile sign.
   */
  const fullRedStillPossible = (target: Seat): boolean =>
    taskPlan.opponents.includes(target) &&
    taskPlan.tasks.some(
      (task) =>
        task.kind === 'BREAK_OPP_FULL_RED' &&
        task.target === target &&
        task.status === 'ACTIVE',
    ) &&
    SEATS
      .filter((other) => other !== target)
      .every((other) => taskPlan.heartsBySeat[other].length === 0) &&
    (
      taskPlan.heartsBySeat[target].length > 0 ||
      taskPlan.lightsBySeat[target].includes(HEART_A) ||
      context.currentTrick.some((play) => cardSuit(play.card) === '♥')
    );
  /*
   * 全红未断时，已收红桃不是确认负分。投影赢家可能被队友/另一个敌方拿走，
   * 但当前赢家仍可能赢下本墩继续全红；捐赠判断必须同时覆盖这两个事实，
   * 不能等收够6张才承认全红活着。
   */
  const recipientCollectingFullRed =
    fullRedStillPossible(winner) ||
    fullRedStillPossible(existingWinner);
  const litTransformerFullRedDonation =
    card === TRANSFORMER &&
    recipientCollectingFullRed;

  let score = immediate;
  if (finalPlayer) {
    score += immediate;
    reasons.push('P-25 末家确定：按本墩实际收益选择');
  }

  if (yieldsTrickToPartner) {
    if (finalPlayer && immediate > baselineValue + 10) {
      score += 10;
      reasons.push('P-20 同伴赢墩，但本墩收益明确更高时抢回');
    } else {
      score += finalPlayer
        ? PLAY_SCORE.PARTNER_TAKE_PENALTY
        : PLAY_SCORE.PARTNER_TAKE_SOFT_PENALTY;
      reasons.push('P-20 同伴当前赢墩，让墩');
    }
  }
  /*
   * P-20 的反向场景：红桃已经躲不开（手里红桃占多数），同伴当前这张红桃
   * 仍让给他只会让两家轮流吃负分。现在用最小的赢张接手，把负分集中到自家
   * 非变压器堆，同伴保持干净去领变压器。注意三点：
   *   - 自己亮着未落的变压器时不集中，否则 ×4 会放大自家负分；
   *   - 同伴已经在收红时不抢，避免拆掉同伴的全红/收红路线；
   *   - 不为了集中去兑现自己的亮货（例如亮♥A），那会把整墩红桃翻倍。
   */
  if (
    takesPartnerLead &&
    !ownFullRedLive &&
    leadSuit === '♥' &&
    cardSuit(card) === '♥' &&
    cannotAvoidFutureHearts &&
    !partnerAlreadyCollectingHearts &&
    !ownHasLooseLitTransformer &&
    !lit.has(card)
  ) {
    score += PLAY_SCORE.CONCENTRATE_HEART_NEGATIVE;
    reasons.push('P-20 反向：红桃已躲不开，用最小赢张把负分集中到自己一家，同伴保持干净领变压器');
  }

  /*
   * P-04/P-57 亮猪接线（跟随侧）：亮猪未落且由敌方亮出时，我们打出的任何黑桃大牌
   * （♠K/♠A）都是在“邀请”亮猪者把♠Q 垫上来、由我们把 −200 接进自家墩。这不是
   * 失误，而是主动挑一个更便宜的收猪人：自己这一堆通常 ×1，带亮变的同伴是 ×4。
   * 所以第一墩黑桃机会就要接，别等猪漂走。
   */
  const followPigLighter = context.revealedLights?.find((light) => light.card === PIG)?.seat ?? null;
  const followEnemyPigLive =
    followPigLighter !== null &&
    !isTeammate(seat, followPigLighter) &&
    lit.has(PIG) &&
    !hand.includes(PIG) &&
    !knownPlayed.has(PIG);
  /* 只有这张牌现在就能赢下同门领头时才谈“接猪”，否则等于白扔 K/A。 */
  const bestLeadSuitRank = Math.max(
    ...currentTrick
      .filter((play) => cardSuit(play.card) === leadSuit)
      .map((play) => cardRank(play.card)),
  );
  /*
   * 同伴已经赢着这墩黑桃、且同伴没有亮变×4 风险时，不要用猪圈反超同伴
   * 去接猪：让同伴把这一墩拿走，猪仍然留在亮猪者手里；等它只剩♠Q 时
   * 再领小♠逼其自收窝猪（−400），比我们现在用♠K/♠A 接 −200 更划算。
   */
  const partnerCanKeepSpadeTrick =
    partnerWinning && !partnerHasLitTransformer(context);
  if (
    followEnemyPigLive &&
    !preserveBigForSlam &&
    !hand.includes(TRANSFORMER) &&
    !partnerCanKeepSpadeTrick &&
    leadSuit === '♠' &&
    cardSuit(card) === '♠' &&
    rank >= 13 &&
    rank > bestLeadSuitRank &&
    !currentTrick.some((play) => play.card === PIG)
  ) {
    score += PLAY_SCORE.PIG_PEN_CAPTURE_FOLLOW;
    reasons.push('P-04/P-57 敌方亮猪未落：用♠K/♠A 把亮猪接到自家墩（−200×1），别让亮变的同伴吃×4');
  }

  if (opponentWinning && candidateWins) {
    if (raw < 0 && !firstHeartCover) {
      score += PLAY_SCORE.WIN_NEGATIVE_PENALTY;
      reasons.push('P-23 对手赢墩且本墩为负分，不抢');
    } else if (raw > 0 && ourTeamWinProbability >= 0.5) {
      /*
       * "能赢则争" is only a bonus when our side is actually the more likely
       * winner. A 37.5% partner branch behind an opponent's second-highest
       * card is not a reason to throw the sheep at the trick.
       */
      score += PLAY_SCORE.WIN_POSITIVE_BONUS;
      reasons.push('P-23 对手赢墩且本墩为正分，能赢则争');
    }
  }

  if (endgameNegativeDumpRisk) {
    score += PLAY_SCORE.WIN_NEGATIVE_PENALTY;
    reasons.push('P-62 残局：对手已赢且其后仍有敌方，不反超接下红桃/猪负分');
  }

  if (litTransformerDumpRisk) {
    score += PLAY_SCORE.LIT_TRANSFORMER_PENDING_RISK;
    reasons.push('P-61 敌方亮变未落且可垫入本墩：不抢会接负分的墩');
  }

  if (litTransformerPartnerDonation) {
    score += PLAY_SCORE.LIT_TRANSFORMER_PARTNER_DONATION;
    reasons.push('P-61 同伴将收亮变×4：不把猪/红桃垫进其墩');
  }

  if (litTransformerFullRedDonation) {
    score += PLAY_SCORE.LIT_TRANSFORMER_FULL_RED_DONATION;
    reasons.push('P-61 敌方正在收全红：不把变压器垫进将翻正的正分堆');
  }

  // Holding the sheep and letting an opponent win a safe trick is how the
  // sheep gets captured later. Win the trick back with a non-sheep card when
  // it costs no negative points (P-36/P-55). Judge "wins" against the current
  // trick, not the uncertain projection, and do not spend a boss K/A when a
  // lower same-suit card already beats the current winner.
  const highestTrickLeadRank = Math.max(
    ...currentTrick
      .filter((play) => cardSuit(play.card) === leadSuit)
      .map((play) => cardRank(play.card)),
  );
  const p55WinsNow =
    opponentWinning &&
    followingSuit &&
    rank > highestTrickLeadRank;
  const p55HasLowerWinner =
    p55WinsNow &&
    hand.some(
      (held) =>
        held !== card &&
        held !== SHEEP &&
        !isScoringCard(held) &&
        cardSuit(held) === leadSuit &&
        cardRank(held) > highestTrickLeadRank &&
        cardRank(held) < rank,
    );
  if (
    holdsSheep &&
    p55WinsNow &&
    !(rank >= 13 && p55HasLowerWinner) &&
    card !== SHEEP &&
    !isScoringCard(card) &&
    immediate >= 0
  ) {
    score += PLAY_SCORE.PROTECT_SHEEP_WIN;
    reasons.push('P-55 持羊且对手当前赢墩：用非羊牌夺回，避免羊被擒');
  }

  /*
   * Do not price sheep safety off the single most-likely winner. Even when the
   * projection leans toward partner, the opponent's share still loses the
   * sheep, so scale the discard penalty by that probability. A point estimate
   * from the single most-likely winner is not enough when a large minority
   * still captures the sheep.
   *
   * Keep the sheep unless partner is essentially certain to control the trick:
   * shedding it has no upside over discarding another card, while a capture is
   * a full 100-point swing. This mirrors the documented P-26 threshold ("do
   * not discard the sheep when the team win probability is below 0.92"). A
   * probability-scaled discount alone still let the 46%-risk line win, so add a
   * hard risk premium once the opponent's share is non-trivial.
   */
  if (card === SHEEP && ourTeamWinProbability < 0.92) {
    score += PLAY_SCORE.DISCARD_SHEEP_TO_OPPONENT * opponentWinProbability;
    if (opponentWinProbability >= 0.25) {
      score += PLAY_SCORE.SHEEP_CAPTURE_RISK;
    }
    reasons.push(
      `P-26 羊有${Math.round(opponentWinProbability * 100)}%概率被对手收下，不轻易垫出`,
    );
  }

  if (!weWin && projectedOpponentWins) {
    if (card === HEART_A && leadSuit !== '♥') {
      /*
       * P-55 保护 ♥A 是为了不要亲手拆掉敌方全红的阻挡张。若手里仍有另一张
       * 保证阻挡张（且还有旁门可安全垫出），把 ♥A 垫给敌方赢墩只是送出
       * −50 负分，敌方仍收不齐全红。1_1_1 T5 北家持 ♥A/K/7/5：丢弃 ♥A 后
       * ♥K 仍是保证阻挡张，不应再用旧罚分把 ♥A 留下、改垫♠8。
       */
      const remainingHearts = context.hand.filter(
        (held) => held !== HEART_A && cardSuit(held) === '♥',
      );
      const hasOffSuitAfterDiscard = context.hand.some(
        (held) => held !== HEART_A && cardSuit(held) !== '♥',
      );
      const stillHasStopper =
        hasOffSuitAfterDiscard &&
        guaranteedHeartStopper(
          remainingHearts,
          publicUnseenHeartRanks(context, knownPlayed),
        ) !== null;
      if (!stillHasStopper) {
        score += PLAY_SCORE.DISCARD_HEART_A_PROTECT;
        reasons.push('P-55 敌方赢墩时不轻易弃♥A');
      }
    }
    if (card === PIG) {
      reasons.push('P-24 缺门时把猪垫给敌方赢墩');
    }
  }

  const lateNegativeShed =
    isLateNegativeShedCard(card, context, taskPlan) &&
    (!followingSuit || raw === 0);
  if (lateNegativeShed) {
    score += PLAY_SCORE.LATE_NEGATIVE_SHED + (rank - 2) * PLAY_SCORE.LATE_NEGATIVE_SHED_STEP;
    reasons.push('P-51 后半副余牌多为负分：脱手张优先扔大牌，不机械留中间张');
  } else if (
    raw === 0 &&
    followingSuit &&
    suitLength(hand, leadSuit) >= 3 &&
    !isScoringCard(card)
  ) {
    if (isMiddlePlay(card, hand)) {
      score += PLAY_SCORE.MIDDLE_RANK + (rank - 6) * PLAY_SCORE.MIDDLE_RANK_HIGH_STEP;
      reasons.push('P-28/P-51 跟牌中间张：先大后小，保留小牌安全垫');
    } else if (rank === 2 || rank === 3) {
      score +=
        PLAY_SCORE.LOW_EXIT + (rank - 2) * PLAY_SCORE.LOW_EXIT_HIGH_STEP;
      reasons.push('P-51 跟牌保留2/3安全垫，连张先出较大一张');
    } else if (rank === 11 || rank === 12) {
      score += PLAY_SCORE.JACK_QUEEN + (rank - 11) * PLAY_SCORE.JACK_QUEEN_HIGH_STEP;
      reasons.push('P-28/S-10 跟牌J/Q次选，连张先大');
    }
  }

  /*
   * Connected low cards: lead/follow the larger one first (P-51 连张先大) so
   * the smaller sibling stays as a safe exit. Keep the bonus strictly a
   * tie-breaker so real tactical signals still dominate.
   */
  const ownFullRedHeartOrdering =
    cardSuit(card) === '♥' &&
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' || task.kind === 'OWN_SLAM',
    );
  if (
    !lateNegativeShed &&
    hasLowerConnectedCard(card, hand) &&
    rank >= 4 &&
    (rank <= 6 || ownFullRedHeartOrdering) &&
    rank <= 10 &&
    !(
      isEndgame(context) &&
      !isScoringCard(card) &&
      positiveEndgamePoolValue(context, knownPlayed) !== null
    )
  ) {
    score += PLAY_SCORE.LOW_EXIT_HIGH_STEP;
    reasons.push('P-51 连张先出较大一张');
  }

  if (
    !lateNegativeShed &&
    isSuitMinimumCard(card, hand) &&
    !minimumCardException(card, context, taskPlan)
  ) {
    score += PLAY_SCORE.MIN_CARD_HOLD;
    reasons.push('P-51 最小牌纪律：本门最小牌留作安全脱手/末张信号');
  }

  if (firstHeartCover) {
    score += PLAY_SCORE.FIRST_HEART_COVER + (rank - 2);
    reasons.push('P-59 本副首次红桃领出墩，末家盖红');
  }

  if (card === firstHeartPartnerFeedCard(context, taskPlan)) {
    score += PLAY_SCORE.PARTNER_HEART_FEED;
    reasons.push('P-72 首次红桃敌方小牌首引：打次大红桃喂同伴，保留最大红桃后控并清理负分红桃');
  }

  if (ownDanger) {
    if (candidateWins && raw < 0) {
      score += PLAY_SCORE.WIN_NEGATIVE_PENALTY;
      reasons.push('P-46 己方濒危：不收负分墩');
    }
    if (candidateWins && raw > 0) {
      score += PLAY_SCORE.OWN_DANGER_SHEEP;
      reasons.push('P-46 己方濒危：正分墩小幅加权');
    }
  }

  if (!followingSuit && !ownsLeadSuit) {
    reasons.push('P-24 缺门垫牌：按收墩方选择垫牌');
  }

  const alreadyLost =
    existingWinner !== null &&
    !isTeammate(seat, existingWinner) &&
    winner === existingWinner;
  const partnerSheepRoute = partnerTransformerTakesSheepSafely(context, knownPlayed);
  const liveSheepControl = context.hand.find(
    (held) => !isScoringCard(held) && isSheepCaptureControl(held, context, knownPlayed),
  );

  /*
   * P-34 does not only apply to the last five cards. Once the current trick is
   * already lost to an opponent and the lit sheep is still unclaimed, spending
   * the only diamond above it can never help this trick; it only removes the
   * future capture. The same reasoning that protects the control in the
   * endgame also applies in the middle game, especially when the sheep lighter
   * sits right behind us and can lead the sheep next.
   *
   * Keep the endgame branch below authoritative when the hand is short: there
   * P-52/P-53 also price the remaining goods and the partner's sheep route.
   */
  if (
    !isEndgame(context) &&
    liveSheepControl !== undefined &&
    alreadyLost &&
    !partnerSheepRoute &&
    !isScoringCard(card)
  ) {
    if (card === liveSheepControl) {
      score += PLAY_SCORE.SHEEP_CONTROL_WASTE;
      reasons.push('P-34 本墩已失，保留可擒亮羊的♦控制张');
    } else if (
      followingSuit &&
      cardSuit(card) === cardSuit(liveSheepControl)
    ) {
      score += PLAY_SCORE.SHEEP_CONTROL_KEEP_LOW;
      reasons.push('P-34 本墩已失，先垫小牌，保留可擒亮羊的♦控制张');
    }
  }

  if (isEndgame(context)) {
    const keepBig = positiveEndgamePoolValue(context, knownPlayed) !== null;
    if (!isScoringCard(card) && keepBig && partnerSheepRoute) {
      /*
       * Safe partner-sheep route: both opponents are publicly out of diamonds,
       * so the lit sheep cannot be stolen. Dump the boss cards and keep the low
       * ones instead of competing with the transformer-holding partner.
       */
      if (rank >= 11) {
        score += PLAY_SCORE.PARTNER_SHEEP_DUMP_HIGH;
        reasons.push('P-52/P-53 同伴持变且独占方片：扔大牌，留小牌给同伴收羊');
      } else if (rank <= 5) {
        score += PLAY_SCORE.PARTNER_SHEEP_KEEP_LOW;
        reasons.push('P-52/P-53 同伴持变且独占方片：保留小牌作安全垫');
      }
    } else if (!isScoringCard(card) && isSheepCaptureControl(card, context, knownPlayed)) {
      /*
       * When the trick is already gone, dumping the boss diamond looks like
       * "shedding" but actually throws away the only card that can overtake a
       * lit sheep later. Keep it and shed a small card instead.
       */
      if (alreadyLost) {
        score += PLAY_SCORE.SHEEP_CONTROL_WASTE;
        reasons.push('P-34 残局：本墩已失，保留可擒亮羊的♦控制张');
      }
    } else if (!isScoringCard(card) && keepBig) {
      if (rank <= 5) {
        score += PLAY_SCORE.POSITIVE_POOL_KEEP_LOW;
        reasons.push('P-52 正剩余货值：留大牌控羊，先垫小牌');
      } else if (rank >= 11) {
        score += PLAY_SCORE.POSITIVE_POOL_KEEP_HIGH;
        reasons.push('P-52 正剩余货值：不轻易垫大牌，留作后续控羊');
      }
    } else if (
      !isScoringCard(card) &&
      !endgameNegativeDumpRisk &&
      isHighestRemaining(card, hand, knownPlayed)
    ) {
      score += PLAY_SCORE.ENDGAME_SHED;
      reasons.push('P-34 残局：优先脱手场最大非计分张');
    }
  }

  /*
   * P-69: once our side has captured any heart, no opponent can still score
   * an all-red. A publicly boss spade (♠K/♠A) then has no full-red control
   * value left; it is just the card that will be forced to win a later spade
   * trick and swallow whatever negative card an opponent dumps on it. When
   * this trick is already decided against us, shed that boss now instead of
   * keeping it as a phantom control.
   *
   * The lit-pig exception is deliberate: with an enemy lit pig still loose the
   * pen is needed to choose who takes −200 (P-04/P-57), so this rule does not
   * interfere there. Any active positive plan (full red, slam, sheep capture,
   * selling goods) also keeps the boss: only purely defensive task lists
   * (avoid pig/hearts, dump negative) qualify.
   */
  const ourTeamCapturedHeart = SEATS.some(
    (other) =>
      isTeammate(seat, other) &&
      capturedCards[other].some((held) => cardSuit(held) === '♥'),
  );
  const liveLitPig = lit.has(PIG) && !knownPlayed.has(PIG);
  const onlyPassiveTasks = taskPlan.tasks.every((task) =>
    task.kind === 'AVOID_PIG' ||
    task.kind === 'AVOID_HEARTS' ||
    task.kind === 'DUMP_NEGATIVE',
  );
  const deadSpadeBoss =
    !isEndgame(context) &&
    !isScoringCard(card) &&
    cardSuit(card) === '♠' &&
    cardRank(card) >= 13 &&
    !hand.includes(PIG) &&
    !liveLitPig &&
    isPubliclyHighestRemaining(card, knownPlayed) &&
    ourTeamCapturedHeart &&
    winner !== seat &&
    onlyPassiveTasks;
  if (deadSpadeBoss) {
    score += PLAY_SCORE.DEAD_SPADE_BOSS_SHED;
    reasons.push(
      `P-69 同伴已收红桃、敌方全红已破：公开最大${cardLabel(card)}不再有控全红价值，趁本墩已失先卸掉，避免后续被迫收墩吃负分`,
    );
  }

  return score * POSTURE_WEIGHT[posture.kind];
}

function dedupeReasons(reasons: readonly string[]): string[] {
  return [...new Set(reasons)];
}

/**
 * Route-comparison weights relative to the heuristic score.
 *
 * A route is rewarded for its expected public-world value, penalised for its
 * worst public-world outcome (maximum loss) and lightly penalised for high
 * variance so a deterministic safe line beats a lucky high-variance gamble.
 * Ordinary endgame routes use a smaller tie-break weight so an existing
 * explicit task score (such as P-52 keep-the-control) is not drowned out by
 * low-sample MCTS noise; live pig + enemy lit transformer routes get a stronger
 * worst-case weight because a single ×4 branch can dominate the deal.
 */
const LOOKAHEAD_EXPECTED_WEIGHT = 70;
const LOOKAHEAD_WORST_WEIGHT = 30;
const LOOKAHEAD_VARIANCE_WEIGHT = 5;
const ENDGAME_EXPECTED_WEIGHT = 22;
const ENDGAME_WORST_WEIGHT = 14;
const ENDGAME_VARIANCE_WEIGHT = 4;
const RISK_MIDGAME_EXPECTED_WEIGHT = 90;
const RISK_MIDGAME_WORST_WEIGHT = 80;
const RISK_MIDGAME_VARIANCE_WEIGHT = 10;
const RISK_ENDGAME_EXPECTED_WEIGHT = 350;
const RISK_ENDGAME_WORST_WEIGHT = 500;
const RISK_ENDGAME_VARIANCE_WEIGHT = 20;

/**
 * Add the Phase-1 dynamic-model tie-break bias. The analysis is computed once
 * per candidate set; candidate features never choose a card on their own.
 */
export function applyDynamicBias(
  context: PlayDecisionContext,
  candidates: readonly Candidate[],
  taskPlan: ReturnType<typeof buildTaskPlan>,
): Candidate[] {
  /*
   * Yield to any positive task-planner recommendation and to plans that
   * deliberately spend controls (full red / slam). Task plans encode the
   * user-visible hard objectives; the dynamic layer is only a conservative
   * tie-break for positions without a clear task.
   */
  const controlSpendingTask = taskPlan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM',
  );
  if (
    controlSpendingTask ||
    candidates.some((candidate) => (candidate.taskReasonCount ?? 0) > 0)
  ) {
    return [...candidates];
  }

  const analysis = analyzeDynamicPlay(context, {
    includeWorlds: false,
    sampleCount: 1,
  });
  const featuresByCard = new Map(
    analysis.candidates.map((candidate) => [candidate.card, candidate]),
  );
  return candidates.map((candidate) => {
    const feature = featuresByCard.get(candidate.card);
    if (feature === undefined) return candidate;
    const bias = dynamicBiasForCandidate(feature, analysis.features);
    return {
      ...candidate,
      score: candidate.score + bias.score * DYNAMIC_SCORE.TIE_BREAK_SCALE,
      reasons: [...candidate.reasons, ...bias.reasons],
      taskReasonCount: 0,
    };
  });
}

/**
 * P-51 牌序：同一花色内强制“先大后小”，但不抬高该花色相对其他花色的
 * 整体竞争力（保持该花色原有最高分，只拉大目标大牌与同门小牌的差距），
 * 避免把“牌型选择”误变成“选择这个花色”。
 */
export function applySuitOrderingPreference(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  candidates: readonly Candidate[],
  knownPlayed: ReadonlySet<CardCode>,
): Candidate[] {
  const cloned = candidates.map((candidate) => ({
    ...candidate,
    reasons: [...candidate.reasons],
  }));
  const openingSmallSpade = isOpeningSmallSpadeLeadContext(context);
  const suits: readonly Suit[] = ['♠', '♥', '♦', '♣'];
  const partnerLitSheep =
    taskPlan.lightsBySeat[taskPlan.partner].includes(SHEEP) &&
    taskPlan.sheepOwner === null;
  for (const suit of suits) {
    const group = cloned.filter((candidate) => cardSuit(candidate.card) === suit);
    if (group.length < 2) continue;
    if (openingSmallSpade && suit === '♠') continue;
    /*
     * 同伴已缺门/短套打光的卖货路线必须保留最低牌；同门“两张先大后小”
     * 不能反过来破坏给同伴垫货的低牌。同伴亮羊仍按大牌领羊，不跳过。
     */
    const ownFullRedOrdering = taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' || task.kind === 'OWN_SLAM',
    );
    if (
      !partnerLitSheep &&
      !(ownFullRedOrdering && suit === '♥') &&
      (partnerPubliclyVoidOrEmptied(context, taskPlan.partner, suit) ||
        isPartnerShortSellSuit(context, taskPlan, suit))
    ) {
      continue;
    }
    const handSuit = context.hand.filter((held) => cardSuit(held) === suit);
    if (handSuit.length < 2) continue;
    const twoCard = handSuit.length === 2;
    const allBig = isAllBigSuit(group[0].card, context, knownPlayed);
    if (!twoCard && !allBig) continue;
    const minRank = Math.min(...handSuit.map(cardRank));
    const minCandidate = group.find((candidate) => cardRank(candidate.card) === minRank);
    if (
      minCandidate !== undefined &&
      endgameMinimumShedAllowed(minCandidate.card, context)
    ) {
      continue;
    }
    const desired = twoCard
      ? group.find((candidate) =>
          isHigherOfTwoCardSuit(candidate.card, context.hand))
      : [...group].sort(
          (left, right) => cardRank(right.card) - cardRank(left.card),
        )[0];
    if (desired === undefined) continue;
    const groupMax = Math.max(...group.map((candidate) => candidate.score));
    /*
     * P-51 牌序是同类牌的张数/顺序约定，不能反转价值判断：
     * 1) 本门含计分牌（猪/羊/变/红桃）时，牌的得失由任务与牌值决定，
     *    即使低牌分更高也不能把高牌抬上来（例如对手已赢墩时不能为守
     *    “两张先大后小”把羊垫给对手，也不能把红桃垫给赢墩的同伴）；
     * 2) 无计分牌时只允许校正 P-51 最小牌纪律本身的小额分差，分差更大
     *    说明低牌有真实战术价值（控牌/避墩/任务），保留原价值排序。
     */
    if (desired.score < groupMax) {
      const maxOrderingGap = Math.abs(PLAY_SCORE.MIN_CARD_HOLD) + 1;
      if (
        group.some((candidate) => isScoringCard(candidate.card)) ||
        groupMax - desired.score > maxOrderingGap
      ) {
        continue;
      }
      const delta = groupMax - desired.score;
      desired.score += delta;
      if (desired.staticScore !== undefined) desired.staticScore += delta;
    }
    /*
     * Keep the suit's competitiveness unchanged: never raise the ordered card
     * above the group's previous maximum. Only separate the lower same-suit
     * sibling below the ordered card so the top card wins within the suit
     * without stealing a cross-suit tie.
     */
    const lowerCap = groupMax - PLAY_SCORE.SUIT_ORDER_TIE_BREAK;
    for (const candidate of group) {
      if (candidate === desired || candidate.score <= lowerCap) continue;
      const delta = lowerCap - candidate.score;
      candidate.score += delta;
      if (candidate.staticScore !== undefined) candidate.staticScore += delta;
    }
    desired.reasons.push(
      allBig
        ? 'P-51 全大先大后小：本门全大先出大牌，留小牌收尾'
        : 'P-51 同门只剩两张：先出大牌、后出小牌',
    );
  }
  return cloned;
}

export function buildCandidates(
  context: PlayDecisionContext,
  posture: LightingPosture,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  leading: boolean,
  withDynamic = true,
): Candidate[] {
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const preserveBigForSlam = taskPlan.tasks.some(
    (task) => task.kind === 'OWN_SLAM' || task.kind === 'HELP_PARTNER_SLAM',
  );
  const partnerSlamUnblock = partnerSlamUnblockCard(context, taskPlan, knownPlayed);
  if (partnerSlamUnblock !== null) {
    return [{
      card: partnerSlamUnblock.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [partnerSlamUnblock.reason],
    }];
  }
  /*
   * Hard rule: when an opponent lit the pig and the spade trick is already
   * won by a card above our pen (partner's ♠A or an opponent's ♠A), shed the
   * ♠K pig pen instead of keeping it. Keeping K would let a later spade trick
   * force us to overtake and take the lit pig ourselves; without K the pig
   * lighter must win with ♠Q when it runs out of smaller spades (窝猪 −400).
   */
  const forcedShed = preserveBigForSlam
    ? null
    : forcedPigPenShedCard(context, taskPlan, knownPlayed);
  if (forcedShed !== null) {
    return [{
      card: forcedShed,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        `P-04/P-57 敌方亮猪未落：本墩已被更大的黑桃赢下，先卸${cardLabel(forcedShed)}猪圈，避免下一手被逼接猪`,
      ],
    }];
  }
  /*
   * Hard rule: once an opponent has lit the pig and we hold a spade pen, the
   * first spade opportunity must connect the pig.
   * Additive scores alone let ♦AK entries, long-suit setup and the first-lead
   * diamond gate win occasionally; lock the pen card so the rule is
   * deterministic (slam and lit-transformer exceptions are handled inside).
   */
  const forcedPen = preserveBigForSlam
    ? null
    : forcedPigPenCaptureCard(context, taskPlan, knownPlayed);
  if (forcedPen !== null) {
    return [{
      card: forcedPen,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        leading
          ? `P-04/P-57 敌方亮猪未落：第一手用${cardLabel(forcedPen)}把亮猪接到自家墩（−200×1），不让它漂到亮变的同伴`
          : `P-04/P-57 敌方亮猪未落：用${cardLabel(forcedPen)}把亮猪接到自家墩（−200×1），不让它漂到亮变的同伴`,
      ],
    }];
  }
  const forcedRedundantPen = preserveBigForSlam
    ? null
    : forcedRedundantPigPenShedCard(context, taskPlan);
  if (forcedRedundantPen !== null) {
    return [{
      card: forcedRedundantPen,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        `P-66 双猪圈卸张：黑桃≥4且持两张以上猪圈，先卸${cardLabel(forcedRedundantPen)}猪圈，保留较大猪圈控制`,
      ],
    }];
  }
  const forcedEarlyBoss = forcedEarlyShedSpadeBossCard(context, taskPlan, knownPlayed);
  if (forcedEarlyBoss !== null) {
    return [{
      card: forcedEarlyBoss.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedEarlyBoss.reason],
    }];
  }
  const forcedPostSheepSwitch = forcedPostSheepSwitchCard(context, taskPlan);
  if (forcedPostSheepSwitch !== null) {
    return [{
      card: forcedPostSheepSwitch.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedPostSheepSwitch.reason],
    }];
  }
  /*
   * 通用硬规则（仅用自己手牌与公开信息）：
   * - 同伴亮羊首张方片为♦A：自己持♦KQx 时跟♦K（非满贯/全红路线）；
   * - 同伴示♦A 后自己领出亮羊；
   * - 自己亮猪短方片首引卖猪；
   * - 敌方亮羊未落时保留♦A；
   * - 同伴收红路线中先卸♣A 避开变压器负分翻倍；
   * - 破敌方全红时领出/缺门垫最大红桃；
   * - 保留敌方收全红的最后保证阻挡张（P-73，仅留其他阻挡张或濒危/破产例外）；
   * - 跟红桃不无谓盖过同伴（对手赢红桃时按公开牌型与价值判断是否反超）。
   */
  const forcedOwnSheepLead = forcedOwnLitSheepLeadCard(context, taskPlan);
  if (forcedOwnSheepLead !== null) {
    return [{
      card: forcedOwnSheepLead,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        '任务：卖出高羊：♦J，同伴首圈小方片示♦A，领♦J让同伴♦A收羊（呆傻牵羊）',
      ],
    }];
  }
  const forcedPigShortDiamond = forcedOpeningPigShortDiamondLeadCard(context, taskPlan);
  if (forcedPigShortDiamond !== null) {
    return [{
      card: forcedPigShortDiamond,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        '开局：自己亮猪且方片短门，领短方片表示从羊门卖猪',
      ],
    }];
  }
  const forcedKeepDiamondAce = forcedKeepDiamondAceForEnemyLitSheepCard(context, taskPlan);
  if (forcedKeepDiamondAce !== null) {
    return [{
      card: forcedKeepDiamondAce,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        `P-36 敌方亮羊未落：保留♦A守羊，先跟${cardLabel(forcedKeepDiamondAce)}`,
      ],
    }];
  }
  const forcedSheepControlDiscard = forcedKeepSheepControlDiscardCard(
    context,
    taskPlan,
    knownPlayed,
  );
  if (forcedSheepControlDiscard !== null) {
    return [{
      card: forcedSheepControlDiscard.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedSheepControlDiscard.reason],
    }];
  }
  const forcedDiamondK = forcedDiamondKFollowConventionCard(context, taskPlan);
  if (forcedDiamondK !== null) {
    return [{
      card: forcedDiamondK.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedDiamondK.reason],
    }];
  }
  /*
   * 9.3 第三家羊圈硬锁只用于真实决策：推演内部沿用简化策略，避免低样本
   * rollout 因新硬锁改变既有牌序平局结果；实际触发时 applyLookahead 会直接
   * 跳过推演。
   */
  const forcedSheepPen = withDynamic
    ? forcedSheepPenThirdHandCard(context, taskPlan, knownPlayed)
    : null;
  if (forcedSheepPen !== null) {
    return [{
      card: forcedSheepPen.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedSheepPen.reason],
    }];
  }
  const forcedClubAce = forcedPartnerFullRedClubAceCard(context, taskPlan);
  if (forcedClubAce !== null) {
    return [{
      card: forcedClubAce,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        '任务：配合同伴收红，先卸♣A，避免后续被迫吃进♣10变压器负分翻倍',
      ],
    }];
  }
  const forcedBreakHeart = forcedBreakFullRedHeartCard(context, taskPlan);
  if (forcedBreakHeart !== null) {
    return [{
      card: forcedBreakHeart,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        `任务：破坏敌方全红，${leading ? '领出' : '缺门垫'}最大红桃${cardLabel(forcedBreakHeart)}，逼出/破坏敌方全红控制张`,
      ],
    }];
  }
  const forcedHeartFollow = forcedHeartFollowDisciplineCard(context, taskPlan);
  if (forcedHeartFollow !== null) {
    return [{
      card: forcedHeartFollow.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedHeartFollow.reason],
    }];
  }
  const forcedHeartStopper = forcedPreserveHeartStopperCard(
    context,
    taskPlan,
    knownPlayed,
  );
  if (forcedHeartStopper !== null) {
    return [{
      card: forcedHeartStopper.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedHeartStopper.reason],
    }];
  }
  /*
   * P-30 hard guard: an opponent who lit hearts and is probing with ♥10/J/Q
   * must be covered. Letting it through cashes ♥A/♥K for the all-red (and
   * possibly a slam); paying one doubled heart trick is far cheaper. The
   * override intentionally beats TRANSFORMER_MANAGEMENT/AVOID_HEARTS.
   */
  const forcedBreak = forcedBreakFullRedProbeCard(context, taskPlan);
  if (forcedBreak !== null) {
    return [{
      card: forcedBreak,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        `P-30 敌方亮红中张探路：用${cardLabel(forcedBreak)}果断盖过，打断全红/满贯路线（吃一墩红心负分也远好过让对方收全红）`,
      ],
    }];
  }
  const forcedFirstHeartCover = forcedFirstHeartCoverCard(context, taskPlan);
  if (forcedFirstHeartCover !== null) {
    return [{
      card: forcedFirstHeartCover.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedFirstHeartCover.reason],
    }];
  }
  const forcedOwnLitPigSpade = forcedOwnLitPigSpadeCard(
    context,
    taskPlan,
    knownPlayed,
  );
  if (forcedOwnLitPigSpade !== null) {
    return [{
      card: forcedOwnLitPigSpade.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedOwnLitPigSpade.reason],
    }];
  }
  const forcedOwnProbe = forcedOwnFullRedProbeCard(context, taskPlan, leading, knownPlayed);
  if (forcedOwnProbe !== null) {
    return [{
      card: forcedOwnProbe.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedOwnProbe.reason],
    }];
  }
  const forcedOwnSmallFollow = forcedOwnFullRedSmallFollowCard(
    context,
    taskPlan,
    leading,
  );
  if (forcedOwnSmallFollow !== null) {
    return [{
      card: forcedOwnSmallFollow.card,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [forcedOwnSmallFollow.reason],
    }];
  }
  /*
   * P-68 hard lock: with the pig in hand, clear the live ♠2 throw-in while we
   * still control the lead with a publicly boss spade. Shedding a side suit
   * first would hand the opponents the ♠2 window; the two-trick lookahead and
   * the heart-capture penalty only see the immediate trick and systematically
   * underrate this move.
   */
  const forcedSpadeClear = pigSpadeThrowInClearCard(context, taskPlan);
  if (forcedSpadeClear !== null) {
    return [{
      card: forcedSpadeClear,
      score: Number.MAX_SAFE_INTEGER,
      reasons: [
        `P-68 投入未清：持猪时先用公开最大张${cardLabel(forcedSpadeClear)}清♠2，避免被低牌投入后被迫自收猪`,
      ],
    }];
  }
  const evaluated = context.legalCards.map((card): Candidate => {
    const reasons: string[] = [];
    const baseScore = leading
      ? scoreLead(card, context, posture, knownPlayed, preserveBigForSlam, taskPlan.firstLead, taskPlan, reasons)
      : scoreFollow(card, context, posture, knownPlayed, preserveBigForSlam, taskPlan, reasons);
    /*
     * 红桃保留前提（同伴全红已死/不可信即不再机械留红）只在真实决策启用；
     * 推演内部沿用旧口径，避免低样本 rollout 改变既有牌序平局。
     */
    const taskEvaluation = evaluateCardWithTaskPlan(
      context,
      card,
      taskPlan,
      leading,
      withDynamic,
    );
    return {
      card,
      score: baseScore + taskEvaluation.score,
      reasons: [...reasons, ...taskEvaluation.reasons],
      taskReasonCount:
        taskEvaluation.score > 0 ? taskEvaluation.reasons.length : 0,
      staticScore: baseScore + taskEvaluation.score,
    };
  });

  /*
   * Principle a: the first voluntary lead is a declaring moment. Keep a
   * diamond only when the five-card / partner-sheep / pig-short-suit / ♦AK /
   * slam route applies, or when only diamonds are legal.
   */
  let pool = evaluated;
  if (withDynamic) pool = applyDynamicBias(context, pool, taskPlan);
  if (leading && taskPlan.firstLead) {
    const nonDiamond = pool.filter(
      (candidate) =>
        cardSuit(candidate.card) !== '♦' ||
        openingDiamondPermission(candidate.card, context, taskPlan).allowed,
    );
    if (nonDiamond.length > 0) pool = nonDiamond;
  }

  /*
   * 同门牌序只作用于真实决策，不改变推演内部策略（withDynamic=false），
   * 避免低样本推演因牌序细节改变对原任务路线的估值。
   */
  if (withDynamic) pool = applySuitOrderingPreference(context, taskPlan, pool, knownPlayed);
  // Principle c: keep the 2 signal trustworthy.
  pool = applyTwoSignalRule(context, taskPlan, pool);
  pool.sort((left, right) => right.score - left.score || left.card - right.card);
  return pool;
}

/**
 * Heuristic policy used for the *other* seats inside the lookahead. It must
 * never call the lookahead again, otherwise the rollout would recurse.
 */
const choosePolicyCard: PolicyChooser = (context) => {
  const posture = evaluateLightingPosture(
    context.teamScores ?? { A: 0, B: 0 },
    context.seat,
    context.dealNumber ?? context.roundNumber ?? 1,
  );
  const taskPlan = buildTaskPlan(context);
  const leading = context.currentTrick.length === 0;
  const [best] = buildCandidates(context, posture, taskPlan, leading, false);
  if (best === undefined) throw new Error('Lookahead policy produced no candidate');
  return best.card;
};

/**
 * 同伴是否亮着变压器。亮变同伴吃猪会按 ×4 放大，P-04/P-57 才值得
 * 主动用猪圈把猪接过来；否则接猪只是把 −200 从敌方手里搬到自己队，
 * 不如让亮猪者继续持猪、等其只剩♠Q 时逼其自收窝猪（−400）。
 */
function partnerHasLitTransformer(context: PlayDecisionContext): boolean {
  const lighter = context.revealedLights?.find((light) => light.card === TRANSFORMER)?.seat;
  return lighter !== undefined && isTeammate(context.seat, lighter);
}

/**
 * P-04/P-57 猪圈卸牌：敌方亮猪未落，当前黑桃墩已经被一张比我们猪圈更大的牌
 * 赢下，我们手里的♠K 无论跟不跟都改变不了本墩归属。把♠K垫在这张更大的牌下
 * 不会改变本墩结果，却能避免下一手被逼用♠K反超接猪；没有♠K 后，亮猪者用完
 * 小♠就只能用♠Q 赢墩，触发窝猪 −400。
 *
 * 赢下本墩的可以是同伴（同伴♠A），也可以是敌方（敌方♠A）：只要当前赢牌高于
 * 我方猪圈，卸掉猪圈就是安全的。限制条件沿用既有猪圈卸张口径：亮猪者是敌方、
 * 同伴没有亮变×4风险、我们没有全红/满贯任务；否则大牌仍有别的用途，不能为了
 * 卸猪圈牺牲完整路线。
 */
function forcedPigPenShedCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): CardCode | null {
  if (context.hand.includes(PIG)) return null;
  if (!new Set(context.litCards).has(PIG) || knownPlayed.has(PIG)) return null;
  const lighter = context.revealedLights?.find((light) => light.card === PIG)?.seat ?? null;
  if (lighter === null || isTeammate(context.seat, lighter)) return null;
  if (partnerHasLitTransformer(context)) return null;
  if (taskPlan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM'
  )) {
    return null;
  }
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♠') return null;
  if (context.currentTrick.some((play) => play.card === PIG)) return null;
  const winner = knownTrickWinner(context.currentTrick);
  /* 自己正赢着本墩时谈不上“垫掉”；同伴或敌方赢着都可以，只要赢牌高于猪圈。 */
  if (winner === context.seat) return null;
  const winningRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♠')
      .map((play) => cardRank(play.card)),
  );
  const shed = context.hand
    .filter((held) =>
      cardSuit(held) === '♠' &&
      cardRank(held) >= 13 &&
      cardRank(held) < winningRank &&
      context.legalCards.includes(held),
    )
    .sort((left, right) => cardRank(left) - cardRank(right));
  return shed[0] ?? null;
}

/**
 * P-66 双猪圈卸张：敌方持猪未亮、自己持两张以上猪圈（♠A/♠K）且黑桃较长时，
 * 两个猪圈是冗余的。跟出无分黑桃墩时先卸掉较小的猪圈，保留较大的控制张，
 * 避免后续被逼用大牌收猪或替敌收红桃。
 *
 * 复盘 1_3_2 第 1 墩：北家♠7 领、西家♠4、南家♠J，东家持♠A K 8 5 3。
 * 东家本身收不了全红，黑桃 5 张只需留一个猪圈；应在♠J 上卸♠K、保留♠A。
 * 旧逻辑对所有黑桃候选都给 0 分，按中间张顺序跟了♠8，把双猪圈一直留到后面。
 *
 * 只在以下条件同时满足时锁定：
 * - 跟牌（非领出），领出花色为黑桃，且本墩尚无任何计分牌；
 * - 自己手中无猪，且持≥2张猪圈、黑桃≥4张；
 * - 当前赢家是敌方（不反超同伴的赢牌）；
 * - 没有全红/满贯任务（这些路线仍需保留黑桃控制）。
 */
function forcedRedundantPigPenShedCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.hand.includes(PIG)) return null;
  const pigResolved =
    context.currentTrick.some((play) => play.card === PIG) ||
    Object.values(context.capturedCards).some((cards) => cards.includes(PIG));
  if (pigResolved) return null;
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♠') return null;
  if (context.currentTrick.some((play) => isScoringCard(play.card))) return null;
  if (suitLength(context.hand, '♠') < 4) return null;
  const pens = context.hand
    .filter((held) => cardSuit(held) === '♠' && cardRank(held) >= 13)
    .sort((left, right) => cardRank(left) - cardRank(right));
  if (pens.length < 2) return null;
  if (taskPlan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM'
  )) {
    return null;
  }
  const winner = knownTrickWinner(context.currentTrick);
  if (winner === context.seat || isTeammate(context.seat, winner)) return null;
  const shed = pens.find((held) => context.legalCards.includes(held));
  return shed ?? null;
}

/**
 * 顶张早卸（无收红/满贯希望时）：
 * 己方没有活跃的收全红/满贯路线时，公开最大的黑桃顶张（♠A/♠K）已没有
 * “控全红”或“保满贯”的价值。若自己手里还另有本门小牌，本墩又由同伴
 * 以较低黑桃赢着且没有任何计分牌，末家跟小牌会把顶张留成之后唯一能跟的
 * 黑桃，从而在后续被迫超车收进敌方垫给同伴的红桃/负分。此时趁本墩干净
 * 直接卸掉顶张，保留小牌做安全跟牌垫。
 *
 * 只依赖手牌与公开信息；已有活跃收全红/满贯任务时保留顶张；敌方亮猪未落
 * 时顶张还要用来决定谁接猪（P-04/P-57），不在此规则内提前卸掉。
 */
function forcedEarlyShedSpadeBossCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.hand.includes(PIG)) return null;
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♠') return null;
  if (pendingSeatsAfterActingSeat(context).length > 0) return null;
  if (
    taskPlan.tasks.some(
      (task) =>
        task.status === 'ACTIVE' &&
        (task.kind === 'OWN_FULL_RED' ||
          task.kind === 'HELP_PARTNER_FULL_RED' ||
          task.kind === 'OWN_SLAM' ||
          task.kind === 'HELP_PARTNER_SLAM'),
    )
  ) {
    return null;
  }
  const pigLighter =
    context.revealedLights?.find((light) => light.card === PIG)?.seat ?? null;
  const enemyLitPigLive =
    context.litCards.includes(PIG) &&
    !knownPlayed.has(PIG) &&
    (pigLighter === null || !isTeammate(context.seat, pigLighter));
  if (enemyLitPigLive) return null;
  const winner = knownTrickWinner(context.currentTrick);
  if (!isTeammate(context.seat, winner)) return null;
  if (context.currentTrick.some((play) => isScoringCard(play.card))) return null;
  const winningSpadeRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♠')
      .map((play) => cardRank(play.card)),
  );
  const ownSpades = context.hand
    .filter((held) => cardSuit(held) === '♠')
    .sort((left, right) => cardRank(right) - cardRank(left));
  if (ownSpades.length < 2) return null;
  const boss = ownSpades.find(
    (held) =>
      cardRank(held) >= 13 &&
      cardRank(held) > winningSpadeRank &&
      context.legalCards.includes(held) &&
      isPubliclyHighestRemaining(held, knownPlayed),
  );
  if (boss === undefined) return null;
  return {
    card: boss,
    reason:
      `P-70 顶张早卸：己方无收红/满贯希望，${cardLabel(boss)}是公开最大黑桃且本门另留小牌；本墩无计分牌，` +
      `趁同伴已赢直接卸掉顶张，避免后续被迫用${cardLabel(boss)}超车收进负分`,
  };
}


/**
 * P-74 同伴满贯让路：同伴本墩即将收齐红桃（或已完成全红转满贯）且已必胜
 * 本墩时，自己缺门垫牌要先卸掉同花里会压过同伴关键满贯张（猪♠Q/羊♦J/变
 * ♣10）的大牌，避免下一墩同伴领出关键张时被自己的大牌反超、既抢走关键牌
 * 又断掉满贯。只读自己手牌、当前墩、公开捕获/出牌与分数。
 *
 * 例外（分数冲线）：若保留该阻挡张、破坏未全亮满贯后走普通计分反而能让己方
 * 冲过 +1000，使对手画 2 头（非全亮满贯只让对手画 1 头），则保留阻挡张并
 * 先垫非阻挡牌。普通计分投影按“本墩归当前赢家同伴，未落关键张由我方收下”
 * 保守估算；只有结算画头严格优于满贯时才保留。
 */
function partnerSlamUnblockCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length === 0) return null;
  const partner = taskPlan.partner;
  const partnerCollecting = taskPlan.tasks.some(
    (task) =>
      task.status === 'ACTIVE' &&
      (task.kind === 'HELP_PARTNER_FULL_RED' || task.kind === 'HELP_PARTNER_SLAM'),
  );
  if (!partnerCollecting) return null;

  const leadSuit = cardSuit(context.currentTrick[0]!.card);
  if (context.hand.some((card) => cardSuit(card) === leadSuit)) return null;
  if (context.legalCards.some((card) => cardSuit(card) === leadSuit)) return null;

  const currentWinner = knownTrickWinner(context.currentTrick);
  if (currentWinner !== partner) return null;
  const winningRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === leadSuit)
      .map((play) => cardRank(play.card)),
  );
  const seen = new Set<CardCode>(knownPlayed);
  for (const play of context.currentTrick) seen.add(play.card);
  for (const card of context.hand) seen.add(card);
  if (
    unseenSuitCards(leadSuit, context.hand, seen).some(
      (card) => cardRank(card) > winningRank,
    )
  ) {
    return null;
  }

  const heartsInTrick = context.currentTrick.filter(
    (play) => cardSuit(play.card) === '♥',
  ).length;
  const partnerHearts = taskPlan.heartsBySeat[partner].length;
  const partnerCompletesFullRed =
    partnerHearts === 13 ||
    (heartsInTrick > 0 && partnerHearts + heartsInTrick === 13);
  if (!partnerCompletesFullRed) return null;

  const keyCards: readonly CardCode[] = [PIG, SHEEP, TRANSFORMER];
  const blockerEntries: {
    readonly keyCard: CardCode;
    readonly blockers: readonly CardCode[];
  }[] = [];
  for (const keyCard of keyCards) {
    if (taskPlan.capturedBySeat[partner].includes(keyCard)) continue;
    if (context.currentTrick.some((play) => play.card === keyCard)) continue;
    if (
      SEATS.some(
        (seat) =>
          seat !== partner && taskPlan.capturedBySeat[seat].includes(keyCard),
      )
    ) {
      return null;
    }
    if (context.hand.includes(keyCard)) return null;
    const blockers = context.legalCards
      .filter(
        (card) =>
          cardSuit(card) === cardSuit(keyCard) &&
          cardRank(card) > cardRank(keyCard),
      )
      .sort(
        (left, right) =>
          cardRank(right) - cardRank(left) || left - right,
      );
    if (blockers.length > 0) {
      blockerEntries.push({ keyCard, blockers });
    }
  }
  const allBlockers = blockerEntries.flatMap((entry) => entry.blockers);
  if (allBlockers.length === 0) return null;
  const blockerSet = new Set<CardCode>(allBlockers);

  /*
   * Compare the round pig-head outcome if we keep the blocker and break the
   * non-all-lit slam through ordinary scoring against letting partner take the
   * slam.
   */
  const ordinaryCaptures = Object.fromEntries(
    SEATS.map((seat) => [seat, [...context.capturedCards[seat]]]),
  ) as Record<Seat, CardCode[]>;
  for (const play of context.currentTrick) {
    if (!ordinaryCaptures[partner].includes(play.card)) {
      ordinaryCaptures[partner].push(play.card);
    }
  }
  for (const keyCard of keyCards) {
    const alreadyCaptured = SEATS.some((seat) =>
      ordinaryCaptures[seat].includes(keyCard),
    );
    if (!alreadyCaptured) ordinaryCaptures[context.seat].push(keyCard);
  }
  const dealNumber = context.dealNumber ?? context.roundNumber ?? 1;
  const dealLimit = 20;
  const slamAllLit = [PIG, SHEEP, TRANSFORMER, HEART_A].every((card) =>
    context.litCards.includes(card),
  );
  const slamSettlement = settleRoundAfterDeal(
    slamRoundScores(partner, slamAllLit),
    partner,
    slamAllLit,
    dealNumber,
    dealLimit,
  );
  const ordinaryOutlook = projectScoreOutlook(context, ordinaryCaptures, {
    dealNumber,
    dealLimit,
  });
  const ownTeam = teamForSeat(context.seat);
  const opponentTeam = ownTeam === 'A' ? 'B' : 'A';
  const slamHeads = slamSettlement?.pigHeads ?? { A: 0, B: 0 };
  const ordinaryHeads = ordinaryOutlook.settlement?.pigHeads ?? { A: 0, B: 0 };
  const slamMargin = slamHeads[opponentTeam] - slamHeads[ownTeam];
  const ordinaryMargin = ordinaryHeads[opponentTeam] - ordinaryHeads[ownTeam];
  const keepBlockerForThreshold = ordinaryMargin > slamMargin;

  if (keepBlockerForThreshold) {
    const nonBlockers = context.legalCards
      .filter((card) => !blockerSet.has(card))
      .sort(
        (left, right) =>
          Number(isScoringCard(left)) - Number(isScoringCard(right)) ||
          cardRank(left) - cardRank(right) ||
          left - right,
      );
    const discard = nonBlockers[0];
    if (discard === undefined) return null;
    const kept = allBlockers
      .slice()
      .sort((left, right) => cardRank(right) - cardRank(left) || left - right)
      .map(cardLabel)
      .join('/');
    return {
      card: discard,
      reason:
        `P-74 例外：保留${kept}可在普通计分中冲过+1000使对手画2头` +
        `（未全亮满贯仅让对手画1头），先垫${cardLabel(discard)}，保留关键牌阻挡张破满贯`,
    };
  }

  const discard = allBlockers
    .slice()
    .sort((left, right) => cardRank(right) - cardRank(left) || left - right)[0]!;
  const blockedKeys = blockerEntries
    .filter((entry) => entry.blockers.includes(discard))
    .map((entry) => cardLabel(entry.keyCard))
    .join('/');
  return {
    card: discard,
    reason:
      `P-74 同伴满贯让路：同伴即将完成收全红/满贯且已必胜本墩，` +
      `缺门先卸会压过关键张${blockedKeys}的${cardLabel(discard)}，避免下一墩反超同伴抢走关键牌`,
  };
}

/**
 * P-68: with the pig in hand, a live ♠2 is the most dangerous throw-in card.
 * If an opponent leads it, our lowest spade wins and we must lead again; the
 * safe moment to clear it is while we still hold the lead and a publicly boss
 * spade (e.g. ♠K). Returning that card lets the caller skip the two-trick
 * lookahead, which only sees the immediate hearts dumped onto the boss spade
 * and not the later pig self-capture the throw-in causes.
 */
function pigSpadeThrowInClearCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length > 0) return null;
  if (!context.hand.includes(PIG)) return null;
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'HELP_PARTNER_SLAM'
    )
  ) {
    return null;
  }
  /* Do not steal the lead from an unclaimed partner lit-sheep route. */
  if (context.litCards.includes(SHEEP) && taskPlan.sheepOwner === null) return null;
  const ownSpades = context.hand.filter((card) => cardSuit(card) === '♠');
  if (ownSpades.length === 0) return null;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const unseenSpades = unseenSuitCards('♠', context.hand, knownPlayed);
  if (unseenSpades.length !== 1) return null;
  /* Only the true last-spade throw-in, not an early ♠2 with many spades out. */
  if (cardRank(unseenSpades[0]) !== 2) return null;
  return ownSpades.find((card) => isPubliclyHighestRemaining(card, knownPlayed)) ?? null;
}

function hasUnresolvedSheep(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  return !knownPlayed.has(SHEEP) &&
    !context.currentTrick.some((play) => play.card === SHEEP) &&
    !Object.values(context.capturedCards).some((cards) => cards.includes(SHEEP));
}

function firstDiamondPlayedBySeat(
  context: PlayDecisionContext,
  seat: Seat,
): CardCode | null {
  const plays = [...(context.playedCards ?? []), ...context.currentTrick];
  const seen = new Set<CardCode>();
  for (const play of plays) {
    if (play.seat !== seat || seen.has(play.card)) continue;
    seen.add(play.card);
    if (cardSuit(play.card) === '♦') return play.card;
  }
  return null;
}

function ownLeadCards(context: PlayDecisionContext): readonly CardCode[] {
  return completedTrickPlays(context)
    .filter((trick) => trick[0]?.seat === context.seat)
    .map((trick) => trick[0]!.card);
}

/**
 * 开局 ♦AK 示控后，领♦A 拿到羊应立即换门：
 * 1) 先拔旁门 ♣A 表示没有困难（本副 1_1_6(1) 北家持♣A）；
 * 2) 拔完♣A后若无猪且无短猪圈，回归基本原则领♠示无困难并保留脱手张；
 * 3) 不续领第二轮♦——六张方片第二轮很可能有人缺门，把负货/变压器垫进来。
 * 仅在没有全红/满贯、卖货、强接猪等其它主线时生效。
 */
function forcedPostSheepSwitchCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length > 0) return null;
  if (taskPlan.firstLead) return null;
  if (!context.capturedCards[context.seat]?.includes(SHEEP)) return null;
  const ownLeads = ownLeadCards(context);
  if (ownLeads.length === 0 || ownLeads[0] !== DIAMOND_A) return null;
  if (
    taskPlan.tasks.some((task) =>
      task.kind !== 'AVOID_PIG' &&
      task.kind !== 'AVOID_HEARTS' &&
      task.kind !== 'DUMP_NEGATIVE',
    )
  ) {
    return null;
  }
  if (context.hand.includes(PIG)) return null;
  const spadeCount = suitLength(context.hand, '♠');
  const spadePenCount = context.hand.filter(
    (card) => cardSuit(card) === '♠' && cardRank(card) >= 13,
  ).length;
  const spadeLeadShowsNoDifficulty =
    spadePenCount === 0 || (spadePenCount === 1 && spadeCount >= 4);
  if (!spadeLeadShowsNoDifficulty) return null;
  const spades = context.legalCards
    .filter((card) => cardSuit(card) === '♠')
    .sort((left, right) => cardRank(right) - cardRank(left) || left - right);
  const lastOwnLead = ownLeads[ownLeads.length - 1];
  if (
    lastOwnLead === DIAMOND_A &&
    context.legalCards.some((card) => cardSuit(card) === '♦')
  ) {
    if (context.legalCards.includes(CLUB_A)) {
      return {
        card: CLUB_A,
        reason:
          '开局：♦A示控得羊后换门，先拔♣A示无困难，不续领第二轮♦（长套第二轮易被缺门垫货）',
      };
    }
    if (spades[0] !== undefined) {
      return {
        card: spades[0],
        reason: `开局：♦A示控得羊后换门，无猪/无猪圈先领${cardLabel(spades[0])}示无困难，不续领第二轮♦`,
      };
    }
    return null;
  }
  if (lastOwnLead === CLUB_A && spades[0] !== undefined) {
    return {
      card: spades[0],
      reason:
        `开局：得羊并拔♣A后回归基本原则，无猪/无猪圈领${cardLabel(spades[0])}示无困难，保留控制张与脱手张`,
    };
  }
  return null;
}

/**
 * 敌方已亮羊且羊仍未落，我方持有擒羊控制张（如♦A）时，跟/垫同伴已经赢着
 * 的旁门墩不能把控制张或高顶张随手垫掉。保留顶张/守羊控制，先垫小牌
 * （无分小牌优先于小红桃），避免后续羊被敌方收走或失去上手控制。
 */
function forcedKeepSheepControlDiscardCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length === 0) return null;
  if (!context.litCards.includes(SHEEP)) return null;
  if (knownPlayed.has(SHEEP)) return null;
  if (context.hand.includes(SHEEP)) return null;
  if (context.currentTrick.some((play) => play.card === SHEEP)) return null;
  if (
    !taskPlan.tasks.some(
      (task) => task.kind === 'CAPTURE_OPP_SHEEP' && task.status === 'ACTIVE',
    )
  ) {
    return null;
  }
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM',
    )
  ) {
    return null;
  }
  const leadSuit = cardSuit(context.currentTrick[0].card);
  /* Only off-suit discards: when holding the led suit we must follow it. */
  if (context.legalCards.some((card) => cardSuit(card) === leadSuit)) return null;
  const winner = knownTrickWinner(context.currentTrick);
  if (winner === context.seat || !isTeammate(context.seat, winner)) return null;
  const hasCaptureControl = context.hand.some(
    (held) =>
      held !== SHEEP &&
      context.legalCards.includes(held) &&
      isSheepCaptureControl(held, context, knownPlayed),
  );
  if (!hasCaptureControl) return null;
  const keep = (card: CardCode): boolean =>
    isSheepCaptureControl(card, context, knownPlayed) ||
    (!isScoringCard(card) && cardRank(card) >= 13);
  const candidates = context.legalCards.filter((card) => !keep(card));
  if (candidates.length === 0) return null;
  const nonScoring = candidates
    .filter((card) => !isScoringCard(card))
    .sort((left, right) => cardRank(left) - cardRank(right) || left - right);
  const hearts = candidates
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(left) - cardRank(right) || left - right);
  const pick = nonScoring[0] ?? hearts[0];
  if (pick === undefined) return null;
  return {
    card: pick,
    reason: `任务：擒获敌方亮羊，保留守羊控制张与高顶张，先垫小牌${cardLabel(pick)}，不把控制张垫进同伴赢墩`,
  };
}

/**
 * P-27 / 原则 9.3：羊未亮时，同伴不得已领出羊牌（方片），自己是第三家且持有
 * 羊圈（♦A/♦K/♦Q）时，必须下最小能压过当前最大方片的羊圈，负起守羊责任，
 * 不让第四家用♦J 落羊。
 *
 * 只使用自己的合法牌与公开牌局：仅当羊仍未落、领出方为同伴、当前最大♦低于
 * ♦J（否则第四家已不可能用羊赢墩）、且自己不是持羊者时触发；全红/满贯路线
 * 保留既有控牌口径不强行覆盖。
 */
function forcedSheepPenThirdHandCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length !== 2) return null;
  const [leaderPlay] = context.currentTrick;
  if (leaderPlay === undefined || cardSuit(leaderPlay.card) !== '♦') return null;
  if (!isTeammate(context.seat, leaderPlay.seat)) return null;
  /* 该原则属于“没有亮羊时”；已亮羊沿用亮羊路线的既有约定。 */
  if (context.litCards.includes(SHEEP)) return null;
  if (!hasUnresolvedSheep(context, knownPlayed)) return null;
  if (context.hand.includes(SHEEP)) return null;
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM',
    )
  ) {
    return null;
  }
  const bestDiamondRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♦')
      .map((play) => cardRank(play.card)),
  );
  /* 当前最大♦已不低于♦J 时，第四家的羊不可能赢墩，不必浪费羊圈。 */
  if (bestDiamondRank >= cardRank(SHEEP)) return null;
  const pen = context.legalCards
    .filter(
      (card) =>
        cardSuit(card) === '♦' &&
        cardRank(card) > cardRank(SHEEP) &&
        cardRank(card) > bestDiamondRank,
    )
    .sort((left, right) => cardRank(left) - cardRank(right))[0];
  if (pen === undefined) return null;
  return {
    card: pen,
    reason:
      `9.3/P-27 同伴领♦、自己第三家有羊圈：下最小羊圈${cardLabel(pen)}守住羊，` +
      `不让第四家用♦J 落羊`,
  };
}

/**
 * 同伴亮羊且首张方片为♦A：自己持♦KQ+小方片时跟♦K。跟K是否认♦A、保留♦Q，
 * 并不否认Q（也可能是单张K）。自己走满贯/收满贯或全红路线时改垫小方片，
 * 保留♦KQ 控盘。
 */
function forcedDiamondKFollowConventionCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♦') return null;
  if (!taskPlan.lightsBySeat[taskPlan.partner].includes(SHEEP)) return null;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  if (!hasUnresolvedSheep(context, knownPlayed)) return null;
  if (firstDiamondPlayedBySeat(context, taskPlan.partner) !== DIAMOND_A) return null;
  const ownDiamonds = context.hand.filter((card) => cardSuit(card) === '♦');
  const smallDiamonds = ownDiamonds
    .filter((card) => cardRank(card) <= 10)
    .sort((left, right) => cardRank(left) - cardRank(right));
  if (!ownDiamonds.includes(DIAMOND_K) || !ownDiamonds.includes(DIAMOND_Q) || smallDiamonds.length === 0) {
    return null;
  }
  const positiveRoute = taskPlan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM',
  );
  if (positiveRoute) {
    const small = smallDiamonds.find((card) => context.legalCards.includes(card));
    if (small === undefined) return null;
    return {
      card: small,
      reason: `同伴亮羊且首张方片为♦A：自己走满贯/收全红路线，垫小方片${cardLabel(small)}并保留♦KQ控盘`,
    };
  }
  if (!context.legalCards.includes(DIAMOND_K)) return null;
  return {
    card: DIAMOND_K,
    reason: '同伴亮羊且首张方片为♦A：跟♦K否认♦A、保留♦Q（不否认Q，K也可能是单张）',
  };
}

/**
 * 同伴亮羊且首张方片小牌示♦A（呆傻牵羊）后，自己上手领出亮羊♦J，让同伴用
 * ♦A 收羊。旧评分已给该路线加分，但两墩推演会把“立即送羊”看成送分而改领
 * 旁门；这里直接锁住领羊。
 */
function forcedOwnLitSheepLeadCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length > 0) return null;
  if (!taskPlan.lightsBySeat[context.seat].includes(SHEEP)) return null;
  if (!context.hand.includes(SHEEP)) return null;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  if (!hasUnresolvedSheep(context, knownPlayed)) return null;
  if (!partnerShowedDiamondAce(context, taskPlan)) return null;
  if (!context.legalCards.includes(SHEEP)) return null;
  return SHEEP;
}

/**
 * 自己亮猪且方片短门（1–2 张）：首次主动领出短方片，制造缺门伺机从羊门卖猪。
 * 无论羊是否已亮，这手首引都优先于其他旁门/脱手评分。
 */
function forcedOpeningPigShortDiamondLeadCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length > 0 || !taskPlan.firstLead) return null;
  /* 仅开局早段的短方片卖猪；残局保留既有的清张/舍羊硬规则。 */
  if (context.hand.length < 9 || (context.trickNumber ?? 1) > 2) return null;
  if (!taskPlan.lightsBySeat[context.seat].includes(PIG)) return null;
  if (!context.hand.includes(PIG)) return null;
  const diamondCount = suitLength(context.hand, '♦');
  if (diamondCount < 1 || diamondCount > 2) return null;
  const legalDiamonds = context.legalCards
    .filter((card) => cardSuit(card) === '♦')
    .sort((left, right) => cardRank(right) - cardRank(left));
  return legalDiamonds[0] ?? null;
}

/**
 * 敌方亮羊未落、自己持♦A 跟方片：不要用♦A 盖掉当前墩去消耗唯一的守羊/
 * 擒羊控制张；优先跟非 A 的合法方片，保留 A 等羊落或同伴送羊。
 */
function forcedKeepDiamondAceForEnemyLitSheepCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♦') return null;
  if (!context.hand.includes(DIAMOND_A)) return null;
  const sheepLighter =
    context.revealedLights?.find((light) => light.card === SHEEP)?.seat ?? null;
  if (sheepLighter === null || isTeammate(context.seat, sheepLighter)) return null;
  if (!context.litCards.includes(SHEEP)) return null;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  if (!hasUnresolvedSheep(context, knownPlayed)) return null;
  if (!context.legalCards.includes(DIAMOND_A)) return null;
  const alternatives = context.legalCards
    .filter((card) => cardSuit(card) === '♦' && card !== DIAMOND_A)
    .sort((left, right) => cardRank(right) - cardRank(left));
  return alternatives[0] ?? null;
}

/**
 * 同伴已收多张红桃并在收红路线中：自己跟敌方赢着的梅花墩且同时持♣A/小梅花
 * 时，先把♣A 卸掉，别把 A 留到后面被迫吃进♣10 变压器负分翻倍。
 */
function forcedPartnerFullRedClubAceCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♣') return null;
  const partnerCollecting = taskPlan.tasks.some(
    (task) => task.kind === 'HELP_PARTNER_FULL_RED' || task.kind === 'HELP_PARTNER_SLAM',
  );
  if (!partnerCollecting) return null;
  if (!context.hand.includes(CLUB_A) || !context.legalCards.includes(CLUB_A)) return null;
  const hasOtherClub = context.legalCards.some(
    (card) => cardSuit(card) === '♣' && card !== CLUB_A,
  );
  if (!hasOtherClub) return null;
  const winner = knownTrickWinner(context.currentTrick);
  if (winner === context.seat || isTeammate(context.seat, winner)) return null;
  return CLUB_A;
}

/**
 * 破坏敌方全红：当"避免敌方收全红"是活跃任务且我方没有自己的全红/满贯
 * 路线时，领出红桃或缺门垫红桃应直接打手上最大的红桃，逼出/破坏敌方的
 * 全红控制张（也避免用小红桃示意还有更大牌）。
 */
function forcedBreakFullRedHeartCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  const breaking = taskPlan.tasks.some(
    (task) => task.kind === 'BREAK_OPP_FULL_RED' && task.status === 'ACTIVE',
  );
  if (!breaking) return null;
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM'
    )
  ) {
    return null;
  }
  const leading = context.currentTrick.length === 0;
  if (leading) {
    if (taskPlan.firstLead) return null;
    /*
     * 主动领红破全红只在敌方已亮红桃控制张时硬锁，避免把普通弱手
     * 首引也一律改成领红桃。
     */
    const enemyLitHeart = context.revealedLights?.some(
      (light) =>
        cardSuit(light.card) === '♥' &&
        !isTeammate(context.seat, light.seat),
    ) ?? false;
    if (!enemyLitHeart) return null;
  } else {
    const leadSuit = cardSuit(context.currentTrick[0].card);
    const stillHasLeadSuit = context.legalCards.some(
      (card) => cardSuit(card) === leadSuit,
    );
    if (stillHasLeadSuit) return null;
    /*
     * 缺门垫红破全红要等本墩归属确定后再做；否则后手敌方仍可能压过
     * 当前赢牌，提前送红既暴露牌型又可能把红桃送给敌方全红路线。
     */
    const pending = pendingSeatsAfterActingSeat(context);
    const winnerCard = context.currentTrick.find(
      (play) => play.seat === knownTrickWinner(context.currentTrick),
    )?.card;
    const decided =
      pending.length === 0 ||
      (winnerCard !== undefined &&
        isHighestRemaining(
          winnerCard,
          context.hand,
          knownPlayedSet(context.playedCards ?? [], context.capturedCards),
        ));
    if (!decided) return null;
    /*
     * When we are last and an opponent is already winning this trick, discarding
     * a heart simply hands it to that opponent and feeds their full-red / pig
     * pile (1_1_2 T3: West ♠A wins, South must discard ♦10 instead of ♥9).
     * Keep the break-full-red discard for a partner-winning trick or while a
     * later seat can still change the winner.
     */
    if (
      pending.length === 0 &&
      !isTeammate(context.seat, knownTrickWinner(context.currentTrick))
    ) {
      return null;
    }
  }
  const hearts = context.legalCards
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(right) - cardRank(left));
  return hearts[0] ?? null;
}

/**
 * 自己亮猪且正在跟黑桃时，如果外面比 ♠Q 更大的黑桃只剩 ♠A，并且后面还有
 * 未缺门的对手能拿到/打出这张 ♠A，就坚决打 ♠Q：对手的 ♠A 收墩就把亮猪
 * 接走（−200），比一直用小黑桃躲、最后把 ♠Q 留成负担要好。只使用公开
 * 信息：自己的手牌、已打出的牌、亮牌归属、handCounts 与对手是否缺门。
 */
function forcedOwnLitPigSpadeCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♠') return null;
  if (!context.hand.includes(PIG) || !context.legalCards.includes(PIG)) return null;
  if (!taskPlan.lightsBySeat[context.seat].includes(PIG)) return null;
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM'
    )
  ) {
    return null;
  }
  const winner = knownTrickWinner(context.currentTrick);
  if (isTeammate(context.seat, winner)) return null;
  const bestSpadeRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♠')
      .map((play) => cardRank(play.card)),
  );
  if (bestSpadeRank >= cardRank(PIG)) return null;
  const seen = new Set<CardCode>(knownPlayed);
  for (const play of context.currentTrick) seen.add(play.card);
  const unseenSpades = unseenSuitCards('♠', context.hand, seen);
  const higherUnseen = unseenSpades.filter(
    (card) => cardRank(card) > cardRank(PIG),
  );
  if (higherUnseen.length !== 1 || higherUnseen[0] !== SPADE_A) return null;
  const pending = pendingSeatsAfterActingSeat(context);
  const canPendingOpponentWin = pending.some((seat) => {
    if (isTeammate(context.seat, seat)) return false;
    if (shownVoidIn(context, seat, '♠')) return false;
    const count = context.handCounts?.[seat];
    if (count !== undefined) return count > 0;
    const played = (context.playedCards ?? []).filter(
      (play) => play.seat === seat,
    ).length;
    return 13 - played > 0;
  });
  if (!canPendingOpponentWin) return null;
  return {
    card: PIG,
    reason:
      '任务：自己亮猪且外面只有♠A能压过♠Q，后面仍有未缺门对手可拿♠A收墩；坚决打♠Q把亮猪送给对手，避免留大牌躲到最后自收',
  };
}

/**
 * P-59 本副首次红桃领出墩、末家盖红。
 *
 * 敌方以红桃首引且当前赢墩时，末家若能用红桃盖过，必须立刻盖住，避免放跑
 * 首圈红桃让对手/后续分布失控。盖牌取“能盖过当前最大红桃的最小一张”：
 * 例如持 ♥A/K/3 面对 ♥8 时打 ♥K，不打 ♥A，也不垫 ♥3 放跑。只读自己的
 * 合法牌、当前墩与公开的首引状态。
 */
function forcedFirstHeartCoverCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length !== 3) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♥') return null;
  if (context.firstLedSuitStatus?.['♥'] !== 'NOT_LED') return null;
  /*
   * Own lit-pig exit route: when following our own short side suit (♥J/♥10),
   * shed the higher card first instead of the P-59 "smallest cover" rule.
   */
  if (ownLitPigExitRoute(context, taskPlan)) return null;
  const winner = knownTrickWinner(context.currentTrick);
  if (isTeammate(context.seat, winner)) return null;
  const bestHeartRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♥')
      .map((play) => cardRank(play.card)),
  );
  const beating = context.legalCards
    .filter((card) => cardSuit(card) === '♥' && cardRank(card) > bestHeartRank)
    .sort((left, right) => cardRank(left) - cardRank(right));
  const cover = beating[0];
  if (cover === undefined) return null;
  return {
    card: cover,
    reason: `P-59 本副首次红桃领出墩，末家盖红：用最小的能盖过${cardLabel(cover)}盖住敌方红桃，既不放过首圈，也不先浪费更大的红桃控制张`,
  };
}

/**
 * 跟红桃纪律（仅同伴赢墩让墩）：
 * 同伴已用大牌赢着红桃且我方没有自己的全红/满贯时，跟能跟的最大牌但不盖
 * 同伴（把红桃喂给同伴，不破坏其收红/收全红）。
 *
 * 对手已赢着红桃时不设“自动不盖对手”的强制规则：是否用更大的红桃反超必须
 * 由公开牌型与价值判断决定（对手仍有收红危险且自己没有长红+副牌控制时，
 * 放过对手往往就是把整门红桃送出去）。此前那条未经验证的“敌方无全红可能
 * 就不反超”规则已删除。
 */
function forcedHeartFollowDisciplineCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♥') return null;
  if (
    taskPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' || task.kind === 'OWN_SLAM',
    )
  ) {
    return null;
  }
  const legalHearts = context.legalCards
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(right) - cardRank(left));
  if (legalHearts.length === 0) return null;
  const winner = knownTrickWinner(context.currentTrick);
  if (!isTeammate(context.seat, winner)) return null;
  const bestHeartRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♥')
      .map((play) => cardRank(play.card)),
  );
  const partnerCollecting = taskPlan.tasks.some(
    (task) => task.kind === 'HELP_PARTNER_FULL_RED' || task.kind === 'HELP_PARTNER_SLAM',
  );
  /*
   * Endplay exception: partner lit the pig and we are last on a heart trick
   * holding a top heart (♥K/♥A). Cash the top heart now; keeping it lets a
   * later trick force it to win exactly when partner sheds the lit pig.
   */
  if (
    taskPlan.lightsBySeat[taskPlan.partner].includes(PIG) &&
    !context.hand.includes(PIG) &&
    pendingSeatsAfterActingSeat(context).length === 0 &&
    legalHearts.some((card) => cardRank(card) >= 13)
  ) {
    return null;
  }
  if (bestHeartRank < 10 && !partnerCollecting) return null;
  const under = legalHearts.find((card) => cardRank(card) <= bestHeartRank);
  if (under === undefined) return null;
  return {
    card: under,
    reason: `P-20 同伴已用${cardLabel(context.currentTrick.find((play) => cardSuit(play.card) === '♥' && cardRank(play.card) === bestHeartRank)?.card ?? legalHearts[0])}赢红桃：跟能跟的最大牌/最高红桃${cardLabel(under)}但不盖同伴`,
  };
}

/** Public unseen hearts for the acting seat, including the current trick. */
function publicUnseenHeartRanks(
  context: PlayDecisionContext,
  knownPlayed: ReadonlySet<CardCode>,
): number[] {
  const seen = new Set<CardCode>(knownPlayed);
  for (const card of context.hand) seen.add(card);
  for (const play of context.currentTrick) seen.add(play.card);
  const ranks: number[] = [];
  for (let rank = 2; rank <= 14; rank += 1) {
    if (!seen.has(encodeCard('♥', rank))) ranks.push(rank);
  }
  return ranks;
}

/**
 * P-73 danger exception: retaining our last heart stopper can force us to win
 * a later trick and swallow the still-loose transformer, doubling or
 * quadrupling our negative pile. Approximate that catastrophe only from public
 * captured cards, our own remaining hand, the lit set and teamScores.
 */
function preservingHeartStopperRisksOwnDanger(
  context: PlayDecisionContext,
  remainingHand: readonly CardCode[],
): boolean {
  const team = teamForSeat(context.seat);
  const partner = SEATS.find(
    (seat) => seat !== context.seat && isTeammate(context.seat, seat),
  );
  if (partner === undefined) return false;
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const transformerLoose =
    !known.has(TRANSFORMER) &&
    !context.currentTrick.some((play) => play.card === TRANSFORMER);
  const teamHasTransformer =
    context.capturedCards[context.seat].includes(TRANSFORMER) ||
    context.capturedCards[partner].includes(TRANSFORMER) ||
    remainingHand.includes(TRANSFORMER);
  if (!transformerLoose && !teamHasTransformer) return false;
  const lit = new Set(context.litCards);
  const ownRiskPile = [
    ...context.capturedCards[context.seat],
    ...remainingHand.filter(
      (card) =>
        card === PIG ||
        card === TRANSFORMER ||
        cardSuit(card) === '♥',
    ),
    ...(transformerLoose ? [TRANSFORMER] : []),
  ];
  const projected =
    (context.teamScores?.[team] ?? 0) +
    projectedSeatScore(ownRiskPile, lit, context.redDoubled) +
    projectedSeatScore(context.capturedCards[partner], lit, context.redDoubled);
  return projected <= STRATEGY_DANGER_THRESHOLD;
}

/**
 * P-73 保留敌方全红的最后保证阻挡张。
 *
 * 典型复盘 1_1_1 第4墩：南家亮♥A 且已收4张红桃（T3 用♥Q盖过北家♥J），
 * T4 兑现♥A。西家持♥K/♥4/♥3，若把♥K垫给♥A，南家就把最后一张能挡住
 * 全红的大红桃收走，后续红桃全归南；必须保留♥K，改跟最低红桃。
 *
 * 只读公开信息与自己的手牌：用 `guaranteedHeartStopper` 检查“打掉这张
 * 后手里是否还剩保证阻挡张”。若仍有其他保证阻挡张（例如四张红桃含
 * ♥10，先给♥K 仍留♥10 阻挡）则放行；若保留阻挡张会令己方被迫收下
 * 未落变压器并把队伍分跌到濒危/破产线，也放行（得变濒危例外）。
 */
function forcedPreserveHeartStopperCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (context.currentTrick.length === 0) return null;
  if (pendingSeatsAfterActingSeat(context).length > 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♥') return null;
  const target = knownTrickWinner(context.currentTrick);
  if (target === context.seat || isTeammate(context.seat, target)) return null;
  if (!taskPlan.opponents.includes(target)) return null;
  const targetHearts = taskPlan.heartsBySeat[target];
  const onlyTargetCapturedHearts = SEATS.every(
    (seat) => seat === target || taskPlan.heartsBySeat[seat].length === 0,
  );
  if (!onlyTargetCapturedHearts) return null;
  const targetLitHeartA = taskPlan.lightsBySeat[target].includes(HEART_A);
  const targetPlayedHeart = context.currentTrick.some(
    (play) => play.seat === target && cardSuit(play.card) === '♥',
  );
  if (!targetPlayedHeart) return null;
  const targetCollectingHearts =
    targetHearts.length >= 4 ||
    (targetLitHeartA && targetHearts.length > 0) ||
    targetLitHeartA;
  if (!targetCollectingHearts) return null;
  const ownHearts = context.hand.filter((card) => cardSuit(card) === '♥');
  if (ownHearts.length < 2) return null;
  const legalHearts = context.legalCards
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(left) - cardRank(right));
  if (legalHearts.length < 2) return null;
  const unseenRanks = publicUnseenHeartRanks(context, knownPlayed);
  if (guaranteedHeartStopper(ownHearts, unseenRanks) === null) return null;
  const stopperAfter = (card: CardCode): CardCode | null =>
    guaranteedHeartStopper(
      ownHearts.filter((held) => held !== card),
      unseenRanks,
    );
  const preserving = legalHearts.filter((card) => stopperAfter(card) !== null);
  const exhausting = legalHearts.filter((card) => stopperAfter(card) === null);
  if (preserving.length === 0 || exhausting.length === 0) return null;
  const play = preserving[0]!;
  const preservedStopper = stopperAfter(play);
  if (preservedStopper === null) return null;
  if (
    preservingHeartStopperRisksOwnDanger(
      context,
      context.hand.filter((card) => card !== play),
    )
  ) {
    return null;
  }
  return {
    card: play,
    reason: `P-73 敌方亮♥A收全红：保留最后保证阻挡张${cardLabel(preservedStopper)}，跟最低红桃${cardLabel(play)}，不把阻挡张送给对手凑齐全红`,
  };
}

/**
 * 敌方亮猪未落、我们手里还有♠K/♠A：这是一个“主动挑谁收猪”的宣示时刻。
 *
 * 两墩推演（LOOKAHEAD）只会看到“我这墩把 −200 接进自己堆”，看不到“不接的话，两墩
 * 之后这头猪会漂到带亮变（×4）的同伴堆上变成 −800”。这种跨墩、依赖倍率的取舍必须
 * 交给 P-04/P-57 的显式评分，否则推演一定会把接猪的那一刻否决掉。
 *
 * 这里返回**具体要出的猪圈牌**而不是布尔值：P-04/P-57 是用户要求的硬规则
 * （“敌方亮猪、己方有猪圈，第一张黑桃机会必定用猪圈拱猪，除非要收满贯”），
 * 不能只靠加分让别的启发式（如 ♦AK 示控、长套建立）偶尔压过去。调用方在
 * 该函数返回非空时直接锁死这张牌。
 *
 * 返回 null 的情形：
 * - 猪已落（已出/已收），不再需要接；
 * - 亮猪者是同伴或未知（信息不足，不冒险）；
 * - 自己持猪/亮变，或已有满贯任务（留大牌）；
 * - 当前不是黑桃墩，或跟牌时猪圈牌压不过当前最大黑桃。
 */
function forcedPigPenCaptureCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  knownPlayed: ReadonlySet<CardCode>,
): CardCode | null {
  if (context.hand.includes(PIG) || context.hand.includes(TRANSFORMER)) return null;
  if (!new Set(context.litCards).has(PIG) || knownPlayed.has(PIG)) return null;
  const lighter = context.revealedLights?.find((light) => light.card === PIG)?.seat ?? null;
  if (lighter === null || isTeammate(context.seat, lighter)) return null;
  if (taskPlan.tasks.some((task) => task.kind === 'OWN_SLAM' || task.kind === 'HELP_PARTNER_SLAM')) {
    return null;
  }
  const leading = context.currentTrick.length === 0;
  if (!leading && cardSuit(context.currentTrick[0].card) !== '♠') return null;
  /*
   * 同伴已经赢着这墩黑桃、且同伴没有亮变×4风险时，不要用猪圈反超同伴
   * 去接猪。让同伴拿走本墩，亮猪者仍持猪；等它只剩♠Q 时再用小♠逼其
   * 自收窝猪 −400，比现在自己接 −200 更划算。
   */
  if (!leading) {
    const currentWinner = knownTrickWinner(context.currentTrick);
    if (
      currentWinner !== context.seat &&
      isTeammate(context.seat, currentWinner) &&
      !partnerHasLitTransformer(context)
    ) {
      return null;
    }
  }
  /* 自己亮的♠K/♠A 在该门首次领出时不可用；只锁定规则引擎给出的合法牌。 */
  const penCards = context.hand
    .filter((held) =>
      cardSuit(held) === '♠' &&
      cardRank(held) >= 13 &&
      context.legalCards.includes(held),
    )
    .sort((left, right) => cardRank(left) - cardRank(right));
  if (penCards.length === 0) return null;
  if (leading) return penCards[0];
  /* 猪已经在墩上时，接猪变成“从别人手里抢回猪”，交给 AVOID/PUSH 任务判断。 */
  if (context.currentTrick.some((play) => play.card === PIG)) return null;
  const bestLeadRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♠')
      .map((play) => cardRank(play.card)),
  );
  return penCards.find((held) => cardRank(held) > bestLeadRank) ?? null;
}

/**
 * P-30 破敌全红的硬性拦截：敌方亮红（或已验证在收红）后用♥10/♥J/♥Q
 * “中间张探路”时，如果我们能盖过，必须立刻盖，不能因为“收红心要背负分”
 * 或“自己持变不能收负分墩”而放行。
 *
 * 典型场景：亮红者持♥A/♥K 和♥10，用♥10 探路。防守方若持♥Q/♥J，旧评分
 * 为了躲红心负分把♥4 让过去，亮红者赢下后连拔♥A/♥K 收全红（亮红加倍时
 * +400，还能转满贯）；正确下法是用能压过♥10 的最小♥J 盖过——吃掉一墩
 * 红心负分（×2）看似亏，但把 +400 的全红/满贯路线直接打断，净收益远高。
 *
 * 只在“当前赢家正是全红威胁者、且其赢牌是 10~Q 的中张探路”时触发；对方
 * 已经在兑现♥K/♥A，或当前赢家不是威胁者时不介入，避免普通护红桃被劫持。
 * 盖牌取能压过当前最大红桃的最小一张，尽量少背负分。
 */
function forcedBreakFullRedProbeCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): CardCode | null {
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♥') return null;
  const currentWinner = knownTrickWinner(context.currentTrick);
  if (currentWinner === null) return null;
  const threat = taskPlan.tasks.find(
    (task) =>
      task.kind === 'BREAK_OPP_FULL_RED' &&
      task.target === currentWinner &&
      task.status === 'ACTIVE',
  )?.target;
  if (threat === undefined) return null;
  const bestHeartRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♥')
      .map((play) => cardRank(play.card)),
  );
  /* ♥10/J/Q 才是“探路中张”；♥K/♥A 是对方在兑现控制张，不是探路。 */
  if (bestHeartRank < 10 || bestHeartRank > 12) return null;
  const beating = context.legalCards
    .filter((card) => cardSuit(card) === '♥' && cardRank(card) > bestHeartRank)
    .sort((left, right) => cardRank(left) - cardRank(right));
  return beating[0] ?? null;
}

/**
 * 全红长套的“过关—兑现”结构。
 *
 * 持 ♥A/K/J/x/x（或 ♥A/K/T/x/x）时，第三大的 ♥J/♥10 才是探路张：它若过关，
 * 就继续拔 ♥A/♥K 收齐；它若被 ♥Q/♥J 盖过，就放弃全红、后续跟小。
 * 这里只识别结构，不读暗牌。
 */
interface OwnFullRedProbeSetup {
  readonly hearts: readonly CardCode[];
  readonly probe: CardCode | null;
  readonly capturedHearts: number;
  /**
   * The first voluntary lead of an ♥A/K/xxx hand uses the third-highest heart
   * as a cheap probe. If it is covered, abandon the all-red and keep ♥A/K as
   * safe exits; if it passes, cash the top hearts. Cashing ♥A/♥K first lets
   * the opponents keep their middle hearts and beats the low cards later, so
   * the probe must happen before any top heart is cashed.
   */
  readonly firstLeadProbe: boolean;
}

function ownFullRedProbeSetup(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
): OwnFullRedProbeSetup | null {
  if (!taskPlan.tasks.some((task) => task.kind === 'OWN_FULL_RED')) return null;
  const hearts = context.hand
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(right) - cardRank(left));
  if (hearts.length === 0) return null;
  const capturedHearts = (context.capturedCards[context.seat] ?? [])
    .filter((card) => cardSuit(card) === '♥').length;
  const topTwoAreAk =
    hearts.length >= 3 &&
    cardRank(hearts[0]) === 14 &&
    cardRank(hearts[1]) === 13;
  /*
   * 第一手领出 ♥A/K + 三张以下小牌（如 ♥A/K/8/5/4）不能先拔顶张：对手会把
   * 中张留到后面，8/5/4 必然被 Q/J/T/9 抓走。先用第三大的 ♥8 过关，被盖就
   * 立即放弃全红、保留 ♥A/K 安全脱手。这个“第三大”可能低于 10，旧逻辑只找
   * 10–Q，漏掉了 ♥A/K/8/5/4 这类牌型。
   *
   * 兑现过一张顶张后仍按原来的探路张规则：♥A/K/J/x/x 取 ♥J，♥A/K/T/x/x 取
   * ♥10，以避免赢了探路又继续送中张。
   */
  const firstLeadProbe = capturedHearts === 0 && topTwoAreAk;
  const probeIndex = firstLeadProbe
    ? 2
    : hearts.findIndex(
      (card, index) =>
        index < hearts.length - 1 &&
        cardRank(card) >= 10 &&
        cardRank(card) <= 12,
    );
  return {
    hearts,
    probe: probeIndex >= 0 && probeIndex < hearts.length ? hearts[probeIndex] : null,
    capturedHearts,
    firstLeadProbe,
  };
}

/**
 * 探路已经被盖过时不再浪费中张。
 *
 * 例：持 ♥A/K/J/4/3，对手先开红桃后下家直接打出 ♥Q。此时 ♥J 已经不可能过关，
 * 再出 ♥J 只会把探路张一起送掉；正确是立即跟小，保留 ♥A/♥K 安全脱手，按
 * “第一张被破坏则后续都跟小”执行。
 */
function forcedOwnFullRedSmallFollowCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  leading: boolean,
): { readonly card: CardCode; readonly reason: string } | null {
  if (leading) return null;
  if (context.currentTrick.length === 0) return null;
  if (cardSuit(context.currentTrick[0].card) !== '♥') return null;
  const setup = ownFullRedProbeSetup(context, taskPlan);
  if (setup === null || setup.probe === null) return null;
  const bestHeartRank = Math.max(
    ...context.currentTrick
      .filter((play) => cardSuit(play.card) === '♥')
      .map((play) => cardRank(play.card)),
  );
  if (bestHeartRank <= cardRank(setup.probe)) return null;
  const smallHearts = context.legalCards
    .filter((card) => cardSuit(card) === '♥')
    .sort((left, right) => cardRank(left) - cardRank(right));
  const card = smallHearts[0];
  if (card === undefined) return null;
  return {
    card,
    reason: `任务：争取自己收全红，${cardLabel(setup.probe)}探路已被盖过：后续跟小，保留A/K安全脱手`,
  };
}

function forcedOwnFullRedProbeCard(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  leading: boolean,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly card: CardCode; readonly reason: string } | null {
  if (!leading) return null;
  const setup = ownFullRedProbeSetup(context, taskPlan);
  if (setup === null) return null;
  const { probe, capturedHearts, firstLeadProbe } = setup;
  if (firstLeadProbe && probe !== null) {
    return {
      card: probe,
      reason: `任务：争取自己收全红，先用第三大${cardLabel(probe)}过关：被盖就放弃全红、保留A/K安全脱手，过关再拔A/K收齐`,
    };
  }
  if (capturedHearts > 0) {
    if (probe !== null) {
      return {
        card: probe,
        reason: `任务：争取自己收全红，用${cardLabel(probe)}过关：对手不盖就继续拔A/K收齐，被盖则后续跟小`,
      };
    }
    /*
     * 探路已经过关、手里只剩顶张和低红桃时，必须继续拔顶张，不能因为它是
     * 自己亮的货就改走旁门：旁门一交出去，低红桃就会被对手的大红桃白拿，
     * 全红当场断掉。
     */
    const topCash = setup.hearts.find(
      (card) =>
        cardRank(card) >= 13 &&
        isHighestRemaining(card, context.hand, knownPlayed),
    );
    if (topCash !== undefined) {
      return {
        card: topCash,
        reason: `任务：争取自己收全红，先兑现${cardLabel(topCash)}逼出对手剩余红桃，再收低红桃`,
      };
    }
  }
  return null;
}

export function applyLookahead(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  candidates: readonly Candidate[],
): Candidate[] {
  if (!shouldUseLookahead(context, { firstLead: taskPlan.firstLead })) {
    return [...candidates];
  }
  if (forcedPigPenCaptureCard(context, taskPlan, knownPlayedSet(
    context.playedCards ?? [],
    context.capturedCards,
  )) !== null) {
    return [...candidates];
  }
  if (forcedOwnLitPigSpadeCard(
    context,
    taskPlan,
    knownPlayedSet(context.playedCards ?? [], context.capturedCards),
  ) !== null) {
    return [...candidates];
  }
  if (forcedBreakFullRedProbeCard(context, taskPlan) !== null) {
    return [...candidates];
  }
  if (pigSpadeThrowInClearCard(context, taskPlan) !== null) {
    return [...candidates];
  }
  if (
    forcedEarlyShedSpadeBossCard(
      context,
      taskPlan,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ) !== null ||
    forcedPostSheepSwitchCard(context, taskPlan) !== null ||
    forcedOwnLitSheepLeadCard(context, taskPlan) !== null ||
    forcedOpeningPigShortDiamondLeadCard(context, taskPlan) !== null ||
    forcedKeepDiamondAceForEnemyLitSheepCard(context, taskPlan) !== null ||
    forcedKeepSheepControlDiscardCard(
      context,
      taskPlan,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ) !== null ||
    forcedDiamondKFollowConventionCard(context, taskPlan) !== null ||
    forcedSheepPenThirdHandCard(
      context,
      taskPlan,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ) !== null ||
    forcedPartnerFullRedClubAceCard(context, taskPlan) !== null ||
    forcedBreakFullRedHeartCard(context, taskPlan) !== null ||
    forcedHeartFollowDisciplineCard(context, taskPlan) !== null ||
    forcedPreserveHeartStopperCard(
      context,
      taskPlan,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ) !== null ||
    partnerSlamUnblockCard(
      context,
      taskPlan,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ) !== null
  ) {
    return [...candidates];
  }
  /*
   * P-28/P-51 跟牌中间张纪律：跟同门长套且本墩无计分牌时，静态评分已经
   * 选出“中间张先大后小、保留两头牌”的最佳跟牌（如 1_1_1 T2 北家持
   * ♣KQ965 跟♣8 应打♣9）。两墩低样本推演会因后续随机世界与 rollout 策略
   * 的偶然差异把♣K/♣6 抬上来，反而鼓励先浪费大牌/拆散中间张结构；这里
   * 保留静态牌序结论，不用低样本推演覆盖。
   */
  const staticTop = [...candidates].sort(
    (left, right) =>
      (right.staticScore ?? right.score) - (left.staticScore ?? left.score) ||
      left.card - right.card,
  )[0];
  if (
    staticTop !== undefined &&
    context.currentTrick.length > 0 &&
    (() => {
      const leadSuit = cardSuit(context.currentTrick[0]!.card);
      if (context.legalCards.some((card) => cardSuit(card) !== leadSuit)) return false;
      if (context.currentTrick.some((play) => isScoringCard(play.card))) return false;
      if (suitLength(context.hand, leadSuit) < 3) return false;
      if (!isMiddlePlay(staticTop.card, context.hand)) return false;
      return staticTop.reasons.some((reason) => reason.includes('中间张'));
    })()
  ) {
    return [...candidates];
  }
  /*
   * Leading a suit we just led for a continuous sell/sheep-support route:
   * a two-trick rollout can be seduced by an unrelated small-heart lead
   * (1_1_1 T3: ♥3 +95 vs ♣6 -30) even though the static task plan already
   * knows the club continuation is the priority. Preserve the static
   * continuation choice instead of letting low-sample noise derail the plan.
   */
  if (
    context.currentTrick.length === 0 &&
    staticTop !== undefined &&
    taskPlan.lastOwnLeadSuit !== null &&
    cardSuit(staticTop.card) === taskPlan.lastOwnLeadSuit &&
    staticTop.reasons.some((reason) => reason.includes('连续行动'))
  ) {
    return [...candidates];
  }
  /*
   * 缺门垫牌时，若手上全是非计分牌且静态最优已是安全的 2 信号，尊重
   * 该信号约定，不用低样本残局推演把它改成浪费大牌。
   */
  if (
    staticTop !== undefined &&
    isSafeVoidTwoSignalCard(staticTop.card, context) &&
    context.legalCards.every((card) => !isScoringCard(card))
  ) {
    const maxCandidateScore = Math.max(...candidates.map((c) => c.score));
    return candidates.map((candidate) =>
      candidate.card === staticTop.card
        ? { ...candidate, score: maxCandidateScore + 0.001 }
        : candidate,
    );
  }

  /*
   * Short tactical positions use bounded public-world rollouts. Endgames
   * (<= 4 cards left in hand) use determinized MCTS over the remaining tricks
   * so it compares complete key-card-location lines rather than only two
   * immediate tricks. World counts stay small and deterministic on purpose;
   * the result is marked lowSample in the reason text.
   */
  const endgame = isEndgameLookaheadContext(context);
  const keyRouteRisk =
    taskPlan.keyCards.jointPigTransformerRisk ||
    (taskPlan.keyCards.enemyLitTransformerThreat && taskPlan.keyCards.pig.active) ||
    (taskPlan.keyCards.sheepDominatesUnlitPig && taskPlan.keyCards.pigInHand);
  const options = endgame
    ? {
        mode: 'MCTS' as const,
        depthTricks: Math.max(1, context.hand.length),
        worlds: keyRouteRisk ? 3 : 2,
        iterations: keyRouteRisk ? 6 : 4,
      }
    : {
        mode: 'ROLLOUT' as const,
        depthTricks: 2,
        worlds: keyRouteRisk ? 3 : 2,
      };
  const expectedWeight = keyRouteRisk
    ? endgame
      ? RISK_ENDGAME_EXPECTED_WEIGHT
      : RISK_MIDGAME_EXPECTED_WEIGHT
    : endgame
      ? ENDGAME_EXPECTED_WEIGHT
      : LOOKAHEAD_EXPECTED_WEIGHT;
  const worstWeight = keyRouteRisk
    ? endgame
      ? RISK_ENDGAME_WORST_WEIGHT
      : RISK_MIDGAME_WORST_WEIGHT
    : endgame
      ? ENDGAME_WORST_WEIGHT
      : LOOKAHEAD_WORST_WEIGHT;
  const varianceWeight = keyRouteRisk
    ? endgame
      ? RISK_ENDGAME_VARIANCE_WEIGHT
      : RISK_MIDGAME_VARIANCE_WEIGHT
    : endgame
      ? ENDGAME_VARIANCE_WEIGHT
      : LOOKAHEAD_VARIANCE_WEIGHT;
  const results = evaluateCandidatesWithLookahead(
    context,
    candidates.map((candidate) => candidate.card),
    choosePolicyCard,
    options,
  );

  let scale = 0;
  for (const result of results.values()) {
    scale = Math.max(scale, Math.abs(result.value), Math.abs(result.worstValue));
  }
  if (scale === 0) return [...candidates];

  const leading = context.currentTrick.length === 0;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  /*
   * Use the projected final winner of the *current* trick as well. A partner
   * temporarily leading with a low card is not "winning" if a pending
   * opponent is likely to beat it; protecting that phantom lead would suppress
   * a good take-over.
   */
  const projectedExisting = leading
    ? null
    : projectTrickWinner(context, context.currentTrick, knownPlayed).winner;
  const partnerWinning =
    projectedExisting !== null &&
    projectedExisting !== context.seat &&
    isTeammate(context.seat, projectedExisting);
  const sheepInTrick = context.currentTrick.some((play) => play.card === SHEEP);

  return candidates.map((candidate) => {
    const result = results.get(candidate.card);
    const value = result?.value ?? 0;
    const worstValue = result?.worstValue ?? value;
    const stdDev = result?.stdDev ?? 0;
    const normalized = value / scale;
    const worstNormalized = worstValue / scale;
    const varianceNormalized = stdDev / scale;
    let bonus =
      normalized * expectedWeight +
      worstNormalized * worstWeight -
      varianceNormalized * varianceWeight;
    if (partnerWinning && !sheepInTrick) {
      const candidateTrick = [
        ...context.currentTrick,
        { seat: context.seat, card: candidate.card },
      ];
      const candidateWinner = projectTrickWinner(context, candidateTrick, knownPlayed).winner;
      const overtakesPartner =
        candidateWinner !== projectedExisting &&
        isTeammate(context.seat, candidateWinner);
      /*
       * A two-trick rollout loves the immediate sheep capture, but when
       * partner is already winning and the sheep is not in this trick, using a
       * control to overtake now is usually worse than keeping it for a later
       * shed route. Let partner keep the lead and absorb the pig: our
       * transformer pile then stays positive, so a later lit-sheep capture is
       * doubled cleanly instead of being cancelled by the pig's negative
       * points. Keep a soft cap rather than a hard veto so an immediate sheep
       * capture (sheep in this trick) or taking the lead from an opponent can
       * still win.
       */
      if (overtakesPartner) bonus = Math.min(0, bonus);
    }
    const reasons = [...candidate.reasons];
    if (result !== undefined && (value !== 0 || worstValue !== 0)) {
      const modeLabel = result.mode === 'MCTS'
        ? `残局MCTS(${result.worlds}世界/${result.simulations}次模拟)`
        : `固定深度推演(${result.worlds}世界)`;
      const expectedSign = value >= 0 ? '+' : '';
      const worstSign = worstValue >= 0 ? '+' : '';
      reasons.push(
        `${modeLabel}：期望团队收益${expectedSign}${Math.round(value)}，最坏${worstSign}${Math.round(worstValue)}，波动${Math.round(stdDev)}（低样本启发式）`,
      );
    }
    return {
      ...candidate,
      score: candidate.score + bonus,
      reasons,
    };
  });
}

/**
 * Deterministic V1.5-lite play core. The rule engine has already produced the
 * legal set; this function only orders those cards and records signal logs.
 * Signal entries are trace-only and never feed back into selection.
 */
export function choosePlayV15WithTrace(
  context: PlayDecisionContext,
  signalSystem: PlaySignalSystem = V15_SIGNAL_SYSTEM,
): PlayTrace {
  assertContext(context);
  if (context.legalCards.length === 1) {
    const [card] = context.legalCards;
    return {
      decision: { card, reason: 'V1.5-lite 出牌：唯一合法牌' },
      signals: [],
    };
  }

  const posture = evaluateLightingPosture(
    context.teamScores ?? { A: 0, B: 0 },
    context.seat,
    context.dealNumber ?? context.roundNumber ?? 1,
  );
  const leading = context.currentTrick.length === 0;
  const taskPlan = buildTaskPlan(context);

  const scored = applyLookahead(
    context,
    taskPlan,
    buildCandidates(context, posture, taskPlan, leading),
  );
  scored.sort((left, right) => right.score - left.score || left.card - right.card);

  const selected = scored[0];
  if (!selected) throw new Error('No legal play candidate was produced');

  const reasons = dedupeReasons(selected.reasons);
  const diamondCandidates = leading && taskPlan.firstLead
    ? context.legalCards.filter((card) => cardSuit(card) === '♦')
    : [];
  const allDiamondsDenied =
    diamondCandidates.length > 0 &&
    diamondCandidates.every(
      (card) => !openingDiamondPermission(card, context, taskPlan).allowed,
    );
  const openingGateNote =
    allDiamondsDenied && cardSuit(selected.card) !== '♦'
      ? '首次上手方片闸门：未满足五条允许条件，改领其他花色'
      : null;
  const baseReason = [
    `V1.5-lite 出牌：姿态=${posture.kind}，${leading ? '领出' : '跟牌'}，选择${cardLabel(selected.card)}`,
    `任务计划：${formatTaskPlan(taskPlan)}`,
    ...(reasons.length > 0 ? reasons : ['P-51 常规：保留控制与安全脱手张']),
    ...(openingGateNote === null ? [] : [openingGateNote]),
    `参数版本：${PLAY_PARAMETER_VERSION}`,
  ].join('；');

  const signals = signalSystem.annotate(context, { card: selected.card, reason: baseReason });
  const reason = signals.length === 0
    ? baseReason
    : `${baseReason}；信号日志（${signalSystem.id}，仅记录，λ_sig=0）：${signals.map(({ signalId }) => signalId).join('、')}`;

  const decision: PlayDecision = { card: selected.card, reason };
  assertDecisionIsLegal(decision, context.legalCards);
  return { decision, signals };
}

/**
 * Contract-preserving entry point. Signal logs are attached to the decision
 * reason while `PlayDecision` stays `{ card, reason }`.
 */
export function choosePlayV15(
  context: PlayDecisionContext,
  signalSystem: PlaySignalSystem = V15_SIGNAL_SYSTEM,
): PlayDecision {
  return choosePlayV15WithTrace(context, signalSystem).decision;
}

