import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  SEATS,
  cardRank,
  cardSuit,
  encodeCard,
  type CardCode,
  type Seat,
} from '@card-platform/pig-domain';
import type {
  LightingContext,
  LightingDecision,
  PlayDecision,
  PlayDecisionContext,
  StrategyHint,
  TrickPlay,
} from '@card-platform/pig-domain';
import type { StrategyExtensionProfile } from './strategyProfile';

export type {
  LightingContext,
  LightingDecision,
  PlayDecision,
  PlayDecisionContext,
  StrategyHint,
} from '@card-platform/pig-domain';
export { assertDecisionIsLegal } from '@card-platform/pig-domain';

const TEAMMATES: Readonly<Record<Seat, Seat>> = { S: 'N', N: 'S', E: 'W', W: 'E' };
const KEY_CARDS = [PIG, SHEEP, TRANSFORMER, HEART_A] as const;
const HEART_CARDS = Array.from({ length: 13 }, (_, index) => encodeCard('♥', index + 2));
const HEART_VALUES: Readonly<Record<number, number>> = {
  2: 0,
  3: 0,
  4: 0,
  5: -10,
  6: -10,
  7: -10,
  8: -10,
  9: -10,
  10: -10,
  11: -20,
  12: -30,
  13: -40,
  14: -50,
};

function assertUniqueCards<T>(cards: readonly T[], name: string): void {
  if (new Set(cards).size !== cards.length) throw new Error(`${name} contains duplicate cards`);
}

function assertCardCodes(cards: readonly CardCode[], name: string): void {
  for (const card of cards) cardRank(card);
  assertUniqueCards(cards, name);
}

function assertOwnsCards(hand: readonly CardCode[], cards: readonly CardCode[], name: string): void {
  const owned = new Set(hand);
  if (cards.some((card) => !owned.has(card))) {
    throw new Error(`${name} contains a card not held by the acting seat`);
  }
}

function lightingBaseScore(card: CardCode, hand: readonly CardCode[]): { score: number; reason: string } {
  if (card === PIG) {
    const spadeCount = hand.filter((candidate) => cardSuit(candidate) === '♠').length;
    if (spadeCount === 1) {
      return { score: 2, reason: '单张黑桃可触发单张例外，降低自收猪的窝猪风险' };
    }
    if (spadeCount >= 5) {
      return { score: 1, reason: '黑桃长门作为风险评估特征；不保证能避开收猪' };
    }
    return { score: 0, reason: '缺少足够公开可解释的亮猪安全依据' };
  }
  if (card === SHEEP) {
    const diamondGuards = hand.filter(
      (candidate) => cardSuit(candidate) === '♦' && cardRank(candidate) > cardRank(SHEEP),
    ).length;
    if (diamondGuards >= 2) return { score: 2, reason: '羊上方至少有两张自持方片控制牌' };
    return { score: 0, reason: '缺少足够方片控制保护羊' };
  }
  if (card === HEART_A) {
    const heartCount = hand.filter((candidate) => cardSuit(candidate) === '♥').length;
    if (heartCount <= 2) return { score: 1, reason: '红桃短门降低承担红桃的基础风险' };
    return { score: 0, reason: '红桃长度使亮红风险较高，基础策略选择不亮' };
  }
  return { score: 0, reason: '基础策略不对变压器的目标收益作未经证实的预测' };
}

export function chooseLighting(
  hand: readonly CardCode[],
  extension: StrategyExtensionProfile | null = null,
  _context?: LightingContext,
): LightingDecision {
  assertCardCodes(hand, 'Hand');
  const cards: CardCode[] = [];
  const reasons: string[] = [];
  for (const keyCard of KEY_CARDS) {
    if (!hand.includes(keyCard)) continue;
    const base = lightingBaseScore(keyCard, hand);
    const extensionBias = extension?.lightingBias[keyCard] ?? 0;
    if (base.score > 0 || extensionBias >= 1) {
      cards.push(keyCard);
      const reason = base.score > 0
        ? base.reason
        : '基础策略未主动建议；所选扩展包请求补充亮牌';
      reasons.push(`${keyCard}: ${reason}${extensionBias > 0 ? '；扩展策略作有限补充' : ''}`);
    }
  }
  return { cards, reasons };
}

