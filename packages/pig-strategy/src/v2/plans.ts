import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  teamForSeat,
  type CardCode,
  type Seat,
  type Team,
} from '@card-platform/pig-domain';
import type { V2ParameterValues } from './parameters';
import type { V2PolicyObservation } from './policy';

export const V2_PLAN_LIBRARY_VERSION = '2026-12-18' as const;

export type V2PlanStatus =
  | 'CANDIDATE'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

/**
 * Public, reconstructible plan instance. It is rebuilt from the public state on
 * every decision; there is no hidden carry-over and no score contribution.
 */
export interface V2PlanEvaluation {
  readonly planId: string;
  readonly version: string;
  readonly status: V2PlanStatus;
  readonly stepId: string | null;
  readonly confidence: number;
  readonly proposalCards: readonly CardCode[];
  readonly evidence: readonly string[];
  readonly reason: string;
}

type PlanEvaluator = (
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
) => V2PlanEvaluation;

export function partnerSeat(seat: Seat): Seat {
  return SEATS[(SEATS.indexOf(seat) + 2) % SEATS.length] as Seat;
}

export function opposingTeam(team: Team): Team {
  return team === 'A' ? 'B' : 'A';
}

function makePlan(
  planId: string,
  status: V2PlanStatus,
  stepId: string | null,
  confidence: number,
  proposalCards: readonly CardCode[],
  evidence: readonly string[],
  reason: string,
): V2PlanEvaluation {
  return {
    planId,
    version: V2_PLAN_LIBRARY_VERSION,
    status,
    stepId,
    confidence,
    proposalCards: [...proposalCards],
    evidence: [...evidence],
    reason,
  };
}

function byRankDescending(left: CardCode, right: CardCode): number {
  return cardRank(right) - cardRank(left) || left - right;
}

function byRankAscending(left: CardCode, right: CardCode): number {
  return cardRank(left) - cardRank(right) || left - right;
}

function cardsOfSuit(observation: V2PolicyObservation, suit: string): CardCode[] {
  return observation.hand
    .filter((card) => cardSuit(card) === suit)
    .sort(byRankAscending);
}

function orderLegal(
  observation: V2PolicyObservation,
  proposed: readonly CardCode[],
): CardCode[] {
  const legal = new Set(observation.legalCards);
  const seen = new Set<CardCode>();
  const result: CardCode[] = [];
  for (const card of proposed) {
    if (legal.has(card) && !seen.has(card)) {
      seen.add(card);
      result.push(card);
    }
  }
  return result;
}

function litOwner(observation: V2PolicyObservation, card: CardCode): Seat | undefined {
  return observation.revealedLights.find((light) => light.card === card)?.seat;
}

function isResolved(observation: V2PolicyObservation, card: CardCode): boolean {
  if (observation.playedCards.some((play) => play.card === card)) return true;
  return SEATS.some((seat) => observation.capturedCards[seat].includes(card));
}

function capturedByTeam(
  observation: V2PolicyObservation,
  card: CardCode,
  team: Team,
): boolean {
  return SEATS.some(
    (seat) =>
      teamForSeat(seat) === team && observation.capturedCards[seat].includes(card),
  );
}

function unknownOwnerCandidate(
  observation: V2PolicyObservation,
  planId: string,
  card: CardCode,
  parameters: V2ParameterValues,
  proposals: readonly CardCode[],
): V2PlanEvaluation | null {
  if (!observation.litCards.includes(card) || litOwner(observation, card) !== undefined) {
    return null;
  }
  return makePlan(
    planId,
    'CANDIDATE',
    null,
    parameters['plan.candidateConfidence'],
    proposals,
    [`LIT_OWNER_UNKNOWN:${card}`],
    '亮牌归属未公开；仅作为低置信候选提案，不硬推',
  );
}

