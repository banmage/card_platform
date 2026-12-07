import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardLabel,
  cardRank,
  cardSuit,
  encodeCard,
  isScoringCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  cardValue,
  isHighestRemaining,
  isTeammate,
  knownPlayedSet,
  knownTrickWinner,
  projectedSeatScore,
  suitLength,
  trickRawValue,
} from './evaluate';
import type { PlanTask, TaskPlan } from './tasks';

/**
 * Turns a ranked task plan into small card-level biases. The existing
 * V1.5-lite heuristic remains the base score; tasks only add strategic intent.
 * All biases are `[P]` audit weights and never expand the legal set.
 */

export const TASK_SCORE = {
  BREAK_WIN_HEART: 210,
  BREAK_OTHER_WIN_HEART: 70,
  BREAK_TARGET_KEEPS_HEART: -180,
  BREAK_LEAD_HEART: 55,

  BREAK_WIN_KEY: 230,
  BREAK_OTHER_WIN_KEY: 80,
  BREAK_TARGET_KEEPS_KEY: -200,
  BREAK_LEAD_KEY: 45,

  OWN_WIN_HEART: 190,
  OWN_PARTNER_WIN_HEART: -150,
  OWN_LOSE_HEART: -130,
  OWN_LEAD_HEART: 70,

  OWN_SLAM_WIN_KEY: 210,
  OWN_SLAM_PARTNER_KEY: -160,
  OWN_SLAM_LOSE_KEY: -140,
  OWN_SLAM_LEAD_KEY: 55,

  HELP_WIN_HEART: 150,
  HELP_OVERTAKE_HEART: -170,
  HELP_FEED_HEART: 150,
  HELP_LEAD_HEART: 45,
  HELP_WIN_KEY: 160,
  HELP_OVERTAKE_KEY: -170,
  HELP_FEED_KEY: 150,
  HELP_OPPONENT_TAKES_HEART: -140,
  HELP_OPPONENT_TAKES_KEY: -120,

  SELL_DUMP_OPPONENT: 200,
  SELL_SELF_CAPTURE: -230,
  SELL_PARTNER_CAPTURE: -70,
  SELL_LEAD_GOOD: -170,
  SELL_SHORT_VOID: 80,
  SELL_CONTINUITY: 55,
  SECURE_SHEEP: 170,

  HELP_PARTNER_SELL: 190,
  HELP_PARTNER_CAPTURE: -210,
  HELP_PARTNER_OVERTAKE: -150,

  PUSH_PIG_SUCCESS: 190,
  PUSH_PIG_FAIL: -210,
  PUSH_PIG_LEAD: 55,
  PUSH_PIG_LEAD_RISK: -120,

  CAPTURE_SHEEP_SUCCESS: 180,
  CAPTURE_SHEEP_FAIL: -150,

  AVOID_PIG_CAPTURE: -240,
  AVOID_PIG_SAFE: 60,
  AVOID_PIG_LEAD: -170,
  AVOID_PIG_DUMP: 70,

  AVOID_HEART_MAX: 170,
  AVOID_HEART_FEED_MAX: 100,
  AVOID_HEART_LEAD_HIGH: -90,

  TRANSFORMER_ENEMY_NEGATIVE: 190,
  TRANSFORMER_ENEMY_POSITIVE: -170,
  TRANSFORMER_ENEMY_SOLO: -150,
  TRANSFORMER_TEAM_NEGATIVE: -190,
  TRANSFORMER_TEAM_POSITIVE: 150,
  TRANSFORMER_TEAM_SOLO: 130,
  TRANSFORMER_STEAL_FROM_ENEMY_NEGATIVE: -150,
  TRANSFORMER_STEAL_FROM_PARTNER_NEGATIVE: 70,

  DUMP_NEGATIVE_ENEMY: 90,
  DUMP_NEGATIVE_TEAM: -60,
  DUMP_LOW_HEART_LEAD: 35,

  CONTINUITY_SUIT: 25,
  CONTINUITY_SHORT: 55,

  OPENING_PARTNER_PIG_LONG_MIDDLE: 110,
  OPENING_PARTNER_PIG_SPADE: -70,
  OPENING_PARTNER_SHEEP_DA_DIAMOND: 120,
  OPENING_PARTNER_SHEEP_DA_ACE: 30,
  OPENING_PARTNER_SHEEP_DKQ: 100,
  OPENING_PARTNER_SHEEP_BAD_DIAMOND: -100,
  OPENING_SHORT_SUIT: 45,
} as const;

