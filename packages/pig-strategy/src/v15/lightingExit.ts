import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  encodeCard,
  isScoringCard,
  type CardCode,
  type Suit,
} from '@card-platform/pig-domain';
import { LIGHTING_EXIT } from './constants';
import type {
  HandStructure,
  LightingExitEstimate,
  LightingExitRoute,
  LightingExitTarget,
} from './types';

/**
 * V1.8.1 lighting exit estimate.
 *
 * The lighting stage only knows the viewer's 13 cards and public facts. This
 * module therefore estimates *structural shedding windows* instead of running
 * hidden-hand simulations:
 *
 * 1. Every side suit with `E[leads] > own length` can eventually become a
 *    discard suit. `E[leads]` is the uniform-prior allocation of 13 tricks over
 *    the 39 unseen cards.
 * 2. A window only helps if the intended side wins the trick: opponents for
 *    the pig / heart-A / non-solo transformer, our side for the sheep / solo
 *    transformer.
 * 3. For the pig and heart-A, the key card is not forced out until the key suit
 *    has produced `keyLength` tricks. A negative-binomial race between
 *    "key-suit trick" and "usable exit window" gives the primary probability.
 *
 * All numbers are heuristic `[P]` values. `calibrated=false` means they may
 * upgrade a route's grade and explain it, but they never become hard rules or
 * feed `ΔUtility`.
 */

const SUITS: readonly Suit[] = ['♠', '♥', '♦', '♣'];
const UNSEEN_CARDS = 39;
const DEAL_TRICKS = 13;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function combination(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  const width = Math.min(k, n - k);
  let result = 1;
  for (let index = 1; index <= width; index += 1) {
    result = (result * (n - width + index)) / index;
  }
  return result;
}

function binomialCdf(k: number, n: number, p: number): number {
  if (k < 0) return 0;
  if (k >= n) return 1;
  let sum = 0;
  for (let index = 0; index <= k; index += 1) {
    sum +=
      combination(n, index) *
      Math.pow(p, index) *
      Math.pow(1 - p, n - index);
  }
  return clamp01(sum);
}

function countRankAtLeast(
  hand: readonly CardCode[],
  suit: Suit,
  minimum: number,
): number {
  return hand.filter(
    (card) => cardSuit(card) === suit && cardRank(card) >= minimum,
  ).length;
}

function soloTransformer(hand: readonly CardCode[]): boolean {
  return hand.filter(
    (card) => card !== TRANSFORMER && isScoringCard(card),
  ).length === 0;
}

/**
 * Which side should win the trick for the light to be safe?
 *
 * - Pig: an opponent must capture the lit pig.
 * - Sheep: our side should capture the lit sheep.
 * - Non-solo transformer: an opponent should capture the ×4 card.
 * - Solo transformer: our side wants the +100.
 * - Heart A: opponents should carry the doubled hearts; this estimate is used
 *   by the sell/avoid-hearts route, never by the collect-hearts route.
 */
export function defaultLightingExitTarget(
  card: CardCode,
  hand: readonly CardCode[],
): LightingExitTarget {
  if (card === SHEEP) return 'team';
  if (card === TRANSFORMER && soloTransformer(hand)) return 'team';
  return 'opponent';
}

function routeFor(
  voidSuits: readonly Suit[],
  shortSuits: readonly Suit[],
  lowExitCount: number,
  windowCount: number,
): LightingExitRoute {
  if (voidSuits.length > 0 && windowCount > 0) return 'void';
  if (shortSuits.length > 0 && windowCount > 0) return 'shortSuit';
  if (lowExitCount > 0) return 'lowExit';
  if (windowCount > 0) return 'longSuit';
  return 'none';
}