function knownTrickWinner(trick: readonly TrickPlay[]): Seat {
  const leadSuit = cardSuit(trick[0].card);
  let winner = trick[0];
  for (const play of trick.slice(1)) {
    if (cardSuit(play.card) === leadSuit && cardRank(play.card) > cardRank(winner.card)) {
      winner = play;
    }
  }
  return winner.seat;
}

function isTeammate(left: Seat, right: Seat): boolean {
  return left === right || TEAMMATES[left] === right;
}

function cardValue(card: CardCode, litCards: ReadonlySet<CardCode>, redDoubled: boolean): number {
  if (card === PIG) return litCards.has(PIG) ? -200 : -100;
  if (card === SHEEP) return litCards.has(SHEEP) ? 200 : 100;
  if (card === TRANSFORMER) return 0;
  if (cardSuit(card) === '♥') {
    const value = HEART_VALUES[cardRank(card)];
    if (value === undefined) throw new Error(`Missing heart value for card ${card}`);
    return value * (redDoubled ? 2 : 1);
  }
  return 0;
}

function trickTeamValue(
  trick: readonly TrickPlay[],
  winner: Seat,
  actingSeat: Seat,
  capturedCards: Readonly<Record<Seat, readonly CardCode[]>>,
  litCards: ReadonlySet<CardCode>,
  redDoubled: boolean,
): number {
  const ownTeam = isTeammate(actingSeat, winner);
  const sum = trick.reduce((total, play) => total + cardValue(play.card, litCards, redDoubled), 0);
  const projectedCapture = [...capturedCards[winner], ...trick.map(({ card }) => card)];
  const projectedHeartSet = new Set(
    projectedCapture.filter((card) => cardSuit(card) === '♥'),
  );
  const allHeartsCaptured = HEART_CARDS.every((card) => projectedHeartSet.has(card));
  const heartSum = projectedCapture.reduce(
    (total, card) => total + (cardSuit(card) === '♥' ? cardValue(card, litCards, redDoubled) : 0),
    0,
  );
  const ownTeamSign = ownTeam ? 1 : -1;
  return ownTeamSign * (sum + (allHeartsCaptured ? -2 * heartSum : 0));
}

function rankPreference(
  card: CardCode,
  extension: StrategyExtensionProfile | null,
  signals: readonly StrategyHint[],
): number {
  const keyCardPenalty = isKeyCard(card) ? (extension?.playBias.preserveKeyCards ?? 0) : 0;
  const dumpPenalty = (card === PIG || cardSuit(card) === '♥')
    ? (extension?.playBias.dumpPenalty ?? 0)
    : 0;
  const rawSignalPreference = signals.reduce((sum, signal) => {
    const weight = extension?.signalBias[signal.signalId] ?? 0;
    return sum + weight * signal.confidence * (signal.cardBias[card] ?? 0);
  }, 0);
  const signalPreference = Math.max(-5, Math.min(5, rawSignalPreference));
  return -cardRank(card) * (1 + (extension?.playBias.preferLowerRank ?? 0) / 5)
    - keyCardPenalty + dumpPenalty + signalPreference;
}