function evaluateOwnPigExit(
  observation: V2PolicyObservation,
): V2PlanEvaluation {
  const planId = 'OWN_PIG_EXIT';
  const ownTeam = teamForSeat(observation.seat);
  if (!observation.hand.includes(PIG)) {
    if (isResolved(observation, PIG)) {
      const selfCaptured = capturedByTeam(observation, PIG, ownTeam);
      return makePlan(
        planId,
        'COMPLETED',
        null,
        1,
        [],
        [`PIG_RESOLVED:${selfCaptured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
        selfCaptured ? '猪已由本方收下，计划结束' : '猪已卖出或被其他家收下，计划结束',
      );
    }
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['PIG_NOT_IN_HAND'],
      '自己已不持猪，计划取消',
    );
  }
  const pigLegal = observation.legalCards.includes(PIG);
  const spades = cardsOfSuit(observation, '♠')
    .filter((card) => card !== PIG)
    .sort(byRankDescending);
  const proposals = orderLegal(observation, [
    ...(pigLegal ? [PIG] : []),
    ...spades,
  ]);
  if (!pigLegal) {
    return makePlan(
      planId,
      'SUSPENDED',
      'CLEAR_SPADE_ENTRY',
      0.5,
      proposals,
      ['PIG_NOT_LEGAL_THIS_TRICK'],
      '当前墩不能合法出猪；保留清门/进张步骤，待重新获得机会',
    );
  }
  return makePlan(
    planId,
    'ACTIVE',
    'SELL_PIG',
    1,
    proposals,
    ['OWN_HAND_HAS_PIG'],
    '自己持猪且当前可合法卖出；搜索仍比较所有合法牌',
  );
}

function evaluatePartnerPigSell(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'PARTNER_PIG_SELL';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, PIG);
  const spades = cardsOfSuit(observation, '♠').sort(byRankDescending);
  const proposals = orderLegal(observation, spades);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, PIG, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['PIG_NOT_LIT'], '同伴未亮猪，计划不适用');
  }
  if (owner !== partner) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`PIG_LIT_BY:${owner}`],
      '猪由非同伴亮出，计划不适用',
    );
  }
  if (isResolved(observation, PIG)) {
    const sold = capturedByTeam(observation, PIG, opposingTeam(teamForSeat(partner)));
    return makePlan(
      planId,
      sold ? 'COMPLETED' : 'FAILED',
      null,
      1,
      [],
      [`PIG_RESOLVED:${sold ? 'SOLD' : 'NOT_SOLD'}`],
      sold ? '同伴猪已卖给敌方，计划完成' : '猪归属已定但未按预期卖出，计划失败',
    );
  }
  if (observation.currentTrick.length > 0) {
    return makePlan(
      planId,
      'SUSPENDED',
      'WAIT_LEAD',
      0.5,
      proposals,
      ['LOST_LEAD'],
      '当前失去领出权；保留提案，重新领出后恢复',
    );
  }
  return makePlan(
    planId,
    'ACTIVE',
    'CREATE_WINDOW',
    1,
    proposals,
    ['PARTNER_LIT_PIG'],
    '同伴亮猪未落；用合法黑桃/短套创造卖猪窗口（仅排序提案）',
  );
}

function evaluateEnemyPigCapture(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'ENEMY_PIG_CAPTURE';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, PIG);
  const ownTeam = teamForSeat(observation.seat);
  const spades = cardsOfSuit(observation, '♠').sort(byRankDescending);
  const highSpade = spades.some((card) => cardRank(card) >= 13);
  const proposals = orderLegal(observation, spades);
  if (owner === undefined) {
    if (!highSpade) {
      return makePlan(
        planId,
        'CANCELLED',
        null,
        0,
        [],
        ['NO_HIGH_SPADE'],
        '没有可接猪的高黑桃，计划不适用',
      );
    }
    return unknownOwnerCandidate(observation, planId, PIG, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['PIG_NOT_LIT'], '敌方未亮猪，计划不适用');
  }
  if (owner === partner || owner === observation.seat) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`PIG_LIT_BY:${owner}`],
      '猪不属于敌方，计划不适用',
    );
  }
  if (isResolved(observation, PIG)) {
    const captured = capturedByTeam(observation, PIG, ownTeam);
    return makePlan(
      planId,
      captured ? 'COMPLETED' : 'FAILED',
      null,
      1,
      [],
      [`PIG_RESOLVED:${captured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
      captured ? '本方已接住敌猪，计划完成' : '猪未被本方接住，计划失败',
    );
  }
  if (!highSpade) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['NO_HIGH_SPADE'],
      '没有可接猪的高黑桃，计划取消',
    );
  }
  if (proposals.length === 0) {
    return makePlan(
      planId,
      'SUSPENDED',
      'WAIT_SPADE',
      0.5,
      [],
      ['NO_LEGAL_SPADE'],
      '当前无合法黑桃，等待进张',
    );
  }
  return makePlan(
    planId,
    'ACTIVE',
    'CAPTURE_PIG',
    1,
    proposals,
    ['ENEMY_LIT_PIG', 'OWN_HIGH_SPADE'],
    '敌方亮猪未落且本方有高黑桃；按官方规则接猪（仅排序提案）',
  );
}

function evaluateOwnSheepCash(
  observation: V2PolicyObservation,
): V2PlanEvaluation {
  const planId = 'OWN_SHEEP_CASH';
  const ownTeam = teamForSeat(observation.seat);
  if (!observation.hand.includes(SHEEP)) {
    if (isResolved(observation, SHEEP)) {
      const captured = capturedByTeam(observation, SHEEP, ownTeam);
      return makePlan(
        planId,
        captured ? 'COMPLETED' : 'FAILED',
        null,
        1,
        [],
        [`SHEEP_RESOLVED:${captured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
        captured ? '本方已收羊，计划完成' : '羊未被本方收下，计划失败',
      );
    }
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['SHEEP_NOT_IN_HAND'],
      '自己已不持羊，计划取消',
    );
  }
  const diamonds = cardsOfSuit(observation, '♦').filter((card) => card !== SHEEP);
  const sheepLegal = observation.legalCards.includes(SHEEP);
  const proposals = orderLegal(observation, [
    ...diamonds.sort(byRankDescending),
    ...(sheepLegal ? [SHEEP] : []),
  ]);
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    sheepLegal ? 'CASH_SHEEP' : 'CLEAR_DIAMOND',
    proposals.length > 0 ? 1 : 0.5,
    proposals,
    ['OWN_HAND_HAS_SHEEP'],
    '自己持羊未落；用方块结构争取本方收羊（仅排序提案）',
  );
}

function evaluatePartnerSheepAcquire(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'PARTNER_SHEEP_ACQUIRE';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, SHEEP);
  const diamonds = cardsOfSuit(observation, '♦');
  const diamondA = diamonds.find((card) => cardRank(card) === 14);
  const proposals = orderLegal(observation, diamonds);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, SHEEP, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['SHEEP_NOT_LIT'], '同伴未亮羊，计划不适用');
  }
  if (owner !== partner) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`SHEEP_LIT_BY:${owner}`],
      '羊由非同伴亮出，计划不适用',
    );
  }
  if (isResolved(observation, SHEEP)) {
    const captured = capturedByTeam(observation, SHEEP, teamForSeat(observation.seat));
    return makePlan(
      planId,
      captured ? 'COMPLETED' : 'FAILED',
      null,
      1,
      [],
      [`SHEEP_RESOLVED:${captured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
      captured ? '本方已收羊，计划完成' : '羊未被本方收下，计划失败',
    );
  }
  if (diamondA === undefined) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['NO_DIAMOND_A'],
      '自己无♦A，不能执行示A收羊，计划取消',
    );
  }
  const firstDiamondLead = observation.currentTrick.length === 0 &&
    observation.firstLedSuitStatus['♦'] === 'NOT_LED';
  const ordered = firstDiamondLead
    ? [...diamonds.filter((card) => card !== diamondA), diamondA]
    : [diamondA, ...diamonds.filter((card) => card !== diamondA)];
  const legalProposals = orderLegal(observation, ordered);
  return makePlan(
    planId,
    legalProposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    firstDiamondLead ? 'SHOW_DIAMOND_A' : 'CASH_SHEEP',
    legalProposals.length > 0 ? 1 : 0.5,
    legalProposals,
    ['PARTNER_LIT_SHEEP', 'OWN_DIAMOND_A'],
    firstDiamondLead
      ? '首次合法领♦时出最小非A示A，保留♦A等待收羊（仅排序提案）'
      : '重新获得♦行动机会，优先♦A收羊（仅排序提案）',
  );
}

function evaluatePartnerSheepClear(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'PARTNER_SHEEP_CLEAR';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, SHEEP);
  const diamonds = cardsOfSuit(observation, '♦');
  const king = diamonds.find((card) => cardRank(card) === 13);
  const queen = diamonds.find((card) => cardRank(card) === 12);
  const proposals = orderLegal(observation, [
    ...(king === undefined ? [] : [king]),
    ...(queen === undefined ? [] : [queen]),
    ...diamonds.filter((card) => card !== king && card !== queen),
  ]);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, SHEEP, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['SHEEP_NOT_LIT'], '同伴未亮羊，计划不适用');
  }
  if (owner !== partner) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`SHEEP_LIT_BY:${owner}`],
      '羊由非同伴亮出，计划不适用',
    );
  }
  if (isResolved(observation, SHEEP)) {
    const captured = capturedByTeam(observation, SHEEP, teamForSeat(observation.seat));
    return makePlan(
      planId,
      captured ? 'COMPLETED' : 'FAILED',
      null,
      1,
      [],
      [`SHEEP_RESOLVED:${captured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
      captured ? '本方已收羊，计划完成' : '羊未被本方收下，计划失败',
    );
  }
  if (king === undefined || queen === undefined) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['NO_DIAMOND_KQ'],
      '没有♦KQ清圈结构，计划不适用',
    );
  }
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    'CLEAR_SHEEP_PEN',
    proposals.length > 0 ? 1 : 0.5,
    proposals,
    ['PARTNER_LIT_SHEEP', 'OWN_DIAMOND_KQ'],
    '同伴亮羊未落且本方持♦KQ；按清圈步骤提案（仅排序提案）',
  );
}

function evaluateEnemySheepDefense(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'ENEMY_SHEEP_DEFENSE';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, SHEEP);
  const diamonds = cardsOfSuit(observation, '♦').sort(byRankDescending);
  const proposals = orderLegal(observation, diamonds);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, SHEEP, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['SHEEP_NOT_LIT'], '敌方未亮羊，计划不适用');
  }
  if (owner === partner || owner === observation.seat) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`SHEEP_LIT_BY:${owner}`],
      '羊不属于敌方，计划不适用',
    );
  }
  if (isResolved(observation, SHEEP)) {
    const captured = capturedByTeam(observation, SHEEP, teamForSeat(observation.seat));
    return makePlan(
      planId,
      captured ? 'COMPLETED' : 'FAILED',
      null,
      1,
      [],
      [`SHEEP_RESOLVED:${captured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
      captured ? '本方已擒羊，计划完成' : '羊未被本方收下，计划失败',
    );
  }
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    'DEFEND_SHEEP',
    proposals.length > 0 ? 1 : 0.5,
    proposals,
    ['ENEMY_LIT_SHEEP'],
    '敌方亮羊未落；用方块结构防守/擒羊（仅排序提案）',
  );
}

