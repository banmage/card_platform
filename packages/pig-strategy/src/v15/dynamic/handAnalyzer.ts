import {
  ALL_CARDS,
  EMPTY_FIRST_LED_STATUS,
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  encodeCard,
  isKeyCard,
  isScoringCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import { knownPlayedSet, observedPlays } from '../evaluate';
import type {
  CircleHatStatus,
  ControlFeatures,
  ControlRoute,
  FullRedStructureFeature,
  GlobalEscapeFeatures,
  HandFeatures,
  HandRoutes,
  KeyCardFeatures,
  KeyCardHeldStructure,
  KeyCardId,
  KeyCardStatus,
  LitHighCard,
  SuitEscapeFeatures,
  SuitProfile,
  SuitTrapFeatures,
  TrapFeatures,
} from './types';

const SUITS: readonly Suit[] = ['♠', '♥', '♦', '♣'];
const ALL_RANKS_DESC: readonly number[] = Array.from(
  { length: 13 },
  (_, index) => 14 - index,
);

const KEY_CARD_IDS: Readonly<Record<CardCode, KeyCardId>> = {
  [PIG]: 'PIG_SQ',
  [SHEEP]: 'SHEEP_DJ',
  [TRANSFORMER]: 'TRANSFORMER_C10',
  [HEART_A]: 'HEART_A',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function average(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function suitCards(cards: readonly CardCode[], suit: Suit): CardCode[] {
  return cards.filter((card) => cardSuit(card) === suit);
}

function sortDesc(cards: readonly CardCode[]): CardCode[] {
  return [...cards].sort((left, right) => cardRank(right) - cardRank(left));
}

function allKnownCards(context: PlayDecisionContext): Set<CardCode> {
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  for (const play of observedPlays(context)) known.add(play.card);
  for (const play of context.currentTrick) known.add(play.card);
  return known;
}

export function observedVoids(context: PlayDecisionContext): Record<Suit, Set<Seat>> {
  const voids = Object.fromEntries(
    SUITS.map((suit) => [suit, new Set<Seat>()]),
  ) as Record<Suit, Set<Seat>>;

  const plays = observedPlays(context);
  for (let start = 0; start + 3 < plays.length; start += 4) {
    const trick = plays.slice(start, start + 4);
    const leadSuit = cardSuit(trick[0]!.card);
    for (const play of trick.slice(1)) {
      if (cardSuit(play.card) !== leadSuit) voids[leadSuit].add(play.seat);
    }
  }

  if (context.currentTrick.length > 1) {
    const leadSuit = cardSuit(context.currentTrick[0]!.card);
    for (const play of context.currentTrick.slice(1)) {
      if (cardSuit(play.card) !== leadSuit) voids[leadSuit].add(play.seat);
    }
  }

  void SEATS;
  return voids;
}

function firstLeadPlayed(context: PlayDecisionContext): Record<Suit, boolean> {
  const status = context.firstLedSuitStatus ?? EMPTY_FIRST_LED_STATUS;
  const derived = Object.fromEntries(SUITS.map((suit) => [suit, false])) as Record<
    Suit,
    boolean
  >;
  for (const play of observedPlays(context)) derived[cardSuit(play.card)] = true;
  return Object.fromEntries(
    SUITS.map((suit) => [suit, status[suit] === 'LED' || derived[suit]]),
  ) as Record<Suit, boolean>;
}

function litHighCardsBySuit(
  context: PlayDecisionContext,
): Partial<Record<Suit, readonly LitHighCard[]>> {
  const bySuit: Partial<Record<Suit, LitHighCard[]>> = {};
  const add = (card: CardCode, playerId: Seat): void => {
    const suit = cardSuit(card);
    const list = bySuit[suit] ?? [];
    list.push({ playerId, rank: cardRank(card) });
    bySuit[suit] = list;
  };
  if (context.revealedLights !== undefined && context.revealedLights.length > 0) {
    for (const light of context.revealedLights) add(light.card, light.seat);
  } else {
    /*
     * Dark lighting must not attribute another seat's submitted card to us.
     * Without an owner, only a card we actually hold can be our own light.
     */
    for (const card of context.litCards) {
      if (context.hand.includes(card)) add(card, context.seat);
    }
  }
  return bySuit;
}

function longestConsecutivePrefixChain(
  holding: readonly CardCode[],
  remainingRanksDesc: readonly number[],
): number {
  const myRanks = new Set(holding.map((card) => cardRank(card)));
  let count = 0;
  for (const rank of remainingRanksDesc) {
    if (!myRanks.has(rank)) break;
    count += 1;
  }
  return count;
}

function calcControlFeatures(
  profile: SuitProfile,
  firstLead: Readonly<Record<Suit, boolean>>,
  lit: ReadonlySet<CardCode>,
): ControlFeatures | null {
  if (profile.isVoid) return null;

  const weight: Readonly<Record<number, number>> = {
    14: 10,
    13: 7,
    12: 4.5,
    11: 3,
    10: 2,
  };
  const rawPower = profile.holding.reduce(
    (sum, card) => sum + (weight[cardRank(card)] ?? 0),
    0,
  );
  const lengthFactor = 1 + 0.08 * Math.max(0, profile.length - 3);
  const staticPower = clamp(rawPower * lengthFactor, 0, 30);

  const topCardControl =
    (profile.isCurrentTopOutstanding ? 0.7 : 0) +
    (profile.isCurrentSecondOutstanding ? 0.3 : 0);

  const chain = longestConsecutivePrefixChain(profile.holding, profile.remainingRanksDesc);
  const consecutiveControl = clamp01(chain / Math.max(profile.length, 1));

  const suitLengthControl = clamp01(
    0.5 * Math.min(profile.length / 6, 1) +
      0.5 * (1 - profile.lowCount / Math.max(profile.length, 1)),
  );

  const leadCandidates = profile.holding.filter(
    (card) =>
      cardRank(card) === profile.myHighestRank ||
      cardRank(card) === profile.mySecondHighestRank,
  );
  const leadable = leadCandidates.filter(
    (card) => firstLead[profile.suit] || !lit.has(card),
  );
  const activeEntryControl =
    leadable.some((card) => cardRank(card) === profile.myHighestRank)
      ? 1
      : leadable.some((card) => cardRank(card) === profile.mySecondHighestRank)
        ? 0.6
        : 0;

  const followEntryControl = profile.isCurrentTopOutstanding
    ? 1
    : profile.isCurrentSecondOutstanding
      ? 0.6
      : 0;

  return {
    staticPower,
    topCardControl,
    consecutiveControl,
    suitLengthControl,
    activeEntryControl,
    followEntryControl,
  };
}

function calcSuitEscapeFeatures(
  profile: SuitProfile,
): SuitEscapeFeatures | null {
  if (profile.isVoid) return null;

  const remaining = profile.remainingRanksDesc;
  const median = remaining[Math.floor((remaining.length - 1) / 2)] ?? 2;
  const relativeLow = profile.holding.filter((card) => cardRank(card) <= median);
  const hasGuard =
    profile.isCurrentTopOutstanding || profile.isCurrentSecondOutstanding;
  const protectedLow = hasGuard ? relativeLow.length : 0;
  const unprotected = relativeLow.length - protectedLow;

  const hasKey = profile.holding.some((card) => isKeyCard(card));
  const hasHighNonKey = profile.holding.some(
    (card) => cardRank(card) >= 12 && !isKeyCard(card),
  );

  let shortSuitVoidGrade = 0;
  if (profile.length <= 2) {
    if (hasKey || hasHighNonKey) shortSuitVoidGrade = 0;
    else if (profile.length === 1) shortSuitVoidGrade = 1;
    else shortSuitVoidGrade = 0.5;
  }

  const riskNotes: string[] = [];
  if (unprotected > 0) {
    riskNotes.push('存在无保护相对低牌，实际安全需结合情境');
  }
  /*
   * The document's "a guard protects every low card" is optimistic. Keep the
   * document's structural value for compatibility, but surface the caveat so
   * the decision layer never treats it as a hard guarantee (T-09).
   */
  if (hasGuard && relativeLow.length > 2) {
    riskNotes.push('顶张对多张低牌只是名义保护，不能当作绝对安全脱手');
  }

  return {
    relativeLowCount: relativeLow.length,
    protectedRelativeLowCount: protectedLow,
    unprotectedRelativeLowCount: unprotected,
    shortSuitVoidGrade,
    structuralLowCandidates: relativeLow,
    riskNotes,
  };
}

function calcSuitTrapFeatures(profile: SuitProfile): SuitTrapFeatures {
  if (profile.isVoid) {
    return { relativeMiddleExposure: 0, shortSuitTrapRisk: 0 };
  }

  const remaining = profile.remainingRanksDesc;
  const lo = remaining[Math.floor(remaining.length * 0.75)] ?? 2;
  const hi = remaining[Math.floor(remaining.length * 0.25)] ?? 14;
  const middle = profile.holding.filter(
    (card) => cardRank(card) >= lo && cardRank(card) <= hi,
  );
  const relativeMiddleExposure = clamp01(
    middle.length / Math.max(profile.length, 1),
  );

  const hasKey = profile.holding.some((card) => isKeyCard(card));
  const canForceWin =
    profile.isCurrentTopOutstanding || profile.isCurrentSecondOutstanding;
  const shortSuitTrapRisk =
    profile.length <= 2 && (hasKey || canForceWin)
      ? clamp01(1 - profile.length / 3)
      : 0;

  return { relativeMiddleExposure, shortSuitTrapRisk };
}

function buildSuitProfile(
  suit: Suit,
  context: PlayDecisionContext,
  known: ReadonlySet<CardCode>,
  voids: Readonly<Record<Suit, ReadonlySet<Seat>>>,
  firstLead: Readonly<Record<Suit, boolean>>,
  lit: ReadonlySet<CardCode>,
): SuitProfile {
  const holding = sortDesc(suitCards(context.hand, suit));
  const remainingRanksDesc = ALL_RANKS_DESC.filter(
    (rank) => !known.has(encodeCard(suit, rank)),
  );
  const myRanks = new Set(holding.map((card) => cardRank(card)));
  const myHighestRank = holding[0] === undefined ? null : cardRank(holding[0]);
  const mySecondHighestRank = holding[1] === undefined ? null : cardRank(holding[1]);
  const myThirdHighestRank = holding[2] === undefined ? null : cardRank(holding[2]);

  const isCurrentTopOutstanding =
    remainingRanksDesc.length > 0 && myRanks.has(remainingRanksDesc[0]!);
  const isCurrentSecondOutstanding =
    remainingRanksDesc.length > 1 && myRanks.has(remainingRanksDesc[1]!);
  const isCurrentThirdOutstanding =
    remainingRanksDesc.length > 2 && myRanks.has(remainingRanksDesc[2]!);

  const knownVoidSeats = new Set(
    [...(voids[suit] ?? [])].filter((seat) => seat !== context.seat),
  );

  const partial: SuitProfile = {
    suit,
    holding,
    length: holding.length,
    remainingRanksDesc,
    isCurrentTopOutstanding,
    isCurrentSecondOutstanding,
    isCurrentThirdOutstanding,
    myHighestRank,
    mySecondHighestRank,
    myThirdHighestRank,
    controlFeatures: null,
    escapeFeatures: null,
    trapFeatures: { relativeMiddleExposure: 0, shortSuitTrapRisk: 0 },
    knownVoidSeats,
    isVoid: holding.length === 0,
    isSingleton: holding.length === 1,
    lowCount: holding.filter((card) => cardRank(card) <= 7).length,
    relativeLowCount: 0,
    guardHonors: holding.filter((card) => cardRank(card) >= 12).length,
  };

  const escapeFeatures = calcSuitEscapeFeatures(partial);
  const controlFeatures = calcControlFeatures(partial, firstLead, lit);
  const trapFeatures = calcSuitTrapFeatures(partial);
  return {
    ...partial,
    controlFeatures,
    escapeFeatures,
    trapFeatures,
    relativeLowCount: escapeFeatures?.relativeLowCount ?? 0,
  };
}

function calcGlobalEscapeFeatures(
  profiles: Readonly<Record<Suit, SuitProfile>>,
): GlobalEscapeFeatures {
  const nonVoid = SUITS.map((suit) => profiles[suit]).filter(
    (profile) => !profile.isVoid,
  );

  const totalRelLow = nonVoid.reduce(
    (sum, profile) => sum + (profile.escapeFeatures?.relativeLowCount ?? 0),
    0,
  );
  const totalProtected = nonVoid.reduce(
    (sum, profile) => sum + (profile.escapeFeatures?.protectedRelativeLowCount ?? 0),
    0,
  );

  const lowSafetyTerm =
    totalRelLow > 0
      ? (totalProtected / totalRelLow) * Math.min(totalRelLow / 4, 1)
      : 0;

  const voidSuitCount = SUITS.filter((suit) => profiles[suit].isVoid).length;
  const shortSuitVoidScore = nonVoid.reduce(
    (sum, profile) => sum + (profile.escapeFeatures?.shortSuitVoidGrade ?? 0),
    0,
  );

  const discardSlots = Math.min(voidSuitCount + shortSuitVoidScore, 4);
  const discardPotentialTerm = discardSlots / 4;
  const staticEscapeScore = clamp(
    100 * (0.55 * lowSafetyTerm + 0.45 * discardPotentialTerm),
    0,
    100,
  );

  return {
    voidSuitCount,
    shortSuitVoidScore,
    discardSlots,
    lowSafetyTerm,
    discardPotentialTerm,
    staticEscapeScore,
    candidates: nonVoid.flatMap(
      (profile) => profile.escapeFeatures?.structuralLowCandidates ?? [],
    ),
    riskNotes: nonVoid.flatMap(
      (profile) => profile.escapeFeatures?.riskNotes ?? [],
    ),
  };
}

function calcTrapFeatures(
  profiles: Readonly<Record<Suit, SuitProfile>>,
  controlBySuit: Readonly<Record<Suit, number | null>>,
): TrapFeatures {
  const nonVoid = SUITS.map((suit) => profiles[suit]).filter(
    (profile) => !profile.isVoid,
  );
  const avgMiddle = average(
    nonVoid.map((profile) => profile.trapFeatures.relativeMiddleExposure),
  );
  const avgShortRisk = average(
    nonVoid.map((profile) => profile.trapFeatures.shortSuitTrapRisk),
  );

  const controlVals = Object.values(controlBySuit).filter(
    (value): value is number => value !== null,
  );
  const controlDeficit = controlVals.length > 0 ? 1 - average(controlVals) : 1;

  const activeEntries = nonVoid.reduce(
    (sum, profile) => sum + (profile.controlFeatures?.activeEntryControl ?? 0),
    0,
  );
  const entryDeficit = 1 - Math.min(activeEntries / 4, 1);

  const trapDanger = clamp01(
    0.35 * avgMiddle +
      0.3 * avgShortRisk +
      0.2 * controlDeficit +
      0.15 * entryDeficit,
  );

  return {
    middleExposure: avgMiddle,
    shortSuitTrapRisk: avgShortRisk,
    controlDeficit,
    entryDeficit,
    trapDanger,
    notes: [],
  };
}

function locateCard(
  card: CardCode,
  context: PlayDecisionContext,
): { location: KeyCardStatus['location']; collectedBy: Seat | null } {
  if (context.hand.includes(card)) return { location: 'MY_HAND', collectedBy: null };
  for (const seat of SEATS) {
    if ((context.capturedCards[seat] ?? []).includes(card)) {
      return { location: 'PLAYED', collectedBy: seat };
    }
  }
  if (observedPlays(context).some((play) => play.card === card)) {
    return { location: 'PLAYED', collectedBy: null };
  }
  const light = context.revealedLights?.find((entry) => entry.card === card);
  if (light !== undefined) {
    return { location: 'REVEALED_OTHER', collectedBy: null };
  }
  return { location: 'UNKNOWN', collectedBy: null };
}

function circleStatus(
  card: CardCode,
  context: PlayDecisionContext,
): CircleHatStatus {
  const captured = SEATS.some((seat) =>
    (context.capturedCards[seat] ?? []).includes(card),
  );
  const totalRemaining = captured ? 0 : 1;
  const inMyHand = context.hand.includes(card) ? 1 : 0;
  return {
    totalRemaining,
    inMyHand,
    outsideMyHand: totalRemaining - inMyHand,
  };
}

function heldStructureFor(
  cardId: KeyCardId,
  card: CardCode,
  profiles: Readonly<Record<Suit, SuitProfile>>,
  knownVoidSeats: Readonly<Record<Suit, ReadonlySet<Seat>>>,
): KeyCardHeldStructure {
  const profile = profiles[cardSuit(card)];
  const protection = profile.isCurrentTopOutstanding
    ? 1
    : profile.isCurrentSecondOutstanding
      ? 0.6
      : 0;

  const nestPigRisk =
    cardId === 'PIG_SQ'
      ? profile.length === 1
        ? 0.3
        : clamp01(1 - profile.length / 4)
      : 0;

  const sellPath = clamp01(
    (profile.isCurrentTopOutstanding ? 0.3 : 0) +
      (profile.isCurrentSecondOutstanding ? 0.2 : 0) +
      (profile.relativeLowCount > 0 ? 0.3 : 0) +
      (knownVoidSeats[cardSuit(card)]?.size ?? 0) * 0.1,
  );

  return { protection, nestPigRisk, sellPath };
}

function buildKeyCardFeatures(
  context: PlayDecisionContext,
  profiles: Readonly<Record<Suit, SuitProfile>>,
  voids: Readonly<Record<Suit, ReadonlySet<Seat>>>,
  firstLead: Readonly<Record<Suit, boolean>>,
): KeyCardFeatures {
  const keyCards = {} as Record<KeyCardId, KeyCardStatus>;
  const heldStructure: Partial<Record<KeyCardId, KeyCardHeldStructure>> = {};

  for (const card of [PIG, SHEEP, TRANSFORMER, HEART_A] as const) {
    const cardId = KEY_CARD_IDS[card];
    const located = locateCard(card, context);
    const light = context.revealedLights?.find((entry) => entry.card === card);
    const status: KeyCardStatus = {
      cardId,
      location: located.location,
      isHeldByMe: context.hand.includes(card),
      mySubmittedLight:
        statusLightForSeat(context, card) === context.seat &&
        (light === undefined || light.seat === context.seat),
      myRevealed: light?.seat === context.seat,
      revealedBy: light?.seat ?? null,
      isAuto: light?.isAuto ?? false,
      collectedBy: located.collectedBy,
    };
    keyCards[cardId] = status;
    if (status.isHeldByMe) {
      heldStructure[cardId] = heldStructureFor(cardId, card, profiles, voids);
    }
  }

  return {
    keyCards,
    pigCircle: circleStatus(PIG, context),
    sheepCircle: circleStatus(SHEEP, context),
    transformerHat: circleStatus(TRANSFORMER, context),
    heldStructure,
    firstLeadPlayed: firstLead,
    litHighCardsBySuit: litHighCardsBySuit(context),
    knownVoidSeats: voids,
  };
}

function statusLightForSeat(
  context: PlayDecisionContext,
  card: CardCode,
): Seat | null {
  const light = context.revealedLights?.find((entry) => entry.card === card);
  return light?.seat ?? null;
}

function canSweepHearts(
  handHearts: readonly CardCode[],
  outsideHearts: readonly CardCode[],
): boolean {
  const mine = sortDesc(handHearts).map((card) => cardRank(card));
  let outside = sortDesc(outsideHearts).map((card) => cardRank(card));
  while (mine.length > 0 && outside.length > 0) {
    const heart = mine.shift()!;
    if (heart <= outside[0]!) return false;
    /* Each winning heart drags at most one heart from each of three seats. */
    outside = outside.slice(0, Math.max(0, outside.length - Math.min(3, outside.length)));
  }
  return outside.length === 0;
}

function unseenHeartsOutside(
  context: PlayDecisionContext,
  known: ReadonlySet<CardCode>,
): CardCode[] {
  const own = new Set(context.hand);
  return Array.from({ length: 13 }, (_, index) => encodeCard('♥', index + 2)).filter(
    (card) => !own.has(card) && !known.has(card),
  );
}

function buildFullRedStructure(
  profiles: Readonly<Record<Suit, SuitProfile>>,
  context: PlayDecisionContext,
  known: ReadonlySet<CardCode>,
): FullRedStructureFeature {
  const hearts = profiles['♥'];
  const holding = hearts.holding;
  const ranks = new Set(holding.map((card) => cardRank(card)));
  const hasA = ranks.has(14);
  const hasK = ranks.has(13);
  const hasQ = ranks.has(12);
  const hasJ = ranks.has(11);

  const topSequence: number[] = [];
  for (const rank of hearts.remainingRanksDesc) {
    if (!ranks.has(rank)) break;
    topSequence.push(rank);
  }

  const missingHonors = [14, 13, 12, 11].filter((rank) => !ranks.has(rank));
  const outsideHearts = unseenHeartsOutside(context, known);
  const sweepFeasible =
    holding.length > 0 && canSweepHearts(holding, outsideHearts);

  let label: FullRedStructureFeature['label'];
  if (holding.length < 4 || (!hasA && !hasK)) {
    label = 'insufficient';
  } else if (
    (holding.length >= 5 && hasA && hasK && (hasQ || hasJ)) ||
    (holding.length >= 6 && hasA && hasK && topSequence.length >= 2)
  ) {
    label = 'strong-structure';
  } else if (holding.length >= 4 && hasA && hasK) {
    label = 'medium-structure';
  } else {
    label = 'weak-structure';
  }

  const note =
    label === 'strong-structure'
      ? '红桃控制链完整，具备收全红结构'
      : label === 'medium-structure'
        ? '红桃双顶张，需第三大张过关验证'
        : label === 'weak-structure'
          ? '红桃控制不足，只能尝试卖红或避红'
          : '红桃长度/顶张不足，不考虑收全红';

  return {
    heartsLength: holding.length,
    hasA,
    hasK,
    hasQ,
    hasJ,
    topSequence,
    missingHonors,
    label,
    sweepFeasible,
    note,
  };
}

function buildRoutes(
  profiles: Readonly<Record<Suit, SuitProfile>>,
  keyCardFeatures: KeyCardFeatures,
  fullRed: FullRedStructureFeature,
  context: PlayDecisionContext,
): HandRoutes {
  const routes: ControlRoute[] = [];
  const hearts = profiles['♥'];

  if (
    fullRed.heartsLength >= 4 &&
    (fullRed.hasA || fullRed.hasK) &&
    hearts.controlFeatures !== null
  ) {
    const controls = sortDesc(hearts.holding).slice(0, 3);
    routes.push({
      routeId: 'route-full-red',
      entryCards: controls.filter((card) => hearts.myHighestRank === cardRank(card)),
      controlCards: controls,
      targetSuit: '♥',
      exitCards: context.hand.filter((card) => cardSuit(card) !== '♥').slice(0, 3),
      requiredConditions: ['红桃控制链能按大小逐墩压过对手剩余红桃', '第三大张先过关'],
      failureConditions: ['探路张被更大红桃盖过', '对手先收走一张红桃'],
      resourceLedger: {
        controlsUsed: controls.length,
        entriesUsed: controls.length,
        exitsUsed: 0,
      },
    });
  }

  const allKeyCardsOwned =
    keyCardFeatures.keyCards.PIG_SQ.isHeldByMe &&
    keyCardFeatures.keyCards.SHEEP_DJ.isHeldByMe &&
    keyCardFeatures.keyCards.TRANSFORMER_C10.isHeldByMe &&
    keyCardFeatures.keyCards.HEART_A.isHeldByMe;
  if (allKeyCardsOwned && fullRed.label !== 'insufficient') {
    routes.push({
      routeId: 'route-slam',
      entryCards: [HEART_A],
      controlCards: [PIG, SHEEP, TRANSFORMER, HEART_A],
      targetSuit: null,
      exitCards: context.hand.filter((card) => !isKeyCard(card)).slice(0, 4),
      requiredConditions: ['同一人收齐猪、羊、变压器与全部红桃'],
      failureConditions: ['任意关键牌被其他座位收走'],
      resourceLedger: { controlsUsed: 4, entriesUsed: 1, exitsUsed: 0 },
    });
  }

  const spades = profiles['♠'];
  if (context.hand.includes(PIG)) {
    const shortMinor = (['♣', '♦'] as const).find(
      (suit) => profiles[suit].length > 0 && profiles[suit].length <= 2,
    );
    if (spades.length >= 4 || shortMinor !== undefined) {
      routes.push({
        routeId: 'route-pig-exit',
        entryCards: context.hand
          .filter((card) => cardRank(card) >= 13 && cardSuit(card) !== '♠')
          .slice(0, 2),
        controlCards: [PIG],
        targetSuit: null,
        exitCards: [...spades.holding],
        requiredConditions: ['先清短套制造缺门', '在敌方赢墩时垫掉猪'],
        failureConditions: ['短套未清完被迫领黑桃', '对手先逼出♠Q'],
        resourceLedger: { controlsUsed: 1, entriesUsed: 1, exitsUsed: spades.length },
      });
    }
  }

  if (!context.capturedCards[context.seat]?.includes(SHEEP)) {
    const diamonds = profiles['♦'];
    if (diamonds.isCurrentTopOutstanding || diamonds.isCurrentSecondOutstanding) {
      routes.push({
        routeId: 'route-sheep-capture',
        entryCards: diamonds.holding
          .filter((card) => cardRank(card) >= 13)
          .slice(0, 2),
        controlCards: diamonds.holding
          .filter((card) => cardRank(card) >= 12)
          .slice(0, 2),
        targetSuit: '♦',
        exitCards: diamonds.holding.filter((card) => cardRank(card) <= 10),
        requiredConditions: ['方块控制张能赢下带羊的墩'],
        failureConditions: ['羊被对手先收走', '控制张被亮牌限制无法首引'],
        resourceLedger: {
          controlsUsed: 1,
          entriesUsed: 1,
          exitsUsed: diamonds.length,
        },
      });
    }
  }

  for (const suit of SUITS) {
    const profile = profiles[suit];
    if (profile.isVoid || profile.controlFeatures === null) continue;
    if (
      !profile.isCurrentTopOutstanding &&
      !profile.isCurrentSecondOutstanding
    ) {
      continue;
    }
    routes.push({
      routeId: `route-control-${suit}`,
      entryCards: profile.holding
        .filter((card) => cardRank(card) >= 13)
        .slice(0, 2),
      controlCards: profile.holding.slice(0, 2),
      targetSuit: suit,
      exitCards: profile.escapeFeatures?.structuralLowCandidates ?? [],
      requiredConditions: [`${suit}仍有顶张/次顶张控制`],
      failureConditions: [`${suit}控制张被对手吃掉`],
      resourceLedger: {
        controlsUsed: 1,
        entriesUsed: 1,
        exitsUsed: profile.escapeFeatures?.relativeLowCount ?? 0,
      },
    });
  }

  const splittableControlPoints = routes.reduce(
    (sum, route) =>
      sum +
      route.controlCards.filter((card) => {
        const profile = profiles[cardSuit(card)];
        return profile.isCurrentTopOutstanding && profile.isCurrentSecondOutstanding;
      }).length,
    0,
  );
  const middleConsumptionOptions = context.hand.filter((card) => {
    const rank = cardRank(card);
    return rank >= 6 && rank <= 10;
  }).length;
  const fallbackRoutes = routes.filter(
    (route) => route.targetSuit !== null && route.exitCards.length > 0,
  ).length;
  const flexibilityScore = clamp01(
    0.25 * Math.min(routes.length / 4, 1) +
      0.25 * Math.min(splittableControlPoints / 3, 1) +
      0.25 * Math.min(middleConsumptionOptions / 3, 1) +
      0.25 * Math.min(fallbackRoutes / 2, 1),
  );

  return {
    routes,
    splittableControlPoints,
    alternativeRoutes: routes.length,
    middleConsumptionOptions,
    fallbackRoutes,
    flexibilityScore,
  };
}

function calcHandPhase(context: PlayDecisionContext): HandFeatures['phase'] {
  const completed = Math.floor(observedPlays(context).length / 4);
  if (context.hand.length <= 5 || completed >= 9) return 'endgame';
  if (completed <= 2) return 'opening';
  return 'middle';
}

/**
 * Pure hand-state analyser. This is the Phase-1 counterpart of the V1.4
 * `analyzeHand` entry point and never reads hidden cards.
 */
export function analyzeHand(context: PlayDecisionContext): HandFeatures {
  const known = allKnownCards(context);
  const voids = observedVoids(context);
  const firstLead = firstLeadPlayed(context);
  const lit = new Set(context.litCards);

  const suitProfiles = Object.fromEntries(
    SUITS.map((suit) => [
      suit,
      buildSuitProfile(suit, context, known, voids, firstLead, lit),
    ]),
  ) as Record<Suit, SuitProfile>;

  const controlBySuit = Object.fromEntries(
    SUITS.map((suit) => {
      const profile = suitProfiles[suit];
      const features = profile.controlFeatures;
      if (profile.isVoid || features === null) return [suit, null];
      return [
        suit,
        clamp01(
          0.3 * features.topCardControl +
            0.2 * features.consecutiveControl +
            0.2 * features.suitLengthControl +
            0.2 * features.activeEntryControl +
            0.1 * features.followEntryControl,
        ),
      ];
    }),
  ) as Record<Suit, number | null>;

  const controlVals = Object.values(controlBySuit).filter(
    (value): value is number => value !== null,
  );
  const controlScore =
    controlVals.length === 0 ? 0 : clamp(average(controlVals) * 100, 0, 100);

  const escapeFeatures = calcGlobalEscapeFeatures(suitProfiles);
  const trapFeatures = calcTrapFeatures(suitProfiles, controlBySuit);
  const keyCardFeatures = buildKeyCardFeatures(
    context,
    suitProfiles,
    voids,
    firstLead,
  );
  const fullRedStructure = buildFullRedStructure(suitProfiles, context, known);
  const routes = buildRoutes(
    suitProfiles,
    keyCardFeatures,
    fullRedStructure,
    context,
  );

  const slamAllLit =
    context.litCards.includes(PIG) &&
    context.litCards.includes(SHEEP) &&
    context.litCards.includes(TRANSFORMER) &&
    context.litCards.includes(HEART_A)
      ? true
      : false;

  return {
    suitProfiles,
    controlBySuit,
    controlScore,
    escapeFeatures,
    trapFeatures,
    keyCardFeatures,
    fullRedStructure,
    routes,
    slamAllLit,
    phase: calcHandPhase(context),
    tricksCompleted: Math.floor(observedPlays(context).length / 4),
    knownInfoVersion:
      (context.trickNumber ?? 1) * 100 + observedPlays(context).length,
    myHand: [...context.hand],
    capturedHearts: (context.capturedCards[context.seat] ?? []).filter(
      (card) => cardSuit(card) === '♥',
    ).length,
  };
}

/** All unseen cards, used by the world sampler. */
export function unseenCards(context: PlayDecisionContext): CardCode[] {
  const known = allKnownCards(context);
  return ALL_CARDS.filter((card) => !known.has(card) && !context.hand.includes(card));
}

export { SUITS, canSweepHearts, clamp01 };