export interface TaskCardEvaluation {
  readonly score: number;
  readonly reasons: readonly string[];
  readonly topTaskId: string | null;
  readonly activeTaskIds: readonly string[];
}

interface CandidateFacts {
  readonly leading: boolean;
  readonly leadSuit: Suit | null;
  readonly candidateTrick: readonly TrickPlay[];
  readonly winner: Seat | null;
  readonly existingWinner: Seat | null;
  readonly raw: number;
  readonly cardRaw: number;
  readonly followingSuit: boolean;
  readonly ownsLeadSuit: boolean;
  readonly finalPlayer: boolean;
  readonly trickHasHeart: boolean;
  readonly trickHasPig: boolean;
  readonly trickHasSheep: boolean;
  readonly trickHasTransformer: boolean;
  readonly heartsInTrick: number;
  readonly firstHeartCover: boolean;
  readonly ourTeamWins: boolean;
  readonly partnerWins: boolean;
  readonly opponentWins: boolean;
  readonly takesPartnerLead: boolean;
}

function buildFacts(
  context: PlayDecisionContext,
  card: CardCode,
  leading: boolean,
  lit: ReadonlySet<CardCode>,
  knownPlayed: ReadonlySet<CardCode>,
): CandidateFacts {
  const seat = context.seat;
  const candidateTrick: readonly TrickPlay[] = leading
    ? [{ seat, card }]
    : [...context.currentTrick, { seat, card }];
  const winner = leading ? null : knownTrickWinner(candidateTrick);
  const existingWinner = leading ? null : knownTrickWinner(context.currentTrick);
  const raw = trickRawValue(candidateTrick, lit, context.redDoubled);
  const leadSuit = leading ? null : cardSuit(context.currentTrick[0].card);
  const suits = new Set(context.hand.map((held) => cardSuit(held)));
  const followingSuit = leadSuit !== null && cardSuit(card) === leadSuit;
  const ownsLeadSuit = leadSuit !== null && context.hand.some(
    (held) => cardSuit(held) === leadSuit,
  );
  const finalPlayer = !leading && context.currentTrick.length === 3;
  const ourTeamWins = winner !== null && isTeammate(seat, winner);
  const partnerWins = winner !== null && winner !== seat && isTeammate(seat, winner);
  const opponentWins = winner !== null && !isTeammate(seat, winner);
  const takesPartnerLead =
    existingWinner !== null &&
    winner !== null &&
    existingWinner !== seat &&
    isTeammate(seat, existingWinner) &&
    ourTeamWins &&
    winner !== existingWinner;
  const firstHeartCover =
    finalPlayer &&
    leadSuit === '♥' &&
    context.firstLedSuitStatus?.['♥'] === 'NOT_LED' &&
    existingWinner !== null &&
    !isTeammate(seat, existingWinner) &&
    ourTeamWins &&
    cardSuit(card) === '♥';
  return {
    leading,
    leadSuit,
    candidateTrick,
    winner,
    existingWinner,
    raw,
    cardRaw: cardValue(card, lit, context.redDoubled),
    followingSuit,
    ownsLeadSuit,
    finalPlayer,
    trickHasHeart: candidateTrick.some((play) => cardSuit(play.card) === '♥'),
    trickHasPig: candidateTrick.some((play) => play.card === PIG),
    trickHasSheep: candidateTrick.some((play) => play.card === SHEEP),
    trickHasTransformer: candidateTrick.some((play) => play.card === TRANSFORMER),
    heartsInTrick: candidateTrick.filter((play) => cardSuit(play.card) === '♥').length,
    firstHeartCover,
    ourTeamWins,
    partnerWins,
    opponentWins,
    takesPartnerLead,
  };
}

function ownNegativeGoods(context: PlayDecisionContext, plan: TaskPlan): readonly CardCode[] {
  const lit = new Set(context.litCards);
  return [PIG, HEART_A].filter(
    (card) => lit.has(card) && plan.lightsBySeat[plan.seat].includes(card) && context.hand.includes(card),
  );
}

function ownLitSheep(context: PlayDecisionContext, plan: TaskPlan): boolean {
  return new Set(context.litCards).has(SHEEP) &&
    plan.lightsBySeat[plan.seat].includes(SHEEP) &&
    context.hand.includes(SHEEP);
}

function partnerLitNegative(plan: TaskPlan): readonly CardCode[] {
  return [PIG, HEART_A].filter(
    (card) => plan.lightsBySeat[plan.partner].includes(card) &&
      plan.capturedBySeat[plan.partner].indexOf(card) === -1,
  );
}