function evaluateOwnTransformerSell(
  observation: V2PolicyObservation,
): V2PlanEvaluation {
  const planId = 'OWN_TRANSFORMER_SELL';
  const ownTeam = teamForSeat(observation.seat);
  if (!observation.hand.includes(TRANSFORMER)) {
    if (isResolved(observation, TRANSFORMER)) {
      const selfCaptured = capturedByTeam(observation, TRANSFORMER, ownTeam);
      return makePlan(
        planId,
        'COMPLETED',
        null,
        1,
        [],
        [`TRANSFORMER_RESOLVED:${selfCaptured ? 'OWN_TEAM' : 'OTHER_TEAM'}`],
        selfCaptured ? '变压器由本方收下，计划结束' : '变压器已转出，计划完成',
      );
    }
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['TRANSFORMER_NOT_IN_HAND'],
      '自己已不持变压器，计划取消',
    );
  }
  const clubs = cardsOfSuit(observation, '♣')
    .filter((card) => card !== TRANSFORMER)
    .sort(byRankDescending);
  const transformerLegal = observation.legalCards.includes(TRANSFORMER);
  const proposals = orderLegal(observation, [
    ...(transformerLegal ? [TRANSFORMER] : []),
    ...clubs,
  ]);
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    transformerLegal ? 'SELL_TRANSFORMER' : 'CLEAR_CLUB_ENTRY',
    proposals.length > 0 ? 1 : 0.5,
    proposals,
    ['OWN_HAND_HAS_TRANSFORMER'],
    '自己持变压器未落；按公开结算比较转出/收容（仅排序提案）',
  );
}

