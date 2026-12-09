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
  type LightingContext,
  type LightingDecision,
  type Suit,
} from '@card-platform/pig-domain';
import type { StrategyExtensionProfile } from '../strategyProfile';
import {
  GRADE_SCORE,
  MAX_DEFAULT_LIGHTS,
  POSTURE_WEIGHT,
} from './constants';
import { evaluateLightingPosture, type LightingPosture } from './posture';
import { analyzeHand, dynamicLightingBias } from './dynamic';
import type { HandStructure, LightGrade, LightingCandidate } from './types';

const KEY_CARDS = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;

interface Graded {
  readonly grade: LightGrade;
  readonly reasons: readonly string[];
  /**
   * A five-card key suit is a hard convention light: it must survive the
   * normal posture gates and the multi-light combination review.
   */
  readonly mandatory?: boolean;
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
 * V1.5.1-lite five-card key-suit conventions (2026-12-08):
 *
 * - A five-card or longer sheep suit is always lit.
 * - A five-card or longer transformer suit is lit when the hand has no
 *   negative goods (no pig, no ♥5+ hearts); otherwise the self-drop hard
 *   condition is unavailable and the transformer is a strategy veto.
 * - A five-card or longer pig suit is lit except when our side is already in
 *   danger, or it is exactly 5-3-3-2 with fewer than four protected side exits.
 * - A five-card or longer heart suit is lit except when our side is in danger.
 *
 * "Force" elevates a weak structural grade but never downgrades an existing
 * S/A/B grade; "forbid" becomes a V (strategy veto). The convention is applied
 * before the generic posture gates.
 */
type MandatoryRule =
  | { readonly mode: 'force'; readonly reason: string }
  | { readonly mode: 'forbid'; readonly reason: string };

function mandatoryRule(
  card: CardCode,
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
): MandatoryRule | null {
  const ownDanger = posture.kind === 'OWN_DANGER';

  if (card === SHEEP && s.diamonds >= 5) {
    return { mode: 'force', reason: `方块${s.diamonds}张（含羊）：五张套约定必亮` };
  }

  if (card === TRANSFORMER && s.clubs >= 5) {
    /*
     * The five-card transformer convention only overrides the normal gates
     * when the hand has no negative goods. The hard self-drop condition is
     * "no pig/negative hearts, clubs <= 3"; a five-card club suit can never
     * satisfy the club-length half, so forcing the light with a pig or ♥A in
     * hand would invite a ×4 self-capture on an already negative pile.
     */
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

function gradeSheep(s: HandStructure): Graded {
  const rings = Number(s.hasDiamondA) + Number(s.hasDiamondK) + Number(s.hasDiamondQ);
  const reasons: string[] = [];
  if (s.diamonds >= 4 && s.hasDiamondA && s.hasDiamondK && s.hasDiamondQ) {
    return { grade: 'S', reasons: ['♦AKQJ 满控', `方块${s.diamonds}张`] };
  }
  if (s.diamonds >= 4 && s.hasDiamondA && s.hasDiamondK && !s.hasDiamondQ) {
    return { grade: 'A', reasons: ['♦AKJ 双顶缺Q', `方块${s.diamonds}张`] };
  }
  if (s.diamonds >= 5 && !s.hasDiamondA && s.hasDiamondK && s.hasDiamondQ) {
    return { grade: 'A', reasons: ['♦KQJ 双圈缺A', `方块${s.diamonds}张`] };
  }
  if (s.hasDiamondA && s.hasDiamondQ && !s.hasDiamondK) {
    return { grade: 'B', reasons: ['♦AQJ 缺K双圈'] };
  }
  if (!s.hasDiamondA && s.hasDiamondK && s.hasDiamondQ && s.diamonds <= 4) {
    return { grade: 'B', reasons: ['♦KQJ 短套双圈'] };
  }
  if (s.diamonds >= 4 && s.diamonds <= 5 && rings >= 2) {
    return { grade: 'B', reasons: ['方块4~5张且至少两圈'] };
  }
  if (s.diamonds <= 2) {
    return { grade: 'V', reasons: ['方块≤2短套，羊无保护/无垫路'] };
  }
  if (rings <= 1) {
    return { grade: 'C', reasons: ['仅单圈或无圈且无长套'] };
  }
  if (rings >= 2) {
    return { grade: 'B', reasons: ['方块有双圈但长度/结构一般'] };
  }
  return { grade: 'D', reasons: ['未命中亮羊有利结构'] };
}

function gradeHearts(
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
): Graded {
  const top = s.hasHeartA && s.hasHeartK && s.hasHeartQ && s.hasHeartJ;
  if (top && s.hearts >= 5) {
    return { grade: 'S', reasons: ['♥AKQJ 且红桃≥5', '收红/全红主线'] };
  }
  if (top && s.hearts === 4) {
    return { grade: 'A', reasons: ['♥AKQJ 红桃恰4', '顶张齐全'] };
  }
  if (s.hearts >= 5 && s.hasHeartA && s.hasHeartK && (s.hasHeartQ || s.hasHeartJ)) {
    return { grade: 'B', reasons: ['红桃≥5且AK+Q/J，接近收红结构'] };
  }
  if (s.hearts >= 5 && s.hasHeartA && s.hasHeartK) {
    return { grade: 'B', reasons: ['红桃≥5且AK控制中等'] };
  }
  if (s.hearts >= 5) {
    return { grade: 'C', reasons: ['红桃≥5但顶张不全'] };
  }
  if (s.hearts === 4 && s.hasHeartA && s.hasHeartK && s.hasHeartQ && !s.hasHeartJ) {
    return { grade: 'V', reasons: ['♥AKQ缺J且红桃恰4，收红结构不成立'] };
  }

  // Route 2: sell ♥A without collecting hearts. Short hearts and a side exit.
  if (s.hasHeartA && s.hearts <= 5 && hasSideShortSuit(s) && hasSideControl(hand, '♥')) {
    const grade: LightGrade = s.hearts <= 4 ? 'B' : 'C';
    return {
      grade,
      reasons: [`卖♥A路线：红桃${s.hearts}张且旁门可脱手`],
    };
  }

  // Route 3: single ♥A position gamble, only in the opponent-danger window.
  if (s.hearts === 1 && posture.kind === 'OPP_DANGER') {
    return { grade: 'C', reasons: ['单张♥A且敌方濒危，位置赌博'] };
  }

  if (s.hearts <= 4 && (s.hasHeartA || s.hasHeartK)) {
    return { grade: 'C', reasons: ['红桃≤4且有一定顶张控制'] };
  }
  if (!s.hasHeartA && !s.hasHeartK && !s.hasHeartQ && !s.hasHeartJ) {
    return { grade: 'V', reasons: ['无收红结构'] };
  }
  return { grade: 'D', reasons: ['未命中亮红有利结构'] };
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

function gradeTransformer(hand: readonly CardCode[], s: HandStructure): Graded {
  const negatives = transformerNegativeGoods(hand);
  /*
   * Transfer-only light route (2026-12-10 feedback on deal 1_4_3).
   *
   * A hand with no A/K/Q/J anywhere can never be forced to win a trick: every
   * card is below the table's controls. If it also has a singleton (or void)
   * side suit, the first trick in that suit creates a permanent void, and the
   * transformer can be shed onto whichever opponent wins that suit. Lighting
   * is then a donation route, not a self-capture bet: the ×4 only lands on the
   * opponent who takes ♣10. Low hearts (♥5~♥8) are not treated as blockers
   * here because they cannot force us onto the lead and are exactly the kind
   * of card we can keep feeding to partner/opponents later.
   *
   * This must not be confused with the self-drop hard condition: it requires
   * no pig, no honours and a concrete singleton/void exit. Hands that carry
   * the pig or any honour still fall through to the original veto.
   */
  const noHonours = hand.every((card) => cardRank(card) < 11);
  const onlyLowHeartNegatives = negatives.every(
    (card) => cardSuit(card) === '♥' && cardRank(card) <= 8,
  );
  const singletonSideSuit = (['♠', '♥', '♦'] as const).some(
    (suit) => s.suitLengths[suit] <= 1,
  );
  if (
    noHonours &&
    !negatives.includes(PIG) &&
    onlyLowHeartNegatives &&
    singletonSideSuit &&
    s.clubs >= 2 &&
    s.clubs <= 4
  ) {
    return {
      grade: 'S',
      reasons: [
        '无任何A/K/Q/J顶张，不会被逼赢墩',
        '单张/缺门旁门可把♣10转给赢墩的敌方，亮变只走转出路线',
      ],
    };
  }
  const clubTop = s.hasClubA || s.hasClubK || has(hand, encodeClub(12)) || has(hand, encodeClub(11));
  /*
   * Low-negative four/five-card club route (2026-12-10 feedback on deal 1_3_2).
   *
   * North holds ♠27 ♥458 ♦378Q ♣56 10 Q. The old veto treated ♥5/♥8 as
   * "negative difficulties" and refused the light, but they are only −10 each:
   * even a worst-case self-capture is (−20)×4 = −80. With no A/K anywhere,
   * North cannot be forced to win an early trick; the doubleton spade becomes
   * a void after two spade rounds; and a four-card club suit headed by ♣Q gives
   * a real transfer route. Lighting turns an opponent capture into ×4 on their
   * pile and a partner capture into ×4 on a pile that can already hold the lit
   * sheep. Waiting for a spotless no-negative hand gives up that amplification.
   */
  const noAceOrKing = hand.every((card) => cardRank(card) < 13);
  const lowHeartNegatives = negatives.every(
    (card) => cardSuit(card) === '♥' && cardRank(card) <= 10,
  );
  const shortSideSuit = (['♠', '♥', '♦'] as const).some(
    (suit) => s.suitLengths[suit] <= 2,
  );
  if (
    negatives.length > 0 &&
    !negatives.includes(PIG) &&
    noAceOrKing &&
    lowHeartNegatives &&
    negatives.length <= 3 &&
    shortSideSuit &&
    s.clubs >= 4 &&
    s.clubs <= 5 &&
    clubTop
  ) {
    return {
      grade: 'S',
      reasons: [
        '无A/K顶张，不会被逼赢墩',
        `仅${negatives.length}张低分红桃，最坏自收×4可控`,
        '梅花4~5张含变帽，♣10可经短旁门转给赢墩方放大',
      ],
    };
  }
  if (negatives.length > 0) {
    /*
     * The original self-drop rule is explicit: light + self-drop requires no
     * difficulties and clubs <= 3. A hand that still carries the pig or
     * negative hearts cannot use that route, and speculating on a ×4
     * transformer with an already negative pile is exactly the tail risk the
     * rule forbids. Keep it unlit even in an otherwise favourable window.
     */
    return {
      grade: 'V',
      reasons: [
        `持有${negatives.map((card) => cardLabel(card)).join('、')}等负分困难张`,
        '不满足亮变自己落硬条件（无困难且♣≤3），×4风险过高',
      ],
    };
  }

  const sideControl = hasSideControl(hand, '♣');
  const shortSuit = hasSideShortSuitExcluding(s, '♣');
  const solo = s.scoringCardsExcludingTransformer === 0;
  const onlyZeroHearts = hand
    .filter((card) => card !== TRANSFORMER && isScoringCard(card))
    .every((card) => cardSuit(card) === '♥' && cardRank(card) <= 4);

  if (solo && s.clubs >= 2 && s.clubs <= 3 && sideControl && shortSuit) {
    return { grade: 'S', reasons: ['除♣10外无计分牌，梅花2~3张', '有旁门控制与脱手门'] };
  }
  if (solo) {
    return { grade: 'C', reasons: ['独拿结构成立但脱手路线不完整'] };
  }
  if (onlyZeroHearts && shortSuit && sideControl) {
    return { grade: 'A', reasons: ['接近独拿，仅含♥2~♥4零分红桃', '有垫牌路线'] };
  }
  if (s.clubs >= 5 && (s.hasClubA || s.hasClubK) && sideControl && shortSuit) {
    return { grade: 'B', reasons: ['带负分但梅花≥5且有变帽', '有旁门控制与短门可垫'] };
  }
  if (s.clubs <= 1) {
    return { grade: 'V', reasons: ['单张♣10默认不亮'] };
  }
  if (s.clubs <= 3 && !clubTop) {
    return { grade: 'V', reasons: ['带负分且梅花≤3无变帽，自收×4风险高'] };
  }
  if (!sideControl && !shortSuit) {
    return { grade: 'V', reasons: ['无旁门控制且无短门可垫，♣10大概率自收×4'] };
  }
  if (s.clubs === 4 && clubTop) {
    return { grade: 'C', reasons: ['梅花4张有变帽但脱手路径不完整'] };
  }
  return { grade: 'D', reasons: ['未命中亮变有利结构'] };
}

function gradePig(
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
): Graded {
  if (
    (posture.kind === 'OWN_DANGER' || posture.kind === 'OWN_BUFFER') &&
    !s.singleSpade
  ) {
    return { grade: 'V', reasons: ['己方濒危/缓冲且非单张亮猪，禁自我放大'] };
  }
  const controls = Number(s.hasSpadeA) + Number(s.hasSpadeK);
  const handControls = hand.filter((card) => cardRank(card) >= 13).length;
  const middle = hand.filter(
    (card) => cardSuit(card) === '♠' && cardRank(card) >= 5 && cardRank(card) <= 10,
  ).length;
  const sideProtectedExits = protectedExits(hand, '♠');
  const sideControl = hasSideControl(hand, '♠');
  const sideShort = hasSideShortSuitExcluding(s, '♠');

  /*
   * Long-spade workbench with two short, controlled minor suits.
   *
   * Typical shape: six spades including the pig, plus ♣AK and ♦A in two-card
   * suits and enough low side cards to ditch. The simple long-suit
   * template above requires five low protected exits, which incorrectly vetoes
   * this hand. Here the side controls are not exits but tempo: cash them,
   * empty the two-card suits, then use the resulting voids to shed the pig (or
   * ♥Q) when partner leads those suits back. We therefore grade the light S
   * even in an even score window, because the route is structural rather than
   * a speculative "trap" bet.
   */
  const controlledShortMinors = (['♣', '♦'] as const).filter((suit) => {
    const suitCards = hand.filter((card) => cardSuit(card) === suit);
    return suitCards.length > 0 &&
      suitCards.length <= 2 &&
      suitCards.some((card) => cardRank(card) >= 13);
  });
  const lowSideDitchCards = hand.filter(
    (card) => cardSuit(card) !== '♠' && cardRank(card) <= 10,
  ).length;
  if (
    s.spades >= 6 &&
    controls <= 2 &&
    controlledShortMinors.length >= 2 &&
    lowSideDitchCards >= 2 &&
    sideControl &&
    !s.singleSpade
  ) {
    return {
      grade: 'S',
      reasons: [
        '黑桃≥6长套护猪',
        `两门短套含A/K控制（${controlledShortMinors.join('、')}）`,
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
    return { grade: 'S', reasons: ['黑桃≥6长套弱手', `控制${controls}、中间张${middle}`, '有旁门上手与保护张'] };
  }

  /*
   * Five-spade pig with two controlled two-card side suits.
   *
   * Typical shape: ♠QT532 + ♥K7 + ♦AJ + ♣A982. The hand cannot use the
   * six-spade S template, and its low protected-exit count misses the
   * classic A template, yet it has a concrete sell route: cash the side
   * controls, empty the two short suits to create voids, then ditch the pig.
   * Grading it A lets a structural route light in an even score window while
   * still leaving ordinary B-grade pigs behind the favorable-window gate.
   */
  const controlledShortSideSuits = (['♥', '♦', '♣'] as const).filter((suit) => {
    const suitCards = hand.filter((card) => cardSuit(card) === suit);
    return suitCards.length > 0 &&
      suitCards.length <= 2 &&
      suitCards.some((card) => cardRank(card) >= 13);
  });
  if (
    s.spades >= 5 &&
    controls <= 2 &&
    handControls <= 3 &&
    controlledShortSideSuits.length >= 2 &&
    lowSideDitchCards >= 2 &&
    sideControl &&
    !s.singleSpade
  ) {
    return {
      grade: 'A',
      reasons: [
        '黑桃≥5，两门旁门≤2张且均含A/K控制',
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
    return { grade: 'A', reasons: ['黑桃≥5弱手', `控制${controls}、中间张${middle}`, '有旁门上手与保护张'] };
  }
  if (s.spades === 4 && sideShort && (s.hasSpadeA || s.hasSpadeK || sideControl)) {
    return { grade: 'B', reasons: ['黑桃4张含♠Q且有单缺门', '猪门有A/K级保护或别门强控'] };
  }
  if (s.spades >= 5 && middle <= 5 && sideProtectedExits >= 4 && sideControl) {
    return { grade: 'B', reasons: ['黑桃≥5但trap中等'] };
  }
  if (s.singleSpade) {
    return { grade: 'C', reasons: ['单张♠Q例外赌博；自收仍-200不记窝猪'] };
  }
  if (s.spades === 4 && !s.hasSpadeA && !s.hasSpadeK && !sideControl) {
    return { grade: 'V', reasons: ['无保护四张亮猪且无别门强控'] };
  }
  if (handControls >= 4 || middle >= 5) {
    return { grade: 'V', reasons: ['强手（控制≥4或中间张≥5），亮猪易自收'] };
  }
  if (middle >= 5 && sideProtectedExits < 5) {
    return { grade: 'V', reasons: ['trap_risk高：中间张多且脱手不足'] };
  }
  if (s.spades === 4) {
    return { grade: 'C', reasons: ['黑桃4张但保护不足、trap偏高'] };
  }
  return { grade: 'D', reasons: ['未命中亮猪有利结构'] };
}

function hasSideControl(hand: readonly CardCode[], exclude: Suit): boolean {
  return hand.some((card) => {
    const suit = cardSuit(card);
    return suit !== exclude && (cardRank(card) === 14 || cardRank(card) === 13);
  });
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

/**
 * Speculative B-grade lights need a favorable score window. V1.5.1 §7.2 and
 * §7.4 describe B as "综合评估/提高评分，不强制"，not an unconditional light.
 *
 * Phase 1 A/B showed that lighting B-grade hearts or pigs at even scores
 * amplified the table-wide negative variance: both teams end up doubling red
 * hearts or the pig without a compensating structural edge. The 2026-12-06
 * tuning run moved B-grade heart/pig lights behind this gate and cut bankrupt
 * rounds from 17 to 1 over the 100-seed fixture.
 */
function isFavorableWindow(posture: LightingPosture): boolean {
  // OWN_SAFE deliberately stays out: the later generic gate only allows
  // structurally safe S/A lights in that window.
  return posture.kind === 'OWN_SURGE' || posture.kind === 'OPP_DANGER';
}

function postureAllows(
  card: CardCode,
  grade: LightGrade,
  posture: LightingPosture,
  mandatory = false,
): { readonly allowed: boolean; readonly note?: string } {
  // The five-card key-suit convention is a team agreement, not a speculative
  // posture bet, so it runs before every score-window gate.
  if (mandatory) return { allowed: true };
  if (grade === 'V') return { allowed: false, note: '策略否决' };
  if (grade === 'D') return { allowed: false, note: '低期望档' };
  if (card === HEART_A && grade === 'B' && !isFavorableWindow(posture)) {
    return { allowed: false, note: '红桃B档需旁门上手与有利分数窗口' };
  }
  if (card === PIG && grade === 'B' && !isFavorableWindow(posture)) {
    return { allowed: false, note: '猪B档仅在有利分数窗口提高评分' };
  }

  const noGift = posture.kind === 'OPP_SURGE' || posture.kind === 'OPP_BUFFER' || posture.kind === 'OPP_SAFE';
  if (card === SHEEP && noGift) {
    return { allowed: false, note: '敌方冲线/保命窗口禁亮羊，避免送分' };
  }
  if (
    card === TRANSFORMER &&
    grade !== 'S' &&
    posture.kind !== 'OWN_SURGE' &&
    posture.kind !== 'OWN_SAFE'
  ) {
    return { allowed: false, note: '变牌高变×4：仅独拿S档或己方安全/冲线窗口考虑' };
  }
  if (grade === 'C' && posture.kind !== 'OWN_DANGER' && posture.kind !== 'OPP_DANGER') {
    return { allowed: false, note: 'C档仅在濒危赌博窗口考虑' };
  }
  if (grade === 'B' && posture.kind === 'OWN_SAFE') {
    return { allowed: false, note: '己方保命窗口只亮结构稳赚（S/A）' };
  }
  return { allowed: true };
}

function gradeFor(
  card: CardCode,
  hand: readonly CardCode[],
  s: HandStructure,
  posture: LightingPosture,
): Graded {
  const base = card === PIG
    ? gradePig(hand, s, posture)
    : card === SHEEP
      ? gradeSheep(s)
      : card === TRANSFORMER
        ? gradeTransformer(hand, s)
        : gradeHearts(hand, s, posture);
  const rule = mandatoryRule(card, hand, s, posture);
  if (rule === null) return base;
  if (rule.mode === 'forbid') {
    return { grade: 'V', reasons: [rule.reason, ...base.reasons] };
  }
  const grade: LightGrade =
    base.grade === 'V' || base.grade === 'C' || base.grade === 'D' ? 'A' : base.grade;
  return {
    grade,
    reasons: [rule.reason, ...base.reasons],
    mandatory: true,
  };
}

function assertHand(hand: readonly CardCode[]): void {
  if (new Set(hand).size !== hand.length) throw new Error('Hand contains duplicate cards');
  for (const card of hand) cardRank(card);
}

function reviewCombination(
  candidates: readonly LightingCandidate[],
  hand: readonly CardCode[],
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
    } else {
      drop(HEART_A, '猪+红默认不同亮：红桃翻倍会放大猪的负向方差');
    }
  }

  pool = [...byCard.values()].sort(compareCandidates);
  if (pool.length > MAX_DEFAULT_LIGHTS) {
    const mandatory = pool.filter((candidate) => candidate.mandatory);
    const optional = pool.filter((candidate) => !candidate.mandatory);
    const optionalSlots = Math.max(0, MAX_DEFAULT_LIGHTS - mandatory.length);
    for (const candidate of optional.slice(optionalSlots)) {
      drop(candidate.card, `产品护栏：常规最多亮${MAX_DEFAULT_LIGHTS}张`);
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

/**
 * V1.5-lite lighting decision. Requires a public LightingContext; the session
 * wrapper falls back to baseline when it is missing or when this throws.
 */
export function chooseLightingV15(
  hand: readonly CardCode[],
  context: LightingContext,
  extension: StrategyExtensionProfile | null = null,
): LightingDecision {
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
  const candidates: LightingCandidate[] = [];
  const notes: string[] = [];

  for (const card of KEY_CARDS) {
    if (!has(hand, card)) continue;
    const graded = gradeFor(card, hand, structure, posture);
    const gate = postureAllows(card, graded.grade, posture, graded.mandatory);
    if (!gate.allowed) {
      notes.push(
        `${card} ${graded.grade}：${graded.reasons.join('；')}；不亮（${gate.note ?? '阈值不允许'}）`,
      );
      continue;
    }
    const extensionBias = extension?.lightingBias[card] ?? 0;
    const dynamicBias = dynamicLightingBias(card, dynamicFeatures);
    const score =
      GRADE_SCORE[graded.grade] * POSTURE_WEIGHT[posture.kind] +
      extensionBias * 0.5 +
      dynamicBias;
    candidates.push({
      card,
      grade: graded.grade,
      score,
      mandatory: graded.mandatory === true,
      reasons: [
        `档位${graded.grade}`,
        ...graded.reasons,
        ...(graded.mandatory === true ? ['五张套约定：强制亮牌'] : []),
        `姿态${posture.kind}`,
        ...(extensionBias > 0 ? [`扩展偏好+${extensionBias}`] : []),
        ...(dynamicBias !== 0
          ? [`动态结构${dynamicBias > 0 ? '+' : ''}${dynamicBias.toFixed(1)}`]
          : []),
      ],
    });
  }

  const reviewed = reviewCombination(candidates, hand);
  const selected = reviewed.selected;
  const reasons = [
    `V1.5-lite 亮牌：姿态=${posture.kind}，己方=${posture.ownScore}，敌方=${posture.opponentScore}${posture.lateDeal ? '，逼近20副' : ''}`,
    ...candidates.map(
      (candidate) => `${candidate.card} ${candidate.grade}: ${candidate.reasons.join('；')}`,
    ),
    ...notes,
    ...reviewed.reasons,
    selected.length === 0 ? '结论：不亮' : `结论：亮 ${selected.map(({ card }) => card).join('、')}`,
    '参数版本：V1.5.1-lite',
  ];

  return {
    cards: selected.map(({ card }) => card),
    reasons,
  };
}
