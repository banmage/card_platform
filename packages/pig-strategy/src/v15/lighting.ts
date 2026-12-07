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
import type { HandStructure, LightGrade, LightingCandidate } from './types';

const KEY_CARDS = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;

interface Graded {
  readonly grade: LightGrade;
  readonly reasons: readonly string[];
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

function gradeTransformer(hand: readonly CardCode[], s: HandStructure): Graded {
  const clubTop = s.hasClubA || s.hasClubK || has(hand, encodeClub(12)) || has(hand, encodeClub(11));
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
  const protectedExits = hand.filter(
    (card) => cardSuit(card) !== '♠' && cardRank(card) <= 10,
  ).length;
  const sideControl = hasSideControl(hand, '♠');
  const sideShort = hasSideShortSuitExcluding(s, '♠');

  /*
   * Long-spade workbench with two short, controlled minor suits.
   *
   * This is the deal-4 shape: six spades including the pig, plus ♣AK and ♦A in
   * two-card suits and enough low side cards to ditch. The simple long-suit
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
    protectedExits >= 5 &&
    middle <= 3 &&
    sideControl &&
    !s.singleSpade
  ) {
    return { grade: 'S', reasons: ['黑桃≥6长套弱手', `控制${controls}、中间张${middle}`, '有旁门上手与保护张'] };
  }

  /*
   * Five-spade pig with two controlled two-card side suits.
   *
   * This is the deal-2 shape: ♠QT532 + ♥K7 + ♦AJ + ♣A982. The hand cannot use
   * the six-spade S template, and its low protected-exit count misses the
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
    protectedExits >= 5 &&
    middle <= 4 &&
    sideControl &&
    !s.singleSpade
  ) {
    return { grade: 'A', reasons: ['黑桃≥5弱手', `控制${controls}、中间张${middle}`, '有旁门上手与保护张'] };
  }
  if (s.spades === 4 && sideShort && (s.hasSpadeA || s.hasSpadeK || sideControl)) {
    return { grade: 'B', reasons: ['黑桃4张含♠Q且有单缺门', '猪门有A/K级保护或别门强控'] };
  }
  if (s.spades >= 5 && middle <= 5 && protectedExits >= 4 && sideControl) {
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
  if (middle >= 5 && protectedExits < 5) {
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
): { readonly allowed: boolean; readonly note?: string } {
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
  if (card === PIG) return gradePig(hand, s, posture);
  if (card === SHEEP) return gradeSheep(s);
  if (card === TRANSFORMER) return gradeTransformer(hand, s);
  return gradeHearts(hand, s, posture);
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
    if (!byCard.has(card)) return;
    byCard.delete(card);
    reasons.push(reason);
  };

  const pig = byCard.get(PIG);
  const sheep = byCard.get(SHEEP);
  const transformer = byCard.get(TRANSFORMER);

  if (pig && sheep) {
    const weaker = pig.score >= sheep.score ? SHEEP : PIG;
    drop(weaker, '猪+羊默认不同亮：保留评分更高的一张以控方差');
  }
  if (pig && transformer) {
    const solo = hand.filter((card) => card !== TRANSFORMER && isScoringCard(card)).length === 0;
    if (!solo) drop(TRANSFORMER, '猪+变：♣10非独拿，保留猪、放弃变以避开×4');
  }
  if (sheep && transformer && byCard.has(TRANSFORMER)) {
    const solo = hand.filter((card) => card !== TRANSFORMER && isScoringCard(card)).length === 0;
    if (!solo) drop(TRANSFORMER, '羊+变：♣10非独拿×4风险高，放弃变');
  }
  if (pig && byCard.has(HEART_A)) {
    drop(HEART_A, '猪+红默认不同亮：红桃翻倍会放大猪的负向方差');
  }

  pool = [...byCard.values()].sort(compareCandidates);
  if (pool.length > MAX_DEFAULT_LIGHTS) {
    for (const candidate of pool.slice(MAX_DEFAULT_LIGHTS)) {
      drop(candidate.card, `产品护栏：常规最多亮${MAX_DEFAULT_LIGHTS}张`);
    }
    pool = pool.slice(0, MAX_DEFAULT_LIGHTS);
  }
  return { selected: pool, reasons };
}

function compareCandidates(left: LightingCandidate, right: LightingCandidate): number {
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
  const candidates: LightingCandidate[] = [];
  const notes: string[] = [];

  for (const card of KEY_CARDS) {
    if (!has(hand, card)) continue;
    const graded = gradeFor(card, hand, structure, posture);
    const gate = postureAllows(card, graded.grade, posture);
    if (!gate.allowed) {
      notes.push(
        `${card} ${graded.grade}：${graded.reasons.join('；')}；不亮（${gate.note ?? '阈值不允许'}）`,
      );
      continue;
    }
    const extensionBias = extension?.lightingBias[card] ?? 0;
    const score = GRADE_SCORE[graded.grade] * POSTURE_WEIGHT[posture.kind] + extensionBias * 0.5;
    candidates.push({
      card,
      grade: graded.grade,
      score,
      reasons: [
        `档位${graded.grade}`,
        ...graded.reasons,
        `姿态${posture.kind}`,
        ...(extensionBias > 0 ? [`扩展偏好+${extensionBias}`] : []),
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