function evaluateEnemyTransformerControl(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'ENEMY_TRANSFORMER_CONTROL';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, TRANSFORMER);
  const clubs = cardsOfSuit(observation, '♣');
  const orderedClubs = [
    ...clubs.filter((card) => cardRank(card) === 12),
    ...clubs.filter((card) => cardRank(card) < 12),
    ...clubs.filter((card) => cardRank(card) > 12),
  ];
  const proposals = orderLegal(observation, orderedClubs);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, TRANSFORMER, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['TRANSFORMER_NOT_LIT'], '敌方未亮变，计划不适用');
  }
  if (owner === partner || owner === observation.seat) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`TRANSFORMER_LIT_BY:${owner}`],
      '变压器不属于敌方，计划不适用',
    );
  }
  if (isResolved(observation, TRANSFORMER)) {
    return makePlan(
      planId,
      'COMPLETED',
      null,
      1,
      [],
      ['TRANSFORMER_RESOLVED'],
      '变压器归属已定，控制计划结束',
    );
  }
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    'UNLOAD_CLUB_Q',
    proposals.length > 0 ? 1 : 0.5,
    proposals,
    ['ENEMY_LIT_TRANSFORMER'],
    '敌方亮变未落；先卸♣Q，♣A/K仅在公开条件满足时脱手（仅排序提案）',
  );
}