export function choosePlay(
  context: PlayDecisionContext,
  extension: StrategyExtensionProfile | null = null,
): PlayDecision {
  const { seat, hand, legalCards, currentTrick } = context;
  if (legalCards.length === 0) throw new Error('Cannot choose a card from an empty legal set');
  assertCardCodes(hand, 'Hand');
  assertCardCodes(legalCards, 'Legal card set');
  assertOwnsCards(hand, legalCards, 'Legal card set');
  assertUniqueCards(currentTrick.map(({ seat: playedSeat }) => playedSeat), 'Current trick seats');
  assertUniqueCards(currentTrick.map(({ card }) => card), 'Current trick cards');
  if (currentTrick.some(({ seat: playedSeat }) => playedSeat === seat)) {
    throw new Error('Acting seat has already played in the current trick');
  }
  if (currentTrick.length > 3) throw new Error('Current trick already has four cards');
  assertCardCodes(context.litCards, 'Lit card set');
  const allCapturedCards = SEATS.flatMap((capturedSeat) => {
    assertCardCodes(context.capturedCards[capturedSeat], `Captured cards for ${capturedSeat}`);
    return context.capturedCards[capturedSeat];
  });
  assertUniqueCards(
    [...allCapturedCards, ...currentTrick.map(({ card }) => card), ...hand],
    'Known played and held cards',
  );

  const leadingSuit = currentTrick.length > 0 ? cardSuit(currentTrick[0].card) : null;
  const existingWinner = currentTrick.length > 0 ? knownTrickWinner(currentTrick) : null;
  const finalPlayer = currentTrick.length === 3;
  const litCards = new Set(context.litCards);
  const signals = context.signals ?? [];
  if (signals.length > 32) throw new RangeError('At most 32 strategy hints may be supplied per decision');
  assertUniqueCards(signals.map(({ signalId }) => signalId), 'Strategy hint IDs');
  for (const signal of signals) {
    if (!/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(signal.signalId)) {
      throw new Error(`Invalid strategy hint id: ${signal.signalId}`);
    }
    if (!Number.isFinite(signal.confidence) || signal.confidence < 0 || signal.confidence > 1) {
      throw new RangeError(`Signal ${signal.signalId} confidence must be between 0 and 1`);
    }
    if (!signal.publicBasis.trim()) {
      throw new Error(`Signal ${signal.signalId} must include its public evidence`);
    }
    for (const [rawCard, bias] of Object.entries(signal.cardBias)) {
      const card = Number(rawCard);
      if (!Number.isInteger(card) || card < 0 || card > 51) {
        throw new RangeError(`Signal ${signal.signalId} contains invalid card code ${rawCard}`);
      }
      if (bias !== undefined && (!Number.isFinite(bias) || Math.abs(bias) > 1)) {
        throw new RangeError(`Signal ${signal.signalId} card bias must be between -1 and 1`);
      }
    }
  }

  const ranked = legalCards.map((card) => {
    const candidateTrick = [...currentTrick, { seat, card }];
    const winner = knownTrickWinner(candidateTrick);
    const takesPartnerLead =
      existingWinner !== null &&
      isTeammate(seat, existingWinner) &&
      winner === seat &&
      existingWinner !== seat;
    const scoringValue = trickTeamValue(
      candidateTrick,
      winner,
      seat,
      context.capturedCards,
      litCards,
      context.redDoubled,
    );

    let safetyTier = 0;
    if (takesPartnerLead) safetyTier -= 100;
    if (finalPlayer && existingWinner !== null && !isTeammate(seat, existingWinner)) {
      safetyTier += Math.sign(scoringValue) * Math.min(Math.abs(scoringValue), 100);
    }

    const lowCardTieBreak = rankPreference(card, extension, signals);
    return {
      card,
      safetyTier,
      tieBreak: lowCardTieBreak,
      takesPartnerLead,
      winner,
      scoringValue,
      leadingSuit,
    };
  });

  ranked.sort((left, right) =>
    right.safetyTier - left.safetyTier ||
    right.tieBreak - left.tieBreak ||
    left.card - right.card,
  );
  const selected = ranked[0];
  if (!selected) throw new Error('No ranked legal card was produced');

  let reason = '基础策略在合法牌中保留较低牌，减少无依据的抢墩';
  if (selected.takesPartnerLead) {
    reason = '搭档当前领先，基础策略避免无明确收益地超过搭档';
  } else if (finalPlayer && existingWinner !== null && !isTeammate(seat, existingWinner)) {
    reason = selected.scoringValue > 0
      ? '末手可确定收墩归属，选择对己方有利的已知基础牌分'
      : '末手可确定收墩归属，避免把已知负面基础牌分转给己方';
  } else if (leadingSuit === null) {
    reason = '首引无已知墩赢家，基础策略保留高牌控制';
  }
  if (extension && (
    extension.playBias.preferLowerRank !== 0 ||
    extension.playBias.preserveKeyCards !== 0 ||
    extension.playBias.dumpPenalty !== 0 ||
    signals.some((signal) => (extension.signalBias[signal.signalId] ?? 0) > 0)
  )) {
    reason += '；扩展策略仅参与有限排序调整';
  }
  return { card: selected.card, reason };
}

function isKeyCard(card: CardCode): boolean {
  return KEY_CARDS.some((keyCard) => keyCard === card);
}
