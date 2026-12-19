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
  type CardCode,
  type LightingContext,
  type LightingDecision,
  type LightingDecisionEvaluation,
  type Suit,
} from '@card-platform/pig-domain';
import type { LightingPolicyProfile, StrategyExtensionProfile } from '../strategyProfile';
import {
  GRADE_SCORE,
  LIGHTING_EXIT,
  MAX_DEFAULT_LIGHTS,
  POSTURE_WEIGHT,
} from './constants';
import { evaluateLightingPosture, type LightingPosture } from './posture';
import { analyzeHand, dynamicLightingBias } from './dynamic';
import { estimateLightingExit } from './lightingExit';
import type {
  AutoRevealEffect,
  HandSafetyProfile,
  HandStructure,
  LightGrade,
  LightingCandidate,
  LightingCandidateEvaluation,
  LightingEvaluation,
  LightingExitEstimate,
  LightingRecommendation,
  LightingRoute,
  SuitSafety,
} from './types';

const KEY_CARDS = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;
const SUITS: readonly Suit[] = ['♠', '♥', '♦', '♣'];

/** Direct-call policy overrides. Profile values are used when omitted. */
export interface LightingChoiceOptions extends Partial<LightingPolicyProfile> {}

interface Graded {
  readonly grade: LightGrade;
  readonly route: LightingRoute;
  readonly reasons: readonly string[];
  readonly policyVetoReasons?: readonly string[];
  readonly riskWarnings?: readonly string[];
  /**
   * A five-card key suit is a table convention light: it must survive the
   * normal posture gates and the multi-light combination review.
   */
  readonly mandatory?: boolean;
}

interface GateResult {
  readonly allowed: boolean;
  readonly note?: string;
}

function has(hand: readonly CardCode[], card: CardCode): boolean {
  return hand.includes(card);
}

function countSuit(hand: readonly CardCode[], suit: Suit): number {
  return hand.filter((card) => cardSuit(card) === suit).length;
}

function structureOf(hand: readonly CardCode[]): HandStructure {
  const suitLengths: Record<Suit, number> = {
    '♠': countSuit(hand, '♠'),
    '♥': countSuit(hand, '♥'),
    '♦': countSuit(hand, '♦'),
    '♣': countSuit(hand, '♣'),
  };
  return {
    suitLengths,
    hearts: suitLengths['♥'],
    diamonds: suitLengths['♦'],
    spades: suitLengths['♠'],
    clubs: suitLengths['♣'],
    hasHeartA: has(hand, HEART_A),
    hasHeartK: has(hand, encodeHeart(13)),
    hasHeartQ: has(hand, encodeHeart(12)),
    hasHeartJ: has(hand, encodeHeart(11)),
    hasDiamondA: has(hand, encodeDiamond(14)),
    hasDiamondK: has(hand, encodeDiamond(13)),
    hasDiamondQ: has(hand, encodeDiamond(12)),
    hasSpadeA: has(hand, encodeSpade(14)),
    hasSpadeK: has(hand, encodeSpade(13)),
    hasClubA: has(hand, encodeClub(14)),
    hasClubK: has(hand, encodeClub(13)),
    scoringCardsExcludingTransformer: hand.filter(
      (card) => card !== TRANSFORMER && isScoringCard(card),
    ).length,
    singleSpade: suitLengths['♠'] === 1,
  };
}

function encodeHeart(rank: number): CardCode {
  return encodeCard('♥', rank);
}
function encodeDiamond(rank: number): CardCode {
  return encodeCard('♦', rank);
}
function encodeSpade(rank: number): CardCode {
  return encodeCard('♠', rank);
}
function encodeClub(rank: number): CardCode {
  return encodeCard('♣', rank);
}

/** Non-key side cards at 10 or below; these are the cards used to shed goods. */
function protectedExits(hand: readonly CardCode[], exclude: Suit): number {
  return hand.filter(
    (card) => cardSuit(card) !== exclude && cardRank(card) <= 10,
  ).length;
}

/** A five-card suit whose three side suits are exactly 3-3-2 in some order. */
function isFiveThreeThreeTwo(s: HandStructure): boolean {
  if (s.spades !== 5) return false;
  const sideLengths = [s.hearts, s.diamonds, s.clubs].sort((left, right) => left - right);
  return sideLengths[0] === 2 && sideLengths[1] === 3 && sideLengths[2] === 3;
}

/**
 * V1.8 §8.7 five-card key-suit convention (table agreement, default OFF).
 *
 * - A five-card or longer sheep suit is always lit.
 * - A five-card or longer transformer suit is lit only without negative goods
 *   (no pig, no ♥5+ hearts). Otherwise the convention is unavailable and the
 *   ordinary route/V grading applies.
 * - A five-card or longer pig suit is lit except when our side is already in
 *   danger, or it is exactly 5-3-3-2 with fewer than four protected side exits.
 * - A five-card or longer heart suit is lit except when our side is in danger.
 *
 * "Force" promotes a weak structural grade but never downgrades an existing
 * S/A/B grade; "forbid" becomes a V (strategy veto). The convention runs before
 * the ordinary posture gates but never changes the legal set.
 */
type MandatoryRule =
  | { readonly mode: 'force'; readonly reason: string }
  | { readonly mode: 'forbid'; readonly reason: string };