function evaluateOwnFullRed(
  observation: V2PolicyObservation,
): V2PlanEvaluation {
  const planId = 'OWN_FULL_RED_PLAY';
  const hearts = cardsOfSuit(observation, '♥');
  const heartA = hearts.find((card) => card === HEART_A);
  if (heartA === undefined) {
    if (isResolved(observation, HEART_A)) {
      return makePlan(
        planId,
        'COMPLETED',
        null,
        1,
        [],
        ['HEART_A_RESOLVED'],
        '♥A 已离开自己，全红计划结束',
      );
    }
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['NO_HEART_A'],
      '没有♥A控制，不启动全红计划',
    );
  }
  if (hearts.length < 5) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['HEART_LENGTH_LT_5'],
      '红桃长度不足，不启动全红计划',
    );
  }
  const descending = [...hearts].sort(byRankDescending);
  const probe = descending.length >= 3
    ? [descending[2]!, descending[0]!, descending[1]!, ...descending.slice(3)]
    : descending;
  const proposals = orderLegal(observation, probe);
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    'PROBE_HEART',
    proposals.length > 0 ? 1 : 0.5,
    proposals,
    ['OWN_HEART_A', 'HEART_LENGTH_GTE_5'],
    '自己持♥A且红桃结构可追全红；先第三大探路，被盖即弃（仅排序提案）',
  );
}