function partnerLitSheep(plan: TaskPlan): boolean {
  return plan.lightsBySeat[plan.partner].includes(SHEEP) && plan.sheepOwner === null;
}

function taskBias(
  task: PlanTask,
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  facts: CandidateFacts,
): { score: number; reason: string | null } {
  const seat = context.seat;
  const partner = plan.partner;
  const cardIsHeart = cardSuit(card) === '♥';
  const cardIsPig = card === PIG;
  const cardIsSheep = card === SHEEP;
  const cardIsTransformer = card === TRANSFORMER;
  const keyInTrick = facts.trickHasPig || facts.trickHasSheep || facts.trickHasTransformer;
  const heartCollecting = plan.tasks.some(
    (active) => active.kind === 'OWN_FULL_RED' || active.kind === 'OWN_SLAM',
  );
  const breakingHearts = plan.top?.kind === 'BREAK_OPP_FULL_RED' ||
    plan.top?.kind === 'BREAK_OPP_SLAM';

  switch (task.kind) {
    case 'BREAK_OPP_FULL_RED': {
      if (facts.leading) {
        if (cardIsHeart) {
          return {
            score: TASK_SCORE.BREAK_LEAD_HEART,
            reason: `任务：${task.reason}，领红桃逼其他家收红`,
          };
        }
        return { score: 0, reason: null };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      if (facts.winner === task.target) {
        return {
          score: TASK_SCORE.BREAK_TARGET_KEEPS_HEART,
          reason: `任务：${task.reason}，不能让${task.target}继续收红`,
        };
      }
      if (facts.ourTeamWins) {
        return {
          score: TASK_SCORE.BREAK_WIN_HEART,
          reason: `任务：${task.reason}，我方收红破之`,
        };
      }
      return {
        score: TASK_SCORE.BREAK_OTHER_WIN_HEART,
        reason: `任务：${task.reason}，其他家收红也可破之`,
      };
    }

    case 'BREAK_OPP_SLAM': {
      if (facts.leading) {
        if (cardIsHeart || cardIsPig || cardIsSheep || cardIsTransformer) {
          return {
            score: TASK_SCORE.BREAK_LEAD_KEY,
            reason: `任务：${task.reason}，领出关键牌逼其他家接走`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null) return { score: 0, reason: null };
      const keyInTrickNow = facts.trickHasHeart || keyInTrick;
      if (!keyInTrickNow) return { score: 0, reason: null };
      if (facts.winner === task.target) {
        return {
          score: TASK_SCORE.BREAK_TARGET_KEEPS_KEY,
          reason: `任务：${task.reason}，不能让${task.target}继续收关键牌`,
        };
      }
      if (facts.ourTeamWins) {
        return {
          score: TASK_SCORE.BREAK_WIN_KEY,
          reason: `任务：${task.reason}，我方收关键牌破之`,
        };
      }
      return {
        score: TASK_SCORE.BREAK_OTHER_WIN_KEY,
        reason: `任务：${task.reason}，其他家收关键牌也可破之`,
      };
    }

    case 'OWN_FULL_RED': {
      if (facts.leading) {
        if (cardIsHeart) {
          return {
            score: TASK_SCORE.OWN_LEAD_HEART,
            reason: `任务：${task.reason}，连续领红桃推进`,
          };
        }
        return { score: 0, reason: null };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.OWN_WIN_HEART,
          reason: `任务：${task.reason}，自己收下这墩红桃`,
        };
      }
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.OWN_PARTNER_WIN_HEART,
          reason: `任务：${task.reason}，同伴收红会破坏自己的全红`,
        };
      }
      return {
        score: TASK_SCORE.OWN_LOSE_HEART,
        reason: `任务：${task.reason}，红桃被敌方收走`,
      };
    }

    case 'OWN_SLAM': {
      if (facts.leading) {
        if (cardIsHeart || cardIsPig || cardIsSheep || cardIsTransformer) {
          return {
            score: TASK_SCORE.OWN_SLAM_LEAD_KEY,
            reason: `任务：${task.reason}，推进关键牌收齐`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null || (!facts.trickHasHeart && !keyInTrick)) {
        return { score: 0, reason: null };
      }
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.OWN_SLAM_WIN_KEY,
          reason: `任务：${task.reason}，自己收下关键牌`,
        };
      }
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.OWN_SLAM_PARTNER_KEY,
          reason: `任务：${task.reason}，同伴收关键牌影响自己满贯`,
        };
      }
      return {
        score: TASK_SCORE.OWN_SLAM_LOSE_KEY,
        reason: `任务：${task.reason}，关键牌被敌方收走`,
      };
    }

    case 'HELP_PARTNER_FULL_RED': {
      if (facts.leading) {
        if (cardIsHeart) {
          return {
            score: TASK_SCORE.HELP_LEAD_HEART,
            reason: `任务：${task.reason}，领红桃给同伴创造收红机会`,
          };
        }
        return { score: 0, reason: null };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.HELP_WIN_HEART,
          reason: `任务：${task.reason}，让同伴收红`,
        };
      }
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.HELP_OVERTAKE_HEART,
          reason: `任务：${task.reason}，不能盖过同伴的红桃`,
        };
      }
      return {
        score: TASK_SCORE.HELP_OPPONENT_TAKES_HEART,
        reason: `任务：${task.reason}，不能把红桃送给其他两家`,
      };
    }

    case 'HELP_PARTNER_SLAM': {
      if (facts.leading) {
        if (cardIsHeart || cardIsPig || cardIsSheep || cardIsTransformer) {
          return {
            score: TASK_SCORE.HELP_LEAD_HEART,
            reason: `任务：${task.reason}，领关键牌配合同伴满贯`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null || (!facts.trickHasHeart && !keyInTrick)) {
        return { score: 0, reason: null };
      }
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.HELP_WIN_KEY,
          reason: `任务：${task.reason}，让同伴收关键牌`,
        };
      }
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.HELP_OVERTAKE_KEY,
          reason: `任务：${task.reason}，不能盖过同伴的关键牌`,
        };
      }
      return {
        score: TASK_SCORE.HELP_OPPONENT_TAKES_KEY,
        reason: `任务：${task.reason}，关键牌不能送给敌方`,
      };
    }

    case 'SELL_OWN_GOODS': {
      const negativeGoods = ownNegativeGoods(context, plan);
      const litSheep = ownLitSheep(context, plan);
      if (facts.leading) {
        if (negativeGoods.includes(card)) {
          return {
            score: TASK_SCORE.SELL_LEAD_GOOD,
            reason: `任务：${task.reason}，不主动领出自己的负货`,
          };
        }
        const lengths = (['♠', '♥', '♦', '♣'] as const)
          .map((suit) => [suit, suitLength(context.hand, suit)] as const)
          .filter(([, length]) => length > 0);
        const shortest = Math.min(...lengths.map(([, length]) => length));
        const suit = cardSuit(card);
        const goodSuits = new Set<Suit>();
        if (negativeGoods.includes(PIG)) goodSuits.add('♠');
        if (negativeGoods.includes(HEART_A)) goodSuits.add('♥');
        if (litSheep) goodSuits.add('♦');
        if (
          suitLength(context.hand, suit) <= 2 &&
          suitLength(context.hand, suit) === shortest &&
          !goodSuits.has(suit)
        ) {
          return {
            score: TASK_SCORE.SELL_SHORT_VOID,
            reason: `任务：${task.reason}，先打最短套制造缺门`,
          };
        }
        if (litSheep && cardIsSheep && isHighestRemaining(SHEEP, context.hand, knownPlayedSet(context.playedCards ?? [], context.capturedCards))) {
          return {
            score: TASK_SCORE.SECURE_SHEEP,
            reason: `任务：${task.reason}，羊已是最大剩余方块，直接收下`,
          };
        }
        return { score: 0, reason: null };
      }

      if (!facts.followingSuit && negativeGoods.includes(card)) {
        if (facts.winner !== null && plan.opponents.includes(facts.winner)) {
          return {
            score: TASK_SCORE.SELL_DUMP_OPPONENT,
            reason: `任务：${task.reason}，把${cardLabel(card)}垫给敌方`,
          };
        }
        if (facts.winner === partner) {
          return {
            score: TASK_SCORE.SELL_PARTNER_CAPTURE,
            reason: `任务：${task.reason}，负货垫给同伴仍需谨慎`,
          };
        }
        if (facts.winner === seat) {
          return {
            score: TASK_SCORE.SELL_SELF_CAPTURE,
            reason: `任务：${task.reason}，不能自己收下自己的负货`,
          };
        }
      }
      if (facts.trickHasSheep && litSheep && facts.winner !== null) {
        return facts.ourTeamWins
          ? {
            score: TASK_SCORE.SECURE_SHEEP,
            reason: `任务：${task.reason}，我方收下亮羊`,
          }
          : {
            score: -TASK_SCORE.SECURE_SHEEP,
            reason: `任务：${task.reason}，亮羊被敌方收走`,
          };
      }
      return { score: 0, reason: null };
    }

    case 'HELP_PARTNER_SELL': {
      const partnerGoods = [...partnerLitNegative(plan), ...(partnerLitSheep(plan) ? [SHEEP] : [])];
      if (partnerGoods.length === 0) return { score: 0, reason: null };
      const partnerGoodInTrick = facts.candidateTrick.some((play) => partnerGoods.includes(play.card));
      if (facts.leading) {
        if (partnerLitSheep(plan) && cardSuit(card) === '♦') {
          return {
            score: TASK_SCORE.HELP_PARTNER_SELL,
            reason: `任务：${task.reason}，领方块配合同伴收羊`,
          };
        }
        return { score: 0, reason: null };
      }
      if (partnerGoodInTrick && facts.winner !== null) {
        if (facts.winner === partner) {
          return {
            score: TASK_SCORE.HELP_PARTNER_SELL,
            reason: `任务：${task.reason}，让同伴收下自己的货`,
          };
        }
        if (facts.winner === seat) {
          return {
            score: TASK_SCORE.HELP_PARTNER_CAPTURE,
            reason: `任务：${task.reason}，不能抢收同伴的货`,
          };
        }
      }
      if (facts.takesPartnerLead) {
        return {
          score: TASK_SCORE.HELP_PARTNER_OVERTAKE,
          reason: `任务：${task.reason}，同伴当前赢墩，避免盖吃`,
        };
      }
      return { score: 0, reason: null };
    }

    case 'PUSH_PIG_TO_OPPONENT': {
      if (cardIsPig) {
        if (facts.leading) {
          const higherSpades = context.hand.filter(
            (held) => cardSuit(held) === '♠' && cardRank(held) > cardRank(PIG),
          ).length;
          return {
            score: higherSpades === 0
              ? TASK_SCORE.PUSH_PIG_LEAD
              : TASK_SCORE.PUSH_PIG_LEAD_RISK,
            reason: `任务：${task.reason}，猪是否可安全投入`,
          };
        }
        if (!facts.followingSuit && facts.winner !== null) {
          return plan.opponents.includes(facts.winner)
            ? {
              score: TASK_SCORE.PUSH_PIG_SUCCESS,
              reason: `任务：${task.reason}，把猪垫给敌方`,
            }
            : {
              score: TASK_SCORE.PUSH_PIG_FAIL,
              reason: `任务：${task.reason}，猪落到己方`,
            };
        }
      }
      if (facts.trickHasPig && facts.winner !== null) {
        return plan.opponents.includes(facts.winner)
          ? {
            score: TASK_SCORE.PUSH_PIG_SUCCESS,
            reason: `任务：${task.reason}，敌方收猪`,
          }
          : {
            score: TASK_SCORE.PUSH_PIG_FAIL,
            reason: `任务：${task.reason}，猪被己方收下`,
          };
      }
      return { score: 0, reason: null };
    }

    case 'CAPTURE_OPP_SHEEP': {
      if (facts.trickHasSheep && facts.winner !== null) {
        if (facts.ourTeamWins) {
          return {
            score: TASK_SCORE.CAPTURE_SHEEP_SUCCESS,
            reason: `任务：${task.reason}，我方收下羊`,
          };
        }
        if (facts.opponentWins) {
          return {
            score: TASK_SCORE.CAPTURE_SHEEP_FAIL,
            reason: `任务：${task.reason}，羊被敌方收走`,
          };
        }
      }
      if (facts.leading && cardIsSheep) {
        const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
        if (isHighestRemaining(SHEEP, context.hand, knownPlayed)) {
          return {
            score: TASK_SCORE.CAPTURE_SHEEP_SUCCESS,
            reason: `任务：${task.reason}，羊已是最大剩余方块`,
          };
        }
      }
      return { score: 0, reason: null };
    }

    case 'AVOID_PIG': {
      if (plan.tasks.some((active) => active.kind === 'OWN_SLAM')) {
        return { score: 0, reason: null };
      }
      if (cardIsPig) {
        if (facts.leading) {
          return {
            score: TASK_SCORE.AVOID_PIG_LEAD,
            reason: `任务：${task.reason}，不主动领猪`,
          };
        }
        if (!facts.followingSuit && facts.winner !== null && plan.opponents.includes(facts.winner)) {
          return {
            score: TASK_SCORE.AVOID_PIG_DUMP,
            reason: `任务：${task.reason}，缺门时把猪垫给敌方`,
          };
        }
      }
      if (facts.trickHasPig && facts.winner !== null) {
        return facts.ourTeamWins
          ? {
            score: TASK_SCORE.AVOID_PIG_CAPTURE,
            reason: `任务：${task.reason}，己方不能收猪`,
          }
          : {
            score: TASK_SCORE.AVOID_PIG_SAFE,
            reason: `任务：${task.reason}，猪由敌方收下`,
          };
      }
      return { score: 0, reason: null };
    }

    case 'AVOID_HEARTS': {
      if (heartCollecting) return { score: 0, reason: null };
      if (facts.firstHeartCover) return { score: 0, reason: null };
      if (facts.leading) {
        if (cardIsHeart && cardRank(card) >= 11 && !breakingHearts) {
          return {
            score: TASK_SCORE.AVOID_HEART_LEAD_HIGH,
            reason: `任务：${task.reason}，不主动领大红桃`,
          };
        }
        return { score: 0, reason: null };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      if (facts.ourTeamWins && !breakingHearts) {
        const penalty = Math.min(TASK_SCORE.AVOID_HEART_MAX, Math.max(0, -facts.raw));
        return penalty > 0
          ? {
            score: -penalty,
            reason: `任务：${task.reason}，己方不收红心负分`,
          }
          : { score: 0, reason: null };
      }
      if (facts.opponentWins) {
        const feed = Math.min(TASK_SCORE.AVOID_HEART_FEED_MAX, Math.max(0, -facts.raw));
        return feed > 0
          ? {
            score: feed,
            reason: `任务：${task.reason}，把红心负分送给敌方`,
          }
          : { score: 0, reason: null };
      }
      return { score: 0, reason: null };
    }

    case 'TRANSFORMER_MANAGEMENT': {
      return transformerBias(context, plan, card, facts);
    }

    case 'DUMP_NEGATIVE': {
      if (!facts.leading && !facts.followingSuit && facts.winner !== null) {
        if (plan.opponents.includes(facts.winner) && facts.cardRaw < 0) {
          return {
            score: Math.min(TASK_SCORE.DUMP_NEGATIVE_ENEMY, -facts.cardRaw),
            reason: `任务：${task.reason}，把${cardLabel(card)}送给敌方`,
          };
        }
        if (isTeammate(seat, facts.winner) && facts.cardRaw < 0) {
          return {
            score: TASK_SCORE.DUMP_NEGATIVE_TEAM,
            reason: `任务：${task.reason}，避免把负分送给同伴`,
          };
        }
      }
      if (
        facts.leading &&
        !plan.firstLead &&
        cardIsHeart &&
        cardRank(card) <= 9 &&
        !heartCollecting &&
        !breakingHearts
      ) {
        return {
          score: TASK_SCORE.DUMP_LOW_HEART_LEAD,
          reason: `任务：${task.reason}，领小红桃送负`,
        };
      }
      return { score: 0, reason: null };
    }
  }
}

function transformerBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  facts: CandidateFacts,
): { score: number; reason: string | null } {
  const lit = new Set(context.litCards);
  const seat = context.seat;

  if (facts.leading && card === TRANSFORMER) {
    const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
    const likelySelfWin = isHighestRemaining(TRANSFORMER, context.hand, knownPlayed);
    const before = projectedSeatScore(context.capturedCards[seat], lit, context.redDoubled);
    if (likelySelfWin) {
      return before < 0
        ? {
          score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
          reason: '任务：变压器管理，领变大概率自收负分倍率',
        }
        : {
          score: TASK_SCORE.TRANSFORMER_TEAM_POSITIVE,
          reason: '任务：变压器管理，领变可放大自方正分',
        };
    }
    const opponentBefore = plan.opponents
      .map((opponent) => projectedSeatScore(context.capturedCards[opponent], lit, context.redDoubled))
      .reduce((total, value) => total + value, 0);
    return opponentBefore < 0
      ? {
        score: TASK_SCORE.TRANSFORMER_ENEMY_NEGATIVE,
        reason: '任务：变压器管理，领变大概率由负分敌方收下',
      }
      : { score: 0, reason: null };
  }

  if (!facts.trickHasTransformer && !context.hand.includes(TRANSFORMER)) {
    return { score: 0, reason: null };
  }

  if (context.hand.includes(TRANSFORMER) && !facts.trickHasTransformer) {
    if (!facts.leading && facts.ourTeamWins && facts.raw < 0) {
      return {
        score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
        reason: '任务：变压器管理，自己持变时不收负分墩',
      };
    }
    return { score: 0, reason: null };
  }

  if (facts.winner === null) return { score: 0, reason: null };
  const captured = context.capturedCards[facts.winner];
  const pile = [...captured, ...facts.candidateTrick.map((play) => play.card)];
  const before = projectedSeatScore(captured, lit, context.redDoubled);
  const otherScoring = pile.filter(
    (held) => held !== TRANSFORMER && isScoringCard(held),
  ).length;
  const solo = otherScoring === 0;

  if (plan.opponents.includes(facts.winner)) {
    if (before < 0) {
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_NEGATIVE,
        reason: '任务：变压器管理，让负分敌方收下变压器被放大',
      };
    }
    if (before > 0) {
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_POSITIVE,
        reason: '任务：变压器管理，不能把变压器送给正分敌方放大',
      };
    }
    if (solo) {
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_SOLO,
        reason: '任务：变压器管理，不能把独拿变压器送给敌方',
      };
    }
    return { score: 0, reason: null };
  }

  if (before < 0) {
    return {
      score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
      reason: '任务：变压器管理，避免己方负分墩吃到变压器',
    };
  }
  if (before > 0) {
    return {
      score: TASK_SCORE.TRANSFORMER_TEAM_POSITIVE,
      reason: '任务：变压器管理，己方正分可收下变压器放大',
    };
  }
  if (solo) {
    return {
      score: TASK_SCORE.TRANSFORMER_TEAM_SOLO,
      reason: '任务：变压器管理，己方独拿变压器为正',
    };
  }
  return { score: 0, reason: null };
}