function mandatoryRule(
  card: CardCode,
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
  enabled: boolean,
): MandatoryRule | null {
  if (!enabled) return null;
  const ownDanger = posture.kind === 'OWN_DANGER';

  if (card === SHEEP && s.diamonds >= 5) {
    return { mode: 'force', reason: `方块${s.diamonds}张（含羊）：五张套约定必亮` };
  }

  if (card === TRANSFORMER && s.clubs >= 5) {
    const negatives = transformerNegativeGoods(hand);
    if (negatives.length === 0) {
      return {
        mode: 'force',
        reason: `梅花${s.clubs}张（含变）且无负分困难张：五张套约定必亮`,
      };
    }
  }

  if (card === PIG && s.spades >= 5) {
    if (ownDanger) {
      return { mode: 'forbid', reason: '五张猪牌但己方分值濒危，按约定不亮' };
    }
    if (isFiveThreeThreeTwo(s) && protectedExits(hand, '♠') < 4) {
      return {
        mode: 'forbid',
        reason: '五张猪牌为5332且受保护脱手张不足4张，按约定不亮',
      };
    }
    return { mode: 'force', reason: `黑桃${s.spades}张（含猪）：五张套约定必亮` };
  }

  if (card === HEART_A && s.hearts >= 5) {
    if (ownDanger) {
      return { mode: 'forbid', reason: '五张红桃但己方分值濒危，按约定不亮' };
    }
    return { mode: 'force', reason: `红桃${s.hearts}张：五张套约定必亮` };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* L-Grade structure tables (V1.8 §8.3 ~ §8.6)                                */
/* -------------------------------------------------------------------------- */

function gradeSheepStructure(s: HandStructure): Graded {
  const rings = Number(s.hasDiamondA) + Number(s.hasDiamondK) + Number(s.hasDiamondQ);
  const length = `方块${s.diamonds}张`;

  if (s.hasDiamondA && s.hasDiamondK && s.hasDiamondQ) {
    return { grade: 'S', route: 'collectSheep', reasons: ['♦AKQJ 满控', length] };
  }
  if (s.hasDiamondA && s.hasDiamondK) {
    if (s.diamonds >= 4) {
      return { grade: 'A', route: 'collectSheep', reasons: ['♦AKJ 双顶缺Q', length] };
    }
    return {
      grade: 'B',
      route: 'collectSheep',
      reasons: ['♦AKJ 恰3张，补 B 档避免覆盖空洞', length],
    };
  }
  if (s.hasDiamondK && s.hasDiamondQ) {
    if (s.diamonds >= 5) {
      return { grade: 'A', route: 'collectSheep', reasons: ['♦KQJ 双圈缺A', length] };
    }
    return { grade: 'B', route: 'collectSheep', reasons: ['♦KQJ 短套双圈', length] };
  }
  if (s.hasDiamondA && s.hasDiamondQ) {
    return { grade: 'B', route: 'collectSheep', reasons: ['♦AQJ 缺K', length] };
  }
  if (s.diamonds >= 4 && s.diamonds <= 5 && rings >= 2) {
    return {
      grade: 'B',
      route: 'collectSheep',
      reasons: ['方块4~5张且至少两圈，综合评估', length],
    };
  }
  if (s.diamonds <= 2) {
    return {
      grade: 'V',
      route: 'none',
      reasons: ['方块≤2短套，羊无保护/无垫路'],
      policyVetoReasons: ['SHEEP_SHORT_SUIT_NO_EXIT'],
    };
  }
  if (rings <= 1) {
    if (s.diamonds <= 4) {
      return {
        grade: 'C',
        route: 'sellSheep',
        reasons: ['仅单个羊圈且方块≤4无长，通常不亮', length],
      };
    }
    return { grade: 'D', route: 'sellSheep', reasons: ['单圈羊但方块≥5，结构未命中', length] };
  }
  return { grade: 'D', route: 'none', reasons: ['未命中亮羊有利结构'] };
}

/**
 * V1.8.1 owner table rule for the sheep: with any side void or singleton, a
 * four-card (or longer) diamond suit is enough to light. Four diamonds are
 * enough because the short side suit gives a concrete "discard the sheep to
 * partner" window; five-card suits keep the stronger existing S/A grade.
 */
function gradeSheep(hand: readonly CardCode[], s: HandStructure, exit: LightingExitEstimate): Graded {
  const sideShortSuits = sideShortSuitsOf(s, '♦');
  if (
    s.diamonds >= 4 &&
    sideShortSuits.length > 0 &&
    exit.probability >= LIGHTING_EXIT.SIDE_SHORT_SELL_PROBABILITY
  ) {
    const forcedReason = `方块${s.diamonds}张含羊，旁门${sideShortSuitLabel(s, sideShortSuits)}可垫`;
    const ownerRule = '牌桌口径：单缺且被亮花色≥4张，一律强制亮';
    const base = gradeSheepStructure(s);
    if (base.grade === 'S' || base.grade === 'A') {
      return {
        ...base,
        mandatory: true,
        reasons: [forcedReason, ownerRule, ...base.reasons],
      };
    }
    return {
      grade: 'A',
      route: 'sellSheep',
      mandatory: true,
      reasons: [
        forcedReason,
        `可在我方赢墩时垫出羊，脱手概率${(exit.probability * 100).toFixed(0)}%`,
        ownerRule,
      ],
    };
  }
  /*
   * 单缺三张羊（复盘 1_1_7）：♦Jxx 本身没有 ♦A/K/Q 羊圈，通常只是 C 档
   * 投机；但旁门存在单张/缺门、且旁门有 A/K 控制（如 ♥K 单张）时，既可以
   * 领单张红桃示短门，也可以在我方赢墩/对手领红桃时把 ♦J 垫出，形成具体
   * 脱手窗口。与四张单缺羊同属“单缺可垫”口径，按强制亮处理，避免被
   * OWN_BUFFER 的 C 档闸门拦下。
   */
  if (
    s.diamonds === 3 &&
    sideShortSuits.some((suit) => s.suitLengths[suit] === 1) &&
    sideControlCount(hand, '♦') > 0 &&
    exit.probability >= 0.5
  ) {
    return {
      grade: 'A',
      route: 'sellSheep',
      mandatory: true,
      reasons: [
        `方块${s.diamonds}张含羊，旁门${sideShortSuitLabel(s, sideShortSuits)}可垫`,
        `旁门有控制张，脱手概率${(exit.probability * 100).toFixed(0)}%`,
        '牌桌口径：单缺三张羊且有旁门控制，强制亮羊',
      ],
    };
  }
  return gradeSheepStructure(s);
}

/**
 * Heart route selection (V1.8 §8.4). Route is chosen before grading so a
 * route-one V can still fall through to route two (sell ♥A). This satisfies
 * L-AC-16/G-11: "卖A可走B/C，不被路线一V吞掉".
 */
function gradeHearts(
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
  exit: LightingExitEstimate,
): Graded {
  const honours = Number(s.hasHeartK) + Number(s.hasHeartQ) + Number(s.hasHeartJ);
  const top = s.hasHeartA && honours === 3;
  const sideControls = sideControlCount(hand, '♥');

  if (top && s.hearts >= 5) {
    return {
      grade: 'S',
      route: 'collectHearts',
      reasons: ['♥AKQJ 且红桃≥5', '收红/全红主线'],
    };
  }
  if (top && s.hearts === 4) {
    return {
      grade: 'A',
      route: 'collectHearts',
      reasons: ['♥AKQJ 红桃恰4', '顶张齐全'],
    };
  }

  /*
   * V1.8.1 sell/avoid-hearts route (G-20, owner table rule). A medium
   * five/six-card heart suit with ♥A, at least three small hearts (rank ≤ 8),
   * and a side void or singleton is a concrete "dump the doubled high hearts"
   * structure:
   *
   * - three small hearts absorb the early heart tricks; the absolute lowest
   *   card (♥2) is no longer required, only three small cards;
   * - the side singleton/void (e.g. 1_1_1 ♠3) gives an opponent-winning window
   *   to discard ♥A/♥Q later.
   *
   * This is not a collect-all-red plan, so the route is `sellHearts`. The
   * owner rule makes it a forced light (`mandatory`), because the side short
   * suit plus three small hearts is the concrete shedding condition. It is
   * disabled in own danger, where doubling the red suit can amplify a loss.
   */
  const lowHeartExits = hand.filter(
    (card) =>
      cardSuit(card) === '♥' &&
      cardRank(card) <= LIGHTING_EXIT.LOW_HEART_MAX_RANK,
  ).length;
  const hasHeartTwo = has(hand, encodeHeart(2));
  const hasSideVoidOrSingleton = (['♠', '♦', '♣'] as const).some(
    (suit) => s.suitLengths[suit] <= 1,
  );
  if (
    s.hearts >= 5 &&
    s.hearts <= 6 &&
    s.hasHeartA &&
    lowHeartExits >= LIGHTING_EXIT.LOW_HEART_MIN_COUNT &&
    hasSideVoidOrSingleton &&
    posture.kind !== 'OWN_DANGER' &&
    exit.probability >= LIGHTING_EXIT.SELL_HEARTS_PROBABILITY
  ) {
    return {
      grade: 'A',
      route: 'sellHearts',
      mandatory: true,
      reasons: [
        `红桃${s.hearts}张含♥A、${lowHeartExits}张小牌${hasHeartTwo ? '且含♥2' : ''}`,
        `旁门单缺可接高红，脱手/避险概率${(exit.probability * 100).toFixed(0)}%`,
        '高红由对手承担，避免自己收进翻倍红桃',
        '牌桌口径：单缺且5~6张红桃含3张小牌，一律强制亮',
      ],
    };
  }

  /*
   * Owner table rule: with a side void/singleton, a five-card heart suit that
   * has neither three small cards (shedding route) nor ♥AKQJ (collect-red
   * route) is not lit. Example: ♥AQJ96 has only one small heart and is missing
   * ♥K, so both the shed route and the collect-all-red probability are poor.
   */
  if (
    s.hearts >= 5 &&
    s.hearts <= 6 &&
    s.hasHeartA &&
    !top &&
    hasSideVoidOrSingleton &&
    lowHeartExits < LIGHTING_EXIT.LOW_HEART_MIN_COUNT
  ) {
    return {
      grade: 'V',
      route: 'none',
      reasons: [
        `红桃${s.hearts}张含♥A，但小红桃仅${lowHeartExits}张（需≥${LIGHTING_EXIT.LOW_HEART_MIN_COUNT}）`,
        '旁门虽单缺但脱手张不理想；且非♥AKQJ，收全红概率不高',
        '牌桌口径：不亮',
      ],
      policyVetoReasons: ['HEART_NO_SHED_NO_COLLECT'],
    };
  }

  if (s.hearts >= 5 && s.hasHeartA) {
    if (honours >= 2) {
      return {
        grade: 'B',
        route: 'collectHearts',
        reasons: [`红桃≥5且K/Q/J含${honours}张`, '需旁门上手与兑现窗口'],
      };
    }
    if (honours === 1 && sideControls >= 2) {
      return {
        grade: 'B',
        route: 'collectHearts',
        reasons: [`红桃≥5且仅1张K/Q/J，但别门控制${sideControls}张`, '综合评估'],
      };
    }
    return {
      grade: 'C',
      route: 'collectHearts',
      reasons: ['红桃≥5但顶张控制不足，通常不亮'],
    };
  }

  // Route two: sell ♥A without collecting hearts.
  if (
    s.hasHeartA &&
    s.hearts <= 5 &&
    hasSideShortSuit(s) &&
    hasSideControl(hand, '♥')
  ) {
    return {
      grade: s.hearts <= 4 ? 'B' : 'C',
      route: 'sellHeartAce',
      reasons: [`卖♥A路线：红桃${s.hearts}张且旁门可脱手`, '不判断同伴是否握大红桃'],
    };
  }

  // Route one's explicit V: AKQ without J at exactly four hearts, and no route
  // two fallback exists.
  if (s.hearts === 4 && s.hasHeartA && s.hasHeartK && s.hasHeartQ && !s.hasHeartJ) {
    return {
      grade: 'V',
      route: 'collectHearts',
      reasons: ['♥AKQ缺J且红桃恰4，收红结构不成立且无卖A结构'],
      policyVetoReasons: ['HEART_AKQ_NO_J'],
    };
  }

  // Route three: single ♥A position gamble only in the opponent-danger window.
  if (s.hearts === 1 && posture.kind === 'OPP_DANGER') {
    return {
      grade: 'C',
      route: 'gambleHeartAce',
      reasons: ['单张♥A且敌方濒危，位置赌博，默认不亮'],
      riskWarnings: ['SINGLE_HIGH_CARD_FIRST_LEAD'],
    };
  }

  if (s.hearts <= 4 && (s.hasHeartK || s.hasHeartQ || s.hasHeartJ)) {
    return {
      grade: 'C',
      route: 'collectHearts',
      reasons: ['红桃≤4且顶张不全但有一定控制，通常不亮'],
    };
  }
  return {
    grade: 'V',
    route: 'none',
    reasons: ['无收红结构，也不是可控卖A'],
    policyVetoReasons: ['NO_HEART_ROUTE'],
  };
}

/**
 * Negative goods that make a lit-transformer self-drop unsafe. Zero hearts
 * (♥2~♥4) count as scoring cards for solo accounting but carry no negative
 * value, so the self-drop rule does not treat them as difficulties.
 */
function transformerNegativeGoods(hand: readonly CardCode[]): readonly CardCode[] {
  return hand.filter(
    (card) =>
      card !== TRANSFORMER &&
      (card === PIG || (cardSuit(card) === '♥' && cardRank(card) >= 5)),
  );
}

/**
 * Transformer routes (V1.8 §8.5).
 *
 * T1: self-drop solo plan; requires no difficulties and clubs <= 3.
 * T2: long club suit with a cap; may self-capture, but the ×4 risk is
 * considered manageable. It does not promise a transfer.
 */
function gradeTransformer(hand: readonly CardCode[], s: HandStructure): Graded {
  const negatives = transformerNegativeGoods(hand);
  if (negatives.length > 0) {
    /*
     * 复盘 1_1_7：五张长梅 ♣AQ1085 含变帽，旁门单缺（♥K 单张）且仅有一张
     * 负分困难张（♥K）。虽不满足 T1 的“无困难且♣≤3”，也不满足纯 T2 的
     * “无困难”，但长梅提供了具体转出路线：单缺红桃可先领出/垫牌，梅花
     * 长套的变帽只作控制而不是被迫自收。作为窄口径例外走 longTransformer
     * 并强制亮；带猪、多张负分红桃或无旁门单缺时仍按 V 否决。
     */
    const singleNegativeHeart =
      negatives.length === 1 &&
      negatives[0] !== undefined &&
      cardSuit(negatives[0]) === '♥';
    const longClubException =
      s.clubs >= 5 &&
      (s.hasClubA || s.hasClubK) &&
      hasSideControl(hand, '♣') &&
      hasSideShortSuitExcluding(s, '♣') &&
      singleNegativeHeart;
    if (longClubException) {
      return {
        grade: 'A',
        route: 'longTransformer',
        mandatory: true,
        reasons: [
          `梅花${s.clubs}张含变帽，旁门单缺且仅一张负分困难张${cardLabel(negatives[0])}`,
          '长梅与单缺旁门提供转出/脱手路线，自收×4风险可控',
          '牌桌口径：单负张长梅单缺，强制亮变',
        ],
        riskWarnings: ['SELF_CAPTURE_X4_RISK'],
      };
    }
    return {
      grade: 'V',
      route: 'none',
      reasons: [
        `持有${negatives.map((card) => cardLabel(card)).join('、')}等负分困难张`,
        '不满足亮变自己落硬条件（无困难且♣≤3），×4风险过高',
      ],
      policyVetoReasons: ['TRANSFORMER_NEGATIVE_HEART_VETO'],
      riskWarnings: ['SELF_CAPTURE_X4_RISK'],
    };
  }

  const clubCap =
    s.hasClubA || s.hasClubK || has(hand, encodeClub(12)) || has(hand, encodeClub(11));
  const sideControl = hasSideControl(hand, '♣');
  const shortSuit = hasSideShortSuitExcluding(s, '♣');
  const solo = s.scoringCardsExcludingTransformer === 0;
  const onlyZeroHearts = hand
    .filter((card) => card !== TRANSFORMER && isScoringCard(card))
    .every((card) => cardSuit(card) === '♥' && cardRank(card) <= 4);

  if (s.clubs >= 5) {
    if ((s.hasClubA || s.hasClubK) && sideControl && shortSuit) {
      return {
        grade: 'B',
        route: 'longTransformer',
        reasons: [`梅花${s.clubs}张含变帽`, '有旁门控制与短门可垫，自收×4风险可控'],
        riskWarnings: ['SELF_CAPTURE_X4_RISK'],
      };
    }
    return {
      grade: 'V',
      route: 'none',
      reasons: ['无别门控制或无短门可垫，♣10大概率自收×4'],
      policyVetoReasons: ['TRANSFORMER_NO_EXIT_PATH'],
      riskWarnings: ['SELF_CAPTURE_X4_RISK'],
    };
  }

  if (s.clubs === 4) {
    if (clubCap) {
      return {
        grade: 'C',
        route: 'longTransformer',
        reasons: ['梅花4张有变帽但脱手路径不完整，通常不亮'],
        riskWarnings: ['SELF_CAPTURE_X4_RISK'],
      };
    }
    return { grade: 'D', route: 'none', reasons: ['梅花4张无变帽，结构未命中'] };
  }

  if (s.clubs <= 1) {
    return {
      grade: 'V',
      route: 'none',
      reasons: ['单张♣10默认不亮'],
      policyVetoReasons: ['TRANSFORMER_SINGLETON'],
    };
  }

  // T1: clubs 2~3, no negative goods.
  if (solo && sideControl && shortSuit) {
    return {
      grade: 'S',
      route: 'soloTransformer',
      reasons: ['除♣10外无计分牌，梅花2~3张', '有旁门控制与脱手门，赌独拿+100'],
    };
  }
  if (solo) {
    return {
      grade: 'C',
      route: 'soloTransformer',
      reasons: ['独拿结构成立但脱手路线不完整'],
      riskWarnings: ['SELF_CAPTURE_X4_RISK'],
    };
  }
  if (onlyZeroHearts && sideControl && shortSuit) {
    return {
      grade: 'A',
      route: 'soloTransformer',
      reasons: ['接近独拿，仅含♥2~♥4零分红桃', '有垫牌路线'],
    };
  }
  if (!sideControl && !shortSuit) {
    return {
      grade: 'V',
      route: 'none',
      reasons: ['无旁门控制且无短门可垫，♣10大概率自收×4'],
      policyVetoReasons: ['TRANSFORMER_NO_EXIT_PATH'],
      riskWarnings: ['SELF_CAPTURE_X4_RISK'],
    };
  }
  return {
    grade: 'C',
    route: 'soloTransformer',
    reasons: ['无困难张且梅花≤3，但独拿/脱手条件不完整，通常不亮'],
    riskWarnings: ['SELF_CAPTURE_X4_RISK'],
  };
}

function gradePig(
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
  leadOrderPosition: 1 | 2 | 3 | 4 | null,
  exit: LightingExitEstimate,
): Graded {
  if (posture.kind === 'OWN_DANGER' && !s.singleSpade) {
    return {
      grade: 'V',
      route: 'none',
      reasons: ['己方濒危且非单张亮猪，禁自我放大（窝猪-400风险）'],
      policyVetoReasons: ['PIG_OWN_DANGER'],
    };
  }

  const controls = Number(s.hasSpadeA) + Number(s.hasSpadeK);
  const handControls = hand.filter((card) => cardRank(card) >= 13).length;
  const middle = hand.filter(
    (card) => cardSuit(card) === '♠' && cardRank(card) >= 5 && cardRank(card) <= 10,
  ).length;
  const sideProtectedExits = protectedExits(hand, '♠');
  const sideControl = hasSideControl(hand, '♠');
  const lowSideDitchCards = hand.filter(
    (card) => cardSuit(card) !== '♠' && cardRank(card) <= 10,
  ).length;
  const strongHand = handControls >= 4 || middle >= 5;

  // Clear-suit pig variants: two short side suits with A/K tempo, enough low
  // cards to ditch. The A/K in a short suit is tempo, not self-capture risk.
  const controlledShortSideSuits = (['♥', '♦', '♣'] as const).filter((suit) => {
    const suitCards = hand.filter((card) => cardSuit(card) === suit);
    return suitCards.length > 0 &&
      suitCards.length <= 2 &&
      suitCards.some((card) => cardRank(card) >= 13);
  });
  const clearSuitRoute = controlledShortSideSuits.length >= 2 && lowSideDitchCards >= 2;

  // The 5-3-3-2 exclusion is a route V and outranks the clear-suit template.
  if (isFiveThreeThreeTwo(s) && sideProtectedExits < 4) {
    return {
      grade: 'V',
      route: 'none',
      reasons: ['五张猪5-3-3-2且受保护旁门脱手张不足4张，脱手路线不足'],
      policyVetoReasons: ['PIG_SHORT_SUIT_NO_EXIT'],
    };
  }

  if (s.spades >= 6 && clearSuitRoute && !s.singleSpade) {
    return {
      grade: 'S',
      route: 'clearSuitPig',
      reasons: [
        '黑桃≥6长套护猪',
        `两门短旁门含A/K控制（${controlledShortSideSuits.join('、')}）`,
        `旁门低张${lowSideDitchCards}张可垫，先清短套再卖猪`,
      ],
    };
  }
  if (
    s.spades >= 6 &&
    controls <= 1 &&
    sideProtectedExits >= 5 &&
    middle <= 3 &&
    sideControl &&
    !s.singleSpade
  ) {
    return {
      grade: 'S',
      route: 'sellPig',
      reasons: [
        '黑桃≥6长套弱手',
        `控制${controls}、中间张${middle}`,
        '有旁门上手与保护张',
      ],
    };
  }
  if (s.spades >= 5 && handControls <= 3 && clearSuitRoute && !s.singleSpade) {
    return {
      grade: 'A',
      route: 'clearSuitPig',
      reasons: [
        '黑桃≥5，两门旁门≤2张且含A/K控制',
        `旁门低张${lowSideDitchCards}张可垫，清门后卖猪`,
      ],
    };
  }
  if (
    s.spades >= 5 &&
    controls <= 2 &&
    sideProtectedExits >= 5 &&
    middle <= 4 &&
    sideControl &&
    !s.singleSpade
  ) {
    return {
      grade: 'A',
      route: 'sellPig',
      reasons: [
        '黑桃≥5弱手',
        `控制${controls}、中间张${middle}`,
        '有旁门上手与保护张',
      ],
    };
  }
  if (s.singleSpade) {
    const warning = leadOrderPosition === 2 || leadOrderPosition === 3
      ? `单张♠Q位于第${leadOrderPosition}家，顺位降档`
      : '单张♠Q例外赌博；自收仍-200不记窝猪';
    return {
      grade: 'C',
      route: 'singlePigGamble',
      reasons: [warning, leadOrderPosition === null ? '首引者未知，不降档' : '按顺位评估'],
      riskWarnings: ['SINGLE_HIGH_CARD_FIRST_LEAD'],
    };
  }

  // A strong hand self-captures the pig too easily; this veto outranks both the
  // generic B "trap medium" branch and the side-short sell-pig route below.
  if (strongHand) {
    return {
      grade: 'V',
      route: 'none',
      reasons: ['强手（控制≥4或中间张≥5），亮猪易自收'],
      policyVetoReasons: ['PIG_STRONG_HAND'],
    };
  }

  /*
   * V1.8.1 side void/singleton sell-pig route (G-19, owner rule): a five-card
   * (or longer) pig suit with any side void or singleton is a **forced** light
   * (`mandatory`), not merely an A-grade recommendation. Five spades already
   * give the pig enough cover to wait; a side void or singleton gives a
   * concrete discard window where an opponent wins the led suit and captures
   * ♠Q.
   *
   * Example 1_1_6: ♠QT832 + ♥J975 + ♣J973 + ♦ void. Example owner hand:
   * ♠AQ743 + ♥KJ964 + ♣ void + ♦AJ5. The latter would otherwise fall into the
   * generic "trap medium" B branch and be gated out of an even window even
   * though the club void is the strongest exit. This route therefore runs
   * before the B branches, and the force also survives the multi-light
   * combination review and the product guardrail. `OWN_DANGER` and the
   * strong-hand veto still win.
   */
  const sideShortSuits = sideShortSuitsOf(s, '♠');
  if (
    s.spades >= 5 &&
    !s.singleSpade &&
    sideShortSuits.length > 0 &&
    posture.kind !== 'OWN_DANGER' &&
    exit.probability >= LIGHTING_EXIT.SIDE_SHORT_SELL_PROBABILITY
  ) {
    const shortSuitLabel = sideShortSuitLabel(s, sideShortSuits);
    return {
      grade: 'A',
      route: 'sellPig',
      mandatory: true,
      reasons: [
        `黑桃${s.spades}张含♠Q，旁门${shortSuitLabel}`,
        `可在敌方赢墩时垫出亮猪，脱手概率${(exit.probability * 100).toFixed(0)}%`,
        '五张猪有足够跟牌缓冲，旁门单缺窗口先于被迫收猪',
        '牌桌口径：单缺且被亮花色≥5张，一律强制亮',
      ],
    };
  }

  /*
   * Four-card pig hard structure: a four-spade hand only has a sell-pig route
   * when it has both (1) a concrete side singleton/void discard window and
   * (2) two spade protectors (♠A + ♠K). Without either, an average shape puts
   * ♠Q right back into our own hand; never fall through to a speculative C
   * window that lets a balanced four-card pig be lit.
   */
  if (s.spades === 4) {
    const hasSideExit = hasSideSingletonOrVoid(s, '♠');
    const hasTwoSpadeProtectors = s.hasSpadeA && s.hasSpadeK;
    if (hasSideExit && hasTwoSpadeProtectors) {
      return {
        grade: 'B',
        route: 'sellPig',
        reasons: ['黑桃4张含♠Q且有旁门单缺卖猪窗口', '猪门有♠A与♠K两张保护张'],
      };
    }
    return {
      grade: 'V',
      route: 'none',
      reasons: [
        hasSideExit
          ? '四张猪牌仅有不足两张猪门大牌保护张（需♠A与♠K）'
          : '四张猪牌无旁门缺门/单张卖猪窗口，平均牌型不宜亮猪',
      ],
      policyVetoReasons: ['PIG_NO_EXIT_PATH'],
    };
  }
  if (s.spades >= 5 && middle <= 5 && sideProtectedExits >= 4 && sideControl) {
    return { grade: 'B', route: 'sellPig', reasons: ['黑桃≥5但trap中等，提高评分不强制'] };
  }
  return { grade: 'D', route: 'none', reasons: ['未命中亮猪有利结构'] };
}

function sideControlCount(hand: readonly CardCode[], exclude: Suit): number {
  return hand.filter((card) => {
    const suit = cardSuit(card);
    return suit !== exclude && (cardRank(card) === 14 || cardRank(card) === 13);
  }).length;
}

function hasSideControl(hand: readonly CardCode[], exclude: Suit): boolean {
  return sideControlCount(hand, exclude) > 0;
}

function hasSideShortSuit(s: HandStructure): boolean {
  return (['♠', '♥', '♦', '♣'] as const).some(
    (suit) => suit !== '♥' && s.suitLengths[suit] <= 2,
  );
}

function hasSideShortSuitExcluding(s: HandStructure, exclude: Suit): boolean {
  return (['♠', '♥', '♦', '♣'] as const).some(
    (suit) => suit !== exclude && s.suitLengths[suit] <= 2,
  );
}

/** A side suit with at most one card: a concrete singleton/void exit. */
function hasSideSingletonOrVoid(s: HandStructure, exclude: Suit): boolean {
  return sideShortSuitsOf(s, exclude).length > 0;
}

/** Side suits with at most one card: concrete void/singleton exit windows. */
function sideShortSuitsOf(s: HandStructure, exclude: Suit): readonly Suit[] {
  return SUITS.filter(
    (suit) => suit !== exclude && s.suitLengths[suit] <= 1,
  );
}

/** Label side short suits as e.g. "♣缺门、♦单张". */
function sideShortSuitLabel(s: HandStructure, suits: readonly Suit[]): string {
  return suits
    .map((suit) => `${suit}${s.suitLengths[suit] === 0 ? '缺门' : '单张'}`)
    .join('、');
}

/**
 * Speculative B-grade lights need a favorable score window. V1.8 §7.2/§7.3:
 * B is "综合评估/提高评分，不强制"; C is only considered in a comeback window.
 */
function isFavorableWindow(posture: LightingPosture): boolean {
  return posture.kind === 'OWN_SURGE' || posture.kind === 'OPP_DANGER';
}

function postureAllows(
  card: CardCode,
  grade: LightGrade,
  posture: LightingPosture,
  mandatory = false,
): GateResult {
  // The five-card key-suit convention is a team agreement, not a speculative
  // posture bet, so it runs before every score-window gate.
  if (mandatory) return { allowed: true };
  if (grade === 'V') return { allowed: false, note: '策略否决' };
  if (grade === 'D') return { allowed: false, note: '低期望档' };
  if (grade === 'C' && posture.kind !== 'OWN_DANGER' && posture.kind !== 'OPP_DANGER') {
    return { allowed: false, note: 'C档仅在濒危赌博窗口考虑' };
  }
  if (grade === 'B' && posture.kind === 'OWN_SAFE') {
    return { allowed: false, note: '己方保命窗口只亮结构稳赚（S/A）' };
  }
  if (card === HEART_A && grade === 'B' && !isFavorableWindow(posture)) {
    return { allowed: false, note: '红桃B档需旁门上手与有利分数窗口' };
  }
  if (card === PIG && grade === 'B' && !isFavorableWindow(posture)) {
    return { allowed: false, note: '猪B档仅在有利分数窗口提高评分' };
  }
  if (
    card === SHEEP &&
    (posture.kind === 'OPP_SURGE' ||
      posture.kind === 'OPP_DANGER' ||
      posture.kind === 'OPP_SAFE')
  ) {
    return { allowed: false, note: '敌方冲线/濒危/保命窗口禁亮羊，避免送分' };
  }
  if (card === HEART_A && posture.kind === 'OWN_DANGER' && grade !== 'A' && grade !== 'S') {
    return { allowed: false, note: '己方濒危且无收红路线，不亮红桃' };
  }
  if (card === TRANSFORMER) {
    if (posture.kind === 'OWN_DANGER') {
      return { allowed: false, note: '己方濒危时不亮变，避免×4自我放大' };
    }
    if (grade === 'B' && !isFavorableWindow(posture)) {
      return { allowed: false, note: '变B档（长套带帽）需有利分数窗口' };
    }
  }
  return { allowed: true };
}

function recommendationFor(
  grade: LightGrade,
  allowed: boolean,
  mandatory: boolean,
): LightingRecommendation {
  if (mandatory) return 'force';
  if (!allowed) return grade === 'V' ? 'forbid' : 'not_recommended';
  if (grade === 'S' || grade === 'A' || grade === 'B') return 'recommend';
  if (grade === 'C') return 'neutral';
  return 'not_recommended';
}

function gradeFor(
  card: CardCode,
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
  fiveCardConvention: boolean,
  leadOrderPosition: 1 | 2 | 3 | 4 | null,
  exit: LightingExitEstimate,
): Graded {
  let base: Graded;
  if (card === PIG) {
    base = gradePig(hand, s, posture, leadOrderPosition, exit);
    if (s.singleSpade && (leadOrderPosition === 2 || leadOrderPosition === 3) && base.grade === 'C') {
      base = {
        ...base,
        grade: 'D',
        reasons: [...base.reasons, `第${leadOrderPosition}家顺位降档，单张♠Q赌博期望下降`],
      };
    }
  } else if (card === SHEEP) {
    base = gradeSheep(hand, s, exit);
  } else if (card === TRANSFORMER) {
    base = gradeTransformer(hand, s);
  } else {
    base = gradeHearts(hand, s, posture, exit);
  }

  const rule = mandatoryRule(card, hand, s, posture, fiveCardConvention);
  if (rule === null) return base;
  if (rule.mode === 'forbid') {
    return {
      grade: 'V',
      route: base.route,
      reasons: [rule.reason, ...base.reasons],
      policyVetoReasons: ['FIVE_CARD_CONVENTION_FORBID', ...(base.policyVetoReasons ?? [])],
      riskWarnings: base.riskWarnings,
    };
  }
  const grade: LightGrade =
    base.grade === 'V' || base.grade === 'C' || base.grade === 'D' ? 'A' : base.grade;
  const forcedRoute: LightingRoute =
    base.route === 'none'
      ? card === PIG
        ? s.spades >= 5
          ? 'sellPig'
          : 'none'
        : card === HEART_A
          ? 'collectHearts'
          : card === TRANSFORMER
            ? s.clubs >= 5
              ? 'longTransformer'
              : 'soloTransformer'
            : base.route
      : base.route;
  return {
    grade,
    route: forcedRoute,
    reasons: [rule.reason, ...base.reasons],
    mandatory: true,
    policyVetoReasons: base.policyVetoReasons,
    riskWarnings: base.riskWarnings,
  };
}

function assertHand(hand: readonly CardCode[]): void {
  if (new Set(hand).size !== hand.length) throw new Error('Hand contains duplicate cards');
  for (const card of hand) cardRank(card);
}

/* -------------------------------------------------------------------------- */
/* Auto reveal (V1.8 §9)                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Compute the auto-reveal certainty for a candidate set.
 *
 * Hidden lighting never exposes another seat's submission existence or card
 * count, so only the viewer's own candidate is admissible. Lighting three or
 * more of the four key cards guarantees a full reveal (R-24): the fourth is lit
 * by another seat or by the engine. Any smaller candidate stays `POSSIBLE`;
 * `CERTAIN_NO_AUTO` is unreachable while other submissions are hidden and is
 * therefore never emitted. Every other seat is reported as pending, and the
 * reported submission count is always the public lower bound of zero, even if a
 * caller passes unmasked status.
 */
function computeAutoReveal(
  hand: readonly CardCode[],
  candidate: readonly CardCode[],
  context: LightingContext,
): AutoRevealEffect {
  const submittedCardsByOthers = 0;
  const pendingOtherSeats = SEATS.filter((seat) => seat !== context.seat);

  if (candidate.length >= 3) {
    return {
      certainty: 'CERTAIN_AUTO',
      forcedAutoCards: KEY_CARDS.filter(
        (card) => hand.includes(card) && !candidate.includes(card),
      ),
      submittedCardsByOthers,
      pendingOtherSeats,
    };
  }
  return {
    certainty: 'POSSIBLE',
    forcedAutoCards: [],
    ci: [0, 1],
    submittedCardsByOthers,
    pendingOtherSeats,
  };
}

/* -------------------------------------------------------------------------- */
/* Hand safety (V1.8 §6.2)                                                    */
/* -------------------------------------------------------------------------- */

function clampRisk(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function buildHandSafety(hand: readonly CardCode[], s: HandStructure): HandSafetyProfile {
  const bySuit = {} as Record<Suit, SuitSafety>;
  for (const suit of SUITS) {
    const suitCards = hand.filter((card) => cardSuit(card) === suit);
    const controls = suitCards.filter((card) => cardRank(card) >= 13).length;
    const exits = suitCards.filter((card) => cardRank(card) <= 10).length;
    const middle = suitCards.filter((card) => cardRank(card) >= 7 && cardRank(card) <= 10).length;
    bySuit[suit] = {
      length: suitCards.length,
      controls,
      protectedExits: exits,
      middleCards: middle,
      selfCaptureRisk: clampRisk(suitCards.length * 6 + middle * 8 - controls * 10 - exits * 3),
    };
  }

  const middleExposure = hand.filter((card) => {
    const rank = cardRank(card);
    return rank >= 7 && rank <= 10;
  }).length;
  const negativeHearts = hand.filter(
    (card) => cardSuit(card) === '♥' && cardRank(card) >= 5,
  ).length;
  const totalExits = protectedExits(hand, '♠') + s.spades;
  const entryDeficit = Math.max(0, 2 - sideControlCount(hand, '♠'));
  const totalControls = hand.filter((card) => cardRank(card) >= 13).length;
  const controlDeficit = Math.max(0, 2 - totalControls);
  const selfCaptureRisk = clampRisk(
    middleExposure * 9 + negativeHearts * 7 + (s.spades >= 5 ? 10 : 0) - totalExits * 3,
  );

  return {
    global: {
      selfCaptureRisk,
      forcedCaptureRisk: clampRisk(totalControls * 12 + (s.spades >= 5 ? 10 : 0)),
      exitFailureRisk: clampRisk(24 - totalExits * 3 + middleExposure * 2),
      middleExposure,
      entryDeficit,
      controlDeficit,
      opponentFullRedPressure: clampRisk(s.hearts * 7 - totalControls * 4),
      varianceExposure: clampRisk(middleExposure * 6 + negativeHearts * 8 + totalControls * 4),
    },
    bySuit,
  };
}

/* -------------------------------------------------------------------------- */
/* Combination review (V1.8 §10)                                              */
/* -------------------------------------------------------------------------- */

function reviewCombination(
  candidates: readonly LightingCandidate[],
  hand: readonly CardCode[],
  s: HandStructure,
  maxRecommendedCount: number,
): { readonly selected: readonly LightingCandidate[]; readonly reasons: readonly string[] } {
  const reasons: string[] = [];
  let pool = [...candidates];
  const byCard = new Map<CardCode, LightingCandidate>();
  for (const candidate of pool) byCard.set(candidate.card, candidate);

  const drop = (card: CardCode, reason: string): void => {
    const candidate = byCard.get(card);
    if (candidate === undefined || candidate.mandatory) return;
    byCard.delete(card);
    reasons.push(reason);
  };

  if (byCard.has(PIG) && byCard.has(SHEEP)) {
    const pig = byCard.get(PIG)!;
    const sheep = byCard.get(SHEEP)!;
    if (pig.mandatory && sheep.mandatory) {
      reasons.push('猪+羊均为五张套强制亮，保留双亮');
    } else if (pig.mandatory) {
      drop(SHEEP, '五张猪强制亮：放弃非强制羊以控方差');
    } else if (sheep.mandatory) {
      drop(PIG, '五张羊强制亮：放弃非强制猪以控方差');
    } else {
      const weaker = pig.score >= sheep.score ? SHEEP : PIG;
      drop(weaker, '猪+羊默认不同亮：保留评分更高的一张以控方差');
    }
  }

  const pigTransformerSolo =
    hand.filter((card) => card !== TRANSFORMER && isScoringCard(card)).length === 0;
  if (byCard.has(PIG) && byCard.has(TRANSFORMER) && !pigTransformerSolo) {
    const pig = byCard.get(PIG)!;
    const transformer = byCard.get(TRANSFORMER)!;
    if (transformer.mandatory && pig.mandatory) {
      reasons.push('猪+变均为五张套强制亮，保留双亮');
    } else if (transformer.mandatory) {
      drop(PIG, '五张变强制亮：♣10非独拿，放弃非强制猪以避开×4');
    } else if (pig.mandatory) {
      drop(TRANSFORMER, '五张猪强制亮：♣10非独拿，非强制变让路');
    } else {
      drop(TRANSFORMER, '猪+变：♣10非独拿，保留猪、放弃变以避开×4');
    }
  }
  if (byCard.has(SHEEP) && byCard.has(TRANSFORMER) && !pigTransformerSolo) {
    const sheep = byCard.get(SHEEP)!;
    const transformer = byCard.get(TRANSFORMER)!;
    if (transformer.mandatory && sheep.mandatory) {
      reasons.push('羊+变均为五张套强制亮，保留双亮');
    } else if (transformer.mandatory) {
      drop(SHEEP, '五张变强制亮：♣10非独拿，放弃非强制羊');
    } else {
      drop(TRANSFORMER, '羊+变：♣10非独拿×4风险高，放弃变');
    }
  }
  if (byCard.has(PIG) && byCard.has(HEART_A)) {
    const pig = byCard.get(PIG)!;
    const heartA = byCard.get(HEART_A)!;
    if (heartA.mandatory && pig.mandatory) {
      reasons.push('猪+红均为五张套强制亮，保留双亮');
    } else if (heartA.mandatory) {
      drop(PIG, '五张红桃强制亮：放弃非强制猪，避免负向方差叠加');
    } else if (pig.mandatory) {
      drop(HEART_A, '五张猪强制亮：放弃非强制红桃以控方差');
    } else {
      const shortSuits = SUITS.filter((suit) => s.suitLengths[suit] <= 2).length;
      const lowExits = hand.filter((card) => cardRank(card) <= 8).length;
      if (shortSuits >= 2 && lowExits >= 2) {
        reasons.push('猪+红同亮：两门短套与低张提供两次卖出窗口');
      } else {
        drop(HEART_A, '猪+红默认不同亮：红桃翻倍会放大猪的负向方差');
      }
    }
  }

  pool = [...byCard.values()].sort(compareCandidates);
  if (pool.length > maxRecommendedCount) {
    const mandatory = pool.filter((candidate) => candidate.mandatory);
    const optional = pool.filter((candidate) => !candidate.mandatory);
    const optionalSlots = Math.max(0, maxRecommendedCount - mandatory.length);
    for (const candidate of optional.slice(optionalSlots)) {
      drop(candidate.card, `产品护栏：当前姿态最多推荐${maxRecommendedCount}张`);
    }
    pool = [...mandatory, ...optional.slice(0, optionalSlots)].sort(compareCandidates);
  }
  return { selected: pool, reasons };
}

function compareCandidates(left: LightingCandidate, right: LightingCandidate): number {
  if (left.mandatory !== right.mandatory) return left.mandatory ? -1 : 1;
  if (left.score !== right.score) return right.score - left.score;
  return left.card - right.card;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                */
/* -------------------------------------------------------------------------- */

function gradeRank(grade: LightGrade): number {
  return GRADE_SCORE[grade];
}

function highestGrade(evaluations: readonly LightingCandidateEvaluation[]): LightGrade | null {
  if (evaluations.length === 0) return null;
  return evaluations
    .map(({ grade }) => grade)
    .sort((left, right) => gradeRank(right) - gradeRank(left))[0] ?? null;
}

function toDomainEvaluation(
  evaluation: LightingEvaluation,
): LightingDecisionEvaluation {
  const selected = new Set(evaluation.selected);
  const selectedEvaluations = evaluation.candidates.filter(({ card }) => selected.has(card));
  const lGrade = highestGrade(selectedEvaluations);
  const recommendation: LightingRecommendation =
    selectedEvaluations.some(({ mandatory }) => mandatory)
      ? 'force'
      : selectedEvaluations.length > 0
        ? 'recommend'
        : evaluation.candidates.length === 0
          ? 'neutral'
          : evaluation.candidates.every(({ recommendation }) => recommendation === 'forbid')
            ? 'forbid'
            : 'not_recommended';
  return {
    heuristic: true,
    lGrade,
    recommendation,
    posture: evaluation.posture.kind,
    autoReveal: {
      certainty: evaluation.autoReveal.certainty,
      forcedAutoCards: evaluation.autoReveal.forcedAutoCards,
      ...(evaluation.autoReveal.autoRevealProbability === undefined
        ? {}
        : { autoRevealProbability: evaluation.autoReveal.autoRevealProbability }),
      ...(evaluation.autoReveal.ci === undefined ? {} : { ci: evaluation.autoReveal.ci }),
    },
    effectiveCards: evaluation.effectiveSelected,
    maxRecommendedCount: evaluation.maxRecommendedCount,
    leaderUnknown: evaluation.leaderUnknown,
    candidates: evaluation.candidates.map((candidate) => ({
      card: candidate.card,
      grade: candidate.grade,
      route: candidate.route,
      recommendation: candidate.recommendation,
      reasons: candidate.reasons,
      policyVetoReasons: candidate.policyVetoReasons,
      riskWarnings: candidate.riskWarnings,
    })),
    riskWarnings: evaluation.riskWarnings,
    degradedMode: evaluation.degradedMode,
  };
}

/**
 * V1.8 lighting decision.
 *
 * The returned `cards` are only the policy recommendation. Hard-rule legality
 * remains with the rule engine, and `evaluation` carries the structured
 * L-Grade/auto-reveal/warning detail for UI and replays.
 */
export function evaluateLightingV15(
  hand: readonly CardCode[],
  context: LightingContext,
  extension: StrategyExtensionProfile | null = null,
  options: LightingChoiceOptions = {},
): LightingEvaluation {
  assertHand(hand);
  const posture = evaluateLightingPosture(context.teamScores, context.seat, context.dealNumber);
  const structure = structureOf(hand);
  const dynamicFeatures = analyzeHand({
    seat: context.seat,
    hand,
    legalCards: hand,
    currentTrick: [],
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [],
    redDoubled: false,
  });

  const fiveCardConvention =
    options.fiveCardConvention ??
    extension?.lightingPolicy?.fiveCardConvention ??
    false;
  const maxRecommendedCount =
    options.maxRecommendedCount ??
    extension?.lightingPolicy?.maxRecommendedCount ??
    (posture.kind === 'OWN_DANGER' ? 3 : MAX_DEFAULT_LIGHTS);
  const firstLeader = context.firstLeader ?? null;
  const leadOrderPosition = context.leadOrderPosition ?? null;
  /*
   * Missing optional context fields mean "not publicly known", not "known to
   * be null". Direct callers often omit both; treat that as the uniform prior
   * instead of silently downgrading (or upgrading) the single-♠Q gamble.
   */
  const leaderUnknown = firstLeader === null && leadOrderPosition === null;

  const evaluations: LightingCandidateEvaluation[] = [];
  const pool: LightingCandidate[] = [];
  const notes: string[] = [];

  for (const card of KEY_CARDS) {
    if (!has(hand, card)) continue;
    const exit = estimateLightingExit(hand, card, structure);
    const graded = gradeFor(
      card,
      hand,
      structure,
      posture,
      fiveCardConvention,
      leadOrderPosition,
      exit,
    );
    const gate = postureAllows(card, graded.grade, posture, graded.mandatory);
    const recommendation = recommendationFor(graded.grade, gate.allowed, graded.mandatory === true);
    const candidateSet = [card];
    const autoReveal = computeAutoReveal(hand, candidateSet, context);
    const effectiveSet = [...candidateSet, ...autoReveal.forcedAutoCards];
    const riskWarnings = [...(graded.riskWarnings ?? [])];
    const policyVetoReasons = [
      ...(graded.policyVetoReasons ?? []),
      ...(gradeIsGated(graded.grade, gate) ? [`POSTURE_GATE_${posture.kind}`] : []),
    ];

    const extensionBias = extension?.lightingBias[card] ?? 0;
    const dynamicBias = dynamicLightingBias(card, dynamicFeatures);
    const score =
      GRADE_SCORE[graded.grade] * POSTURE_WEIGHT[posture.kind] +
      extensionBias * 0.5 +
      dynamicBias +
      (graded.mandatory === true ? 0.5 : 0);

    const reasons = [
      `档位${graded.grade}`,
      `路线${graded.route}`,
      ...graded.reasons,
      /*
       * Keep the shedding detail on the two cards whose routing consumes it.
       * Collect-hearts candidates would otherwise show unrelated exit windows,
       * and the sheep/transformer estimates are explanatory only.
       */
      ...(card === PIG || (card === HEART_A && graded.route !== 'collectHearts')
        ? exit.reasons
        : []),
      ...(graded.mandatory === true ? ['五张套约定：强制亮牌'] : []),
      ...(policyVetoReasons.length > 0 ? [`否决码：${policyVetoReasons.join('、')}`] : []),
      `姿态${posture.kind}`,
      ...(extensionBias > 0 ? [`扩展偏好+${extensionBias}`] : []),
      ...(dynamicBias !== 0
        ? [`动态结构${dynamicBias > 0 ? '+' : ''}${dynamicBias.toFixed(1)}`]
        : []),
    ];

    const evaluation: LightingCandidateEvaluation = {
      card,
      grade: graded.grade,
      route: graded.route,
      score,
      mandatory: graded.mandatory === true,
      recommendation,
      heuristic: true,
      reasons,
      policyVetoReasons,
      riskWarnings,
      effectiveSet,
      autoReveal,
      exit,
    };
    evaluations.push(evaluation);

    if (gate.allowed && recommendation !== 'forbid') {
      pool.push(evaluation);
    } else {
      notes.push(
        `${card} ${graded.grade}：${graded.reasons.join('；')}；不亮（${gate.note ?? '策略闸门'}）`,
      );
    }
  }

  const reviewed = reviewCombination(pool, hand, structure, maxRecommendedCount);
  const selected = reviewed.selected;
  const selectedCards = selected.map(({ card }) => card);
  const finalAutoReveal = computeAutoReveal(hand, selectedCards, context);
  const effectiveSelected = [...selectedCards, ...finalAutoReveal.forcedAutoCards];
  const handSafety = buildHandSafety(hand, structure);
  const riskWarnings = [...new Set(evaluations.flatMap(({ riskWarnings: warnings }) => warnings))];
  const forcedCombinationNotes: string[] = [];
  if (finalAutoReveal.forcedAutoCards.length > 0) {
    if (
      finalAutoReveal.forcedAutoCards.includes(TRANSFORMER) &&
      !selectedCards.includes(TRANSFORMER)
    ) {
      riskWarnings.push('SELF_CAPTURE_X4_RISK');
      forcedCombinationNotes.push('全亮将自动补亮♣10，需按×4风险复核有效亮牌组合');
    }
    if (
      finalAutoReveal.forcedAutoCards.includes(PIG) &&
      selectedCards.includes(SHEEP)
    ) {
      forcedCombinationNotes.push('全亮将自动补亮♠Q：猪+羊组合需按对手分别收下复核');
    }
    if (
      finalAutoReveal.forcedAutoCards.includes(PIG) &&
      !selectedCards.includes(PIG)
    ) {
      forcedCombinationNotes.push('全亮将自动补亮♠Q：窝猪-400风险需计入有效亮牌集');
    }
  }

  const reasons = [
    `V1.8.1 亮牌：姿态=${posture.kind}，己方=${posture.ownScore}，敌方=${posture.opponentScore}${posture.lateDeal ? '，逼近20副' : ''}，五张套约定=${fiveCardConvention ? '开' : '关'}`,
    ...evaluations.map(
      ({ card, grade, route, reasons: detail }) =>
        `${cardLabel(card)} ${grade}/${route}: ${detail.join('；')}`,
    ),
    ...notes,
    ...reviewed.reasons,
    `自动亮：${finalAutoReveal.certainty}${
      finalAutoReveal.forcedAutoCards.length > 0
        ? `，强制补亮${finalAutoReveal.forcedAutoCards.map(cardLabel).join('、')}`
        : ''
    }${finalAutoReveal.certainty === 'POSSIBLE' ? '，待概率服务混合自动亮世界（不虚构点估计）' : ''}`,
    ...forcedCombinationNotes,
    selected.length === 0
      ? '结论：不亮'
      : `结论：亮 ${selectedCards.map(cardLabel).join('、')}`,
    '参数版本：V1.8.1-heuristic（L-Grade + 脱手概率启发式，未校准 ΔUtility）',
  ];

  return {
    candidates: evaluations,
    selected: selectedCards,
    reasons,
    posture,
    fiveCardConvention,
    maxRecommendedCount,
    leaderUnknown,
    heuristic: true,
    degradedMode: 'NO_UTILITY',
    autoReveal: finalAutoReveal,
    effectiveSelected,
    handSafety,
    riskWarnings,
  };
}

function gradeIsGated(grade: LightGrade, gate: GateResult): boolean {
  return !gate.allowed && grade !== 'V' && grade !== 'D';
}

export function chooseLightingV15(
  hand: readonly CardCode[],
  context: LightingContext,
  extension: StrategyExtensionProfile | null = null,
  options: LightingChoiceOptions = {},
): LightingDecision {
  const evaluation = evaluateLightingV15(hand, context, extension, options);
  return {
    cards: evaluation.selected,
    reasons: evaluation.reasons,
    evaluation: toDomainEvaluation(evaluation),
  };
}