function evaluateBreakEnemyFullRed(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'BREAK_ENEMY_FULL_RED';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, HEART_A);
  const suits = ['♠', '♦', '♣'] as const;
  const shortSuits = suits
    .flatMap((suit) => cardsOfSuit(observation, suit).sort(byRankAscending))
    .sort((left, right) => {
      const leftCount = cardsOfSuit(observation, cardSuit(left)).length;
      const rightCount = cardsOfSuit(observation, cardSuit(right)).length;
      return leftCount - rightCount || byRankAscending(left, right);
    });
  const hearts = cardsOfSuit(observation, '♥').sort(byRankAscending);
  const proposals = orderLegal(observation, [...shortSuits, ...hearts]);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, HEART_A, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['HEART_A_NOT_LIT'], '敌方未亮♥A，计划不适用');
  }
  if (owner === partner || owner === observation.seat) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`HEART_A_LIT_BY:${owner}`],
      '♥A 不属于敌方，破全红计划不适用',
    );
  }
  if (isResolved(observation, HEART_A)) {
    return makePlan(
      planId,
      'COMPLETED',
      null,
      1,
      [],
      ['HEART_A_RESOLVED'],
      '♥A 归属已定，破全红计划结束',
    );
  }
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    'BREAK_HEART_RUN',
    0.5,
    proposals,
    ['ENEMY_LIT_HEART_A'],
    '敌方亮♥A；先短套，寻机用最小够用♥破坏（官方结算比较，非绝对禁令）',
  );
}

function evaluatePreservePartnerHeart(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  const planId = 'PRESERVE_PARTNER_HEART';
  const partner = partnerSeat(observation.seat);
  const owner = litOwner(observation, HEART_A);
  const nonHearts = observation.hand
    .filter((card) => cardSuit(card) !== '♥')
    .sort(byRankAscending);
  const hearts = cardsOfSuit(observation, '♥').sort(byRankAscending);
  const proposals = orderLegal(observation, nonHearts);
  if (owner === undefined) {
    return unknownOwnerCandidate(observation, planId, HEART_A, parameters, proposals) ??
      makePlan(planId, 'CANCELLED', null, 0, [], ['HEART_A_NOT_LIT'], '同伴未亮♥A，计划不适用');
  }
  if (owner !== partner) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      [`HEART_A_LIT_BY:${owner}`],
      '♥A 由非同伴亮出，保护计划不适用',
    );
  }
  if (isResolved(observation, HEART_A)) {
    return makePlan(
      planId,
      'COMPLETED',
      null,
      1,
      [],
      ['HEART_A_RESOLVED'],
      '♥A 归属已定，保护计划结束',
    );
  }
  if (proposals.length === 0) {
    return makePlan(
      planId,
      'SUSPENDED',
      'FORCED_HEART',
      0.5,
      orderLegal(observation, hearts),
      ['NO_NON_HEART_LEGAL'],
      '无安全非红桃可垫；被迫跟红，计划挂起',
    );
  }
  return makePlan(
    planId,
    'ACTIVE',
    'AVOID_HEART',
    1,
    proposals,
    ['PARTNER_LIT_HEART_A'],
    '同伴亮♥A；不轻易垫♥（含♥2–♥4）给敌方（仅排序提案）',
  );
}

function evaluateEndgameBossShed(
  observation: V2PolicyObservation,
): V2PlanEvaluation {
  const planId = 'ENDGAME_BOSS_SHED';
  const highHearts = observation.hand.filter(
    (card) => cardSuit(card) === '♥' && cardRank(card) >= 10,
  );
  const hasBossRisk =
    observation.hand.includes(PIG) ||
    observation.hand.includes(TRANSFORMER) ||
    highHearts.length > 0;
  if (observation.hand.length > 4) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['HAND_LENGTH_GT_4'],
      '未进入残局，计划不适用',
    );
  }
  if (!hasBossRisk) {
    return makePlan(
      planId,
      'CANCELLED',
      null,
      0,
      [],
      ['NO_BOSS_RISK_CARD'],
      '手中无高负分因子，计划不适用',
    );
  }
  const riskOrder = [
    ...(observation.hand.includes(PIG) ? [PIG] : []),
    ...(observation.hand.includes(TRANSFORMER) ? [TRANSFORMER] : []),
    ...highHearts.sort(byRankDescending),
  ];
  const others = observation.hand
    .filter((card) => !riskOrder.includes(card))
    .sort(byRankDescending);
  const proposals = orderLegal(observation, [...riskOrder, ...others]);
  return makePlan(
    planId,
    proposals.length > 0 ? 'ACTIVE' : 'SUSPENDED',
    'SHED_BOSS_CARD',
    0.5,
    proposals,
    ['ENDGAME_HAND', 'BOSS_RISK_CARD'],
    '残局高负分因子仍在手；先清投入/顶张再脱手（仅排序提案）',
  );
}