export function estimateLightingExit(
  hand: readonly CardCode[],
  card: CardCode,
  structure: HandStructure,
  target: LightingExitTarget = defaultLightingExitTarget(card, hand),
): LightingExitEstimate {
  const keySuit = cardSuit(card);
  const keyLength = structure.suitLengths[keySuit];
  const keyOutside = 13 - keyLength;
  const keyRate = keyOutside / UNSEEN_CARDS;
  /** The key card is forced out once the key suit has produced this many tricks. */
  const keyForceAt = Math.max(1, keyLength);

  const voidSuits: Suit[] = [];
  const shortSuits: Suit[] = [];
  let windowCount = 0;
  const windowDetails: string[] = [];

  for (const suit of SUITS) {
    if (suit === keySuit) continue;
    const length = structure.suitLengths[suit];
    const outside = 13 - length;
    const expectedLeads = (DEAL_TRICKS * outside) / UNSEEN_CARDS;
    /** Tricks in this suit after our own cards are gone become discard windows. */
    const rawWindows = Math.max(0, expectedLeads - length);
    if (length === 0) voidSuits.push(suit);
    if (length === 1) shortSuits.push(suit);
    if (rawWindows <= 0) continue;

    const highOwn = countRankAtLeast(hand, suit, 13);
    const highOutside = 2 - highOwn;
    const baseShare =
      target === 'opponent'
        ? LIGHTING_EXIT.BASE_OPPONENT_WIN_SHARE
        : LIGHTING_EXIT.BASE_TEAM_WIN_SHARE;
    const controlShift =
      target === 'opponent'
        ? LIGHTING_EXIT.TARGET_HIGH_CARD_SHIFT * highOutside -
          LIGHTING_EXIT.OWN_HIGH_CARD_SHIFT * highOwn
        : LIGHTING_EXIT.TARGET_HIGH_CARD_SHIFT * highOwn -
          LIGHTING_EXIT.OWN_HIGH_CARD_SHIFT * highOutside;
    const winShare = Math.max(
      LIGHTING_EXIT.MIN_WIN_SHARE,
      Math.min(
        LIGHTING_EXIT.MAX_WIN_SHARE,
        baseShare * (1 + controlShift),
      ),
    );
    const windows = rawWindows * winShare;
    windowCount += windows;
    windowDetails.push(
      `${suit}${length}张→约${rawWindows.toFixed(1)}个窗口×${(winShare * 100).toFixed(0)}%`,
    );
  }

  const windowRate = windowCount / DEAL_TRICKS;
  const windowProbability =
    keyRate > 0 && windowRate > 0
      ? 1 - Math.pow(keyRate / (keyRate + windowRate), keyForceAt)
      : 0;

  let lowExitCount = 0;
  let probability = windowProbability;
  const reasons: string[] = [
    `${keySuit}${keyLength}张，关键张第${keyForceAt}轮才被迫处理`,
    windowDetails.length > 0
      ? `脱手窗口${windowCount.toFixed(2)}个（每墩${(windowRate * 100).toFixed(0)}%）：${windowDetails.join('、')}`
      : '旁门没有可用脱手窗口',
    `窗口先到概率${(windowProbability * 100).toFixed(0)}%`,
  ];

  if (card === PIG) {
    /*
     * Secondary route: even without a void window, an opponent holding ♠A/♠K
     * can beat the Q in a spade trick. This is only a partial fallback because
     * the opponent may duck; the void window above stays the primary route.
     */
    const higherSpades = [encodeCard('♠', 14), encodeCard('♠', 13)].filter(
      (higher) => !hand.includes(higher),
    );
    const higherOutside =
      higherSpades.length === 0
        ? 0
        : 1 -
          combination(13, higherSpades.length) /
            combination(UNSEEN_CARDS, higherSpades.length);
    probability =
      1 -
      (1 - windowProbability) *
        (1 - LIGHTING_EXIT.PIG_HIGHER_SPADE_WEIGHT * higherOutside);
    if (higherOutside > 0) {
      reasons.push(
        `对手持♠A/♠K概率${(higherOutside * 100).toFixed(0)}%，作为次级卖猪路径`,
      );
    }
  } else if (card === HEART_A) {
    /*
     * Low hearts (rank <= 8) can absorb heart tricks without winning. If the
     * deal produces no more heart tricks than our low hearts, ♥A/♥Q never have
     * to be played into a heart trick; a side void can absorb them otherwise.
     * This is the "3 small hearts including ♥2" structure.
     */
    lowExitCount = hand.filter(
      (heart) =>
        cardSuit(heart) === '♥' &&
        cardRank(heart) <= LIGHTING_EXIT.LOW_HEART_MAX_RANK,
    ).length;
    const lowExitProbability = binomialCdf(lowExitCount, DEAL_TRICKS, keyRate);
    probability = 1 - (1 - windowProbability) * (1 - lowExitProbability);
    reasons.push(
      `小红桃${lowExitCount}张（含♥2=${hand.includes(encodeCard('♥', 2)) ? '是' : '否'}），低红吸收概率${(lowExitProbability * 100).toFixed(0)}%`,
    );
  }

  probability = clamp01(probability);
  reasons.push(
    `脱手/避险概率${(probability * 100).toFixed(0)}%（启发式，未校准）`,
  );

  return {
    card,
    target,
    probability,
    route: routeFor(voidSuits, shortSuits, lowExitCount, windowCount),
    windowCount,
    windowRate,
    keyLength,
    keyOutside,
    lowExitCount,
    reasons,
    heuristic: true,
    calibrated: false,
  };
}