function diamondHasBeenLed(context: PlayDecisionContext): boolean {
  const status = context.firstLedSuitStatus?.['♦'];
  if (status !== undefined) return status !== 'NOT_LED';
  const seenDiamond = (context.playedCards ?? []).some(
    (play) => cardSuit(play.card) === '♦',
  ) || context.currentTrick.some((play) => cardSuit(play.card) === '♦');
  return seenDiamond;
}

function openingBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
): { score: number; reason: string | null } {
  if (!plan.firstLead) return { score: 0, reason: null };
  const suit = cardSuit(card);
  const rank = cardRank(card);
  const partnerLights = plan.lightsBySeat[plan.partner];
  const partnerLitPig = partnerLights.includes(PIG);
  const partnerLitSheep = partnerLights.includes(SHEEP);
  let score = 0;
  const reasons: string[] = [];

  if (partnerLitPig) {
    const nonSpade = (['♥', '♦', '♣'] as const)
      .map((entry) => [entry, suitLength(context.hand, entry)] as const)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
    const longest = nonSpade[0];
    if (
      longest !== undefined &&
      longest[1] >= 2 &&
      suit === longest[0] &&
      rank >= 6 &&
      rank <= 10
    ) {
      score += TASK_SCORE.OPENING_PARTNER_PIG_LONG_MIDDLE;
      reasons.push('开局：同伴亮猪，领最长花色中间张，靠长套小牌卖猪');
    }
    if (suit === '♠') {
      score += TASK_SCORE.OPENING_PARTNER_PIG_SPADE;
      reasons.push('开局：同伴亮猪，首轮不主动领黑桃，避免替同伴收猪');
    }
  }

  if (partnerLitSheep) {
    const diamondA = encodeCard('♦', 14);
    const diamondK = encodeCard('♦', 13);
    const diamondQ = encodeCard('♦', 12);
    const hasDiamondA = context.hand.includes(diamondA);
    const diamondCount = suitLength(context.hand, '♦');
    const hasDiamondK = context.hand.includes(diamondK);
    const hasDiamondQ = context.hand.includes(diamondQ);
    if (!diamondHasBeenLed(context) && hasDiamondA) {
      if (suit === '♦') {
        score += TASK_SCORE.OPENING_PARTNER_SHEEP_DA_DIAMOND;
        reasons.push('开局：同伴亮羊且方片未领出，首打方片示意持有♦A');
        if (card === diamondA) {
          score += TASK_SCORE.OPENING_PARTNER_SHEEP_DA_ACE;
          reasons.push('开局：合法则先兑现♦A');
        }
      }
    } else if (!hasDiamondA) {
      if (diamondCount === 2 && hasDiamondK && hasDiamondQ && suit === '♦') {
        score += TASK_SCORE.OPENING_PARTNER_SHEEP_DKQ;
        reasons.push('开局：仅持♦KQ两张，连续打方片表示无♦A、希望从方片卖货');
      } else if (suit === '♦') {
        score += TASK_SCORE.OPENING_PARTNER_SHEEP_BAD_DIAMOND;
        reasons.push('开局：同伴亮羊且自己无♦A，不主动领方片以免误解');
      }
    }
  }

  const sellTask = plan.tasks.some(
    (task) => task.kind === 'SELL_OWN_GOODS' || task.kind === 'HELP_PARTNER_SELL',
  );
  if (sellTask && suitLength(context.hand, suit) <= 2) {
    const lengths = (['♠', '♥', '♦', '♣'] as const)
      .map((entry) => [entry, suitLength(context.hand, entry)] as const)
      .filter(([, length]) => length > 0);
    const shortest = Math.min(...lengths.map(([, length]) => length));
    const goodSuits = new Set<Suit>();
    if (context.hand.includes(PIG)) goodSuits.add('♠');
    if (context.hand.includes(HEART_A)) goodSuits.add('♥');
    if (context.hand.includes(SHEEP) && !new Set(context.litCards).has(SHEEP)) goodSuits.add('♦');
    if (suitLength(context.hand, suit) === shortest && !goodSuits.has(suit)) {
      score += TASK_SCORE.OPENING_SHORT_SUIT;
      reasons.push('开局：按优先任务先打最短套，制造缺门');
    }
  }

  return score === 0
    ? { score: 0, reason: null }
    : { score, reason: reasons.join('；') };
}

function continuityBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  leading: boolean,
): { score: number; reason: string | null } {
  if (!leading || plan.lastOwnLeadSuit === null) return { score: 0, reason: null };
  if (cardSuit(card) !== plan.lastOwnLeadSuit) return { score: 0, reason: null };
  const routeTask = plan.tasks.some(
    (task) =>
      task.kind === 'SELL_OWN_GOODS' ||
      task.kind === 'HELP_PARTNER_SELL' ||
      task.kind === 'BREAK_OPP_FULL_RED' ||
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'BREAK_OPP_SLAM' ||
      task.kind === 'OWN_SLAM',
  );
  if (!routeTask) return { score: 0, reason: null };
  const length = suitLength(context.hand, plan.lastOwnLeadSuit);
  if (length <= 0) return { score: 0, reason: null };
  const sellRoute = plan.tasks.some(
    (task) => task.kind === 'SELL_OWN_GOODS' || task.kind === 'HELP_PARTNER_SELL',
  );
  if (sellRoute && length <= 2) {
    return {
      score: TASK_SCORE.CONTINUITY_SHORT,
      reason: `连续行动：继续打${plan.lastOwnLeadSuit}短套，完成卖货路线`,
    };
  }
  return {
    score: TASK_SCORE.CONTINUITY_SUIT,
    reason: `连续行动：继续领${plan.lastOwnLeadSuit}，保持任务一致`,
  };
}