function evaluateNoLightDefault(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): V2PlanEvaluation {
  return makePlan(
    'NO_LIGHT_DEFAULT',
    'CANDIDATE',
    'SEARCH_DEFAULT',
    parameters['plan.candidateConfidence'],
    orderLegal(observation, observation.legalCards),
    ['NO_STRONG_ROUTE'],
    '无强场景路线时的兜底目标；由搜索在所有合法牌上评估',
  );
}

const PLAN_CATALOG: readonly PlanEvaluator[] = Object.freeze([
  evaluateOwnPigExit,
  evaluatePartnerPigSell,
  evaluateEnemyPigCapture,
  evaluateOwnSheepCash,
  evaluatePartnerSheepAcquire,
  evaluatePartnerSheepClear,
  evaluateEnemySheepDefense,
  evaluateOwnTransformerSell,
  evaluateEnemyTransformerControl,
  evaluateOwnFullRed,
  evaluateBreakEnemyFullRed,
  evaluatePreservePartnerHeart,
  evaluateEndgameBossShed,
  evaluateNoLightDefault,
]);

/**
 * Rebuild the plan layer from public facts only. Plans never contribute a
 * score: their proposal cards are candidate ordering/tie-break hints.
 */
export function evaluatePlans(
  observation: V2PolicyObservation,
  parameters: V2ParameterValues,
): readonly V2PlanEvaluation[] {
  const evaluations = PLAN_CATALOG.map((evaluate) => evaluate(observation, parameters));
  const hasActive = evaluations.some((plan) => plan.status === 'ACTIVE');
  if (!hasActive) return evaluations;
  return evaluations.map((plan) =>
    plan.planId === 'NO_LIGHT_DEFAULT'
      ? {
          ...plan,
          status: 'CANCELLED' as const,
          confidence: 0,
          proposalCards: [],
          reason: '已有具体计划接管，兜底计划降为取消',
          evidence: ['REPLACED_BY_ACTIVE_PLAN'],
        }
      : plan,
  );
}

const PROPOSAL_STATUS_ORDER: readonly V2PlanStatus[] = [
  'ACTIVE',
  'SUSPENDED',
  'CANDIDATE',
];

/**
 * Flatten plan proposals in a deterministic order: active plans first, then
 * suspended, then candidates; catalog order inside each status.
 */
export function orderedPlanProposals(
  plans: readonly V2PlanEvaluation[],
): readonly CardCode[] {
  const seen = new Set<CardCode>();
  const result: CardCode[] = [];
  for (const status of PROPOSAL_STATUS_ORDER) {
    for (const plan of plans) {
      if (plan.status !== status) continue;
      for (const card of plan.proposalCards) {
        if (!seen.has(card)) {
          seen.add(card);
          result.push(card);
        }
      }
    }
  }
  return result;
}

export function activePlanProposals(
  plans: readonly V2PlanEvaluation[],
): readonly CardCode[] {
  return orderedPlanProposals(plans.filter((plan) => plan.status === 'ACTIVE'));
}

export function primaryPlan(
  plans: readonly V2PlanEvaluation[],
): V2PlanEvaluation | undefined {
  return plans.find((plan) => plan.status === 'ACTIVE') ??
    plans.find((plan) => plan.status === 'SUSPENDED') ??
    plans.find((plan) => plan.status === 'CANDIDATE');
}