function dedupe(reasons: readonly string[]): string[] {
  return [...new Set(reasons)];
}

export function evaluateCardWithTaskPlan(
  context: PlayDecisionContext,
  card: CardCode,
  plan: TaskPlan,
  leading: boolean,
): TaskCardEvaluation {
  const lit = new Set(context.litCards);
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const facts = buildFacts(context, card, leading, lit, knownPlayed);
  let score = 0;
  const reasons: string[] = [];

  plan.tasks.forEach((task, index) => {
    const bias = taskBias(task, context, plan, card, facts);
    if (bias.score === 0) return;
    const critical =
      task.kind === 'AVOID_PIG' ||
      task.kind === 'AVOID_HEARTS' ||
      task.kind === 'TRANSFORMER_MANAGEMENT';
    const weight = index === 0 || critical ? 1 : 0.25;
    score += bias.score * weight;
    if (bias.reason !== null) reasons.push(bias.reason);
  });

  const opening = openingBias(context, plan, card);
  if (opening.score !== 0) {
    score += opening.score;
    if (opening.reason !== null) reasons.push(opening.reason);
  }

  const continuity = continuityBias(context, plan, card, leading);
  if (continuity.score !== 0) {
    score += continuity.score;
    if (continuity.reason !== null) reasons.push(continuity.reason);
  }

  return {
    score,
    reasons: dedupe(reasons),
    topTaskId: plan.top?.id ?? null,
    activeTaskIds: plan.tasks.map((task) => task.id),
  };
}
