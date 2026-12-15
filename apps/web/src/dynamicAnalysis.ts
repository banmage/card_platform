import {
  ALL_CARDS,
  EMPTY_FIRST_LED_STATUS,
  HAND_SUIT_ORDER,
  HEART_A,
  KEY_CARD_NAMES,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardLabel,
  cardRank,
  cardSuit,
  getLegalCards,
  isKeyCard,
  type CardCode,
  type MatchGameState,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import {
  analyzeDynamicPlay,
  buildTaskPlan,
  canSweepHearts,
  type DynamicPlayAnalysis,
  type KeyCardId,
  type ProbabilityEstimate,
  type WeightedWorld,
} from '@card-platform/pig-strategy';

/**
 * Web view model for the「动态分析」dialog.
 *
 * It only receives the public match state plus the human seat's own hand. The
 * sampled worlds are produced by the strategy package from that same public
 * information, so the dialog never sees another seat's real hidden hand.
 *
 * The UI spec asks for a seat-centric, per-card view. The current strategy
 * model can support that for *holding* probabilities and full-heart/slam
 * events. Key-card capture and heart losses after the current trick are shown
 * as transparent holding-based estimates rather than calibrated future-play
 * probabilities.
 */

const SUITS: readonly Suit[] = HAND_SUIT_ORDER;
const OPPONENTS: readonly Seat[] = ['E', 'N', 'W'];
const SEAT_NAMES: Record<Seat, string> = {
  S: '南（我）',
  E: '东',
  N: '北',
  W: '西',
};
const FULL_RED_LABEL_TEXT: Record<string, string> = {
  'strong-structure': '强结构',
  'medium-structure': '中等结构',
  'weak-structure': '弱结构',
  insufficient: '不成立',
};
const KEY_LIST: readonly { readonly id: KeyCardId; readonly card: CardCode }[] = [
  { id: 'PIG_SQ', card: PIG },
  { id: 'SHEEP_DJ', card: SHEEP },
  { id: 'TRANSFORMER_C10', card: TRANSFORMER },
  { id: 'HEART_A', card: HEART_A },
];

/** Same heart values as packages/pig-domain/src/scoring.ts. */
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

export interface DynamicTaskRow {
  readonly index: number;
  readonly reason: string;
  readonly priority: number;
  readonly preferredSuits: readonly Suit[];
}

export interface DynamicHoldingSuit {
  readonly suit: Suit;
  readonly count: number;
}

export interface DynamicLikelyCard {
  readonly card: CardCode;
  readonly label: string;
  readonly probability: number;
}

export interface DynamicSeatHolding {
  readonly seat: Seat;
  readonly name: string;
  readonly isSelf: boolean;
  readonly total: number;
  readonly suits: readonly DynamicHoldingSuit[];
  readonly likely: readonly DynamicLikelyCard[];
}

export interface DynamicKeyCardRow {
  readonly id: KeyCardId;
  readonly name: string;
  /** Non-null when the card's location is already public or certain. */
  readonly known: string | null;
  readonly probabilities: readonly {
    readonly seat: Seat;
    readonly name: string;
    readonly probability: number;
  }[];
}

export interface DynamicProbabilityRow {
  readonly label: string;
  readonly estimate: ProbabilityEstimate;
}

export type DynamicTendency =
  | 'balanced'
  | 'lean'
  | 'strong'
  | 'near-lock'
  | 'locked'
  | 'played'
  | 'pending';

export type DynamicReliability = 'high' | 'medium' | 'low';

export interface DynamicExternalCard {
  readonly card: CardCode;
  readonly label: string;
  readonly suit: Suit;
  readonly rank: number;
  readonly isKey: boolean;
  readonly keyName: string | null;
  /** True when the card has already been played or its owner is public. */
  readonly isKnown: boolean;
  readonly isPlayed: boolean;
  readonly isPendingTrick: boolean;
  readonly statusLabel: string;
  readonly playedBy: Seat | null;
  readonly playedTrick: number | null;
  readonly capturedBy: Seat | null;
  readonly litBy: Seat | null;
  readonly isAutoLit: boolean;
  readonly probabilities: readonly {
    readonly seat: Seat;
    readonly name: string;
    readonly probability: number;
  }[];
  readonly mostLikely: string;
  readonly tendency: DynamicTendency;
  readonly tendencyLabel: string;
  readonly reliability: DynamicReliability;
  readonly reliabilityLabel: string;
  readonly evidence: readonly string[];
  readonly firstLead: string;
  readonly firstLeadKey: 'locked' | 'released' | 'pending' | 'played';
}

export interface DynamicSeatOutlook {
  readonly seat: Seat;
  readonly name: string;
  readonly isSelf: boolean;
  readonly fullHearts: ProbabilityEstimate;
  readonly slam: ProbabilityEstimate;
  /** Current holding probability for each key card, not a future capture claim. */
  readonly pig: number;
  readonly sheep: number;
  readonly transformer: number;
  /** Expected heart points from captured hearts plus hearts still in hand. */
  readonly heartsNegative: number;
}

export interface DynamicVoidCell {
  readonly seat: Seat;
  readonly name: string;
  readonly status: 'hard' | 'soft' | 'empty' | 'normal';
  readonly label: string;
  readonly count: number;
}

export interface DynamicVoidRow {
  readonly suit: Suit;
  readonly cells: readonly DynamicVoidCell[];
}

export interface DynamicHandCard {
  readonly card: CardCode;
  readonly label: string;
  readonly isKey: boolean;
  readonly keyName: string | null;
  readonly lit: boolean;
  readonly auto: boolean;
}

export interface DynamicHandGroup {
  readonly suit: Suit;
  readonly count: number;
  readonly cards: readonly DynamicHandCard[];
}

export interface DynamicRevealEntry {
  readonly card: CardCode;
  readonly label: string;
  readonly keyName: string;
  readonly seat: Seat;
  readonly name: string;
  readonly isAuto: boolean;
}

export interface DynamicRevealSummary {
  readonly activeCount: number;
  readonly autoCount: number;
  readonly totalCount: number;
  readonly allLit: boolean;
  readonly entries: readonly DynamicRevealEntry[];
}

export interface DynamicFirstLeadRow {
  readonly suit: Suit;
  readonly released: boolean;
  readonly litCards: readonly string[];
}

export interface DynamicAnalysisView {
  readonly modelVersion: string;
  readonly sampleCount: number;
  readonly structure: {
    readonly controlScore: number;
    readonly trapDanger: number;
    readonly escapeScore: number;
    readonly fullRedLabel: string;
    readonly fullRedNote: string;
  };
  readonly tasks: readonly DynamicTaskRow[];
  readonly noTasks: string | null;
  readonly holdings: readonly DynamicSeatHolding[];
  readonly keyCards: readonly DynamicKeyCardRow[];
  readonly scoreRows: readonly DynamicProbabilityRow[];
  readonly riskRows: readonly DynamicProbabilityRow[];
  readonly externalCards: readonly DynamicExternalCard[];
  readonly seatOutlooks: readonly DynamicSeatOutlook[];
  readonly voidMatrix: readonly DynamicVoidRow[];
  readonly myHandGroups: readonly DynamicHandGroup[];
  readonly reveal: DynamicRevealSummary;
  readonly firstLeadBySuit: readonly DynamicFirstLeadRow[];
  readonly counts: {
    readonly externalTotal: number;
    readonly externalPlayed: number;
    readonly externalRemaining: number;
    readonly externalKey: number;
  };
  readonly probabilityMode: string;
  readonly privacyNote: string;
  readonly note: string;
}

interface WorldWeightTables {
  readonly suitWeights: Record<Seat, Record<Suit, number>>;
  readonly cardWeights: Map<CardCode, Map<Seat, number>>;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function heartsOf(cards: readonly CardCode[]): CardCode[] {
  return cards.filter((card) => cardSuit(card) === '♥');
}

function heartPoints(cards: readonly CardCode[], doubled: boolean): number {
  const multiplier = doubled ? 2 : 1;
  return cards.reduce((sum, card) => {
    if (cardSuit(card) !== '♥') return sum;
    return sum + (HEART_VALUES[cardRank(card)] ?? 0) * multiplier;
  }, 0);
}

function estimateProbability(
  values: readonly number[],
  weights: readonly number[],
  modelVersion: string,
): ProbabilityEstimate {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) {
    return {
      value: 0,
      sampleCount: values.length,
      ci95: [0, 0],
      quality: 'SOFT',
      modelVersion,
    };
  }
  let mean = 0;
  for (let index = 0; index < values.length; index += 1) {
    mean += values[index]! * weights[index]!;
  }
  mean /= total;
  const variance =
    values.reduce((sum, value, index) => {
      const delta = value - mean;
      return sum + weights[index]! * delta * delta;
    }, 0) / total;
  const error = 1.96 * Math.sqrt(variance / Math.max(values.length, 1));
  return {
    value: clamp01(mean),
    sampleCount: values.length,
    ci95: [clamp01(mean - error), clamp01(mean + error)],
    quality: 'SOFT',
    modelVersion,
  };
}

function buildPlayContext(state: MatchGameState): PlayDecisionContext | null {
  if (state.hand.length === 0) return null;

  const litCards = state.litCards.map(({ card }) => card);
  const legalCards =
    state.currentTrick.length <= 3
      ? getLegalCards(
          state.hand,
          state.currentTrick,
          litCards,
          state.firstLedSuitStatus ?? EMPTY_FIRST_LED_STATUS,
        )
      : [...state.hand];

  return {
    seat: 'S',
    hand: state.hand,
    legalCards,
    currentTrick: state.currentTrick,
    capturedCards: state.capturedCards,
    litCards,
    redDoubled: litCards.includes(HEART_A),
    teamScores: state.teamScores,
    totalPigHeads: state.totalPigHeads,
    wins: state.wins,
    roundNumber: state.roundNumber,
    dealNumber: state.dealNumber,
    trickNumber: state.trickNumber,
    firstLedSuitStatus: state.firstLedSuitStatus ?? EMPTY_FIRST_LED_STATUS,
    playedCards: state.playedCards,
    handCounts: state.handCounts,
    leaderSeat: state.leaderSeat,
    lightingStatus: state.lightingStatus,
    revealedLights: state.litCards,
  };
}

function isKnownCard(card: CardCode, context: PlayDecisionContext): boolean {
  if (context.hand.includes(card)) return true;
  if ((context.playedCards ?? []).some((play) => play.card === card)) return true;
  if (context.currentTrick.some((play) => play.card === card)) return true;
  return SEATS.some((seat) =>
    (context.capturedCards[seat] ?? []).includes(card),
  );
}

function buildLikelyCards(
  seat: Seat,
  context: PlayDecisionContext,
  cardWeights: ReadonlyMap<CardCode, ReadonlyMap<Seat, number>>,
  totalWeight: number,
): DynamicLikelyCard[] {
  const likely: DynamicLikelyCard[] = [];
  for (const [card, bySeat] of cardWeights) {
    if (isKnownCard(card, context)) continue;
    if (isKeyCard(card)) continue;
    const probability = (bySeat.get(seat) ?? 0) / totalWeight;
    if (probability < 0.42) continue;
    likely.push({ card, label: cardLabel(card), probability });
  }
  likely.sort(
    (left, right) =>
      right.probability - left.probability ||
      cardRank(right.card) - cardRank(left.card),
  );
  return likely.slice(0, 4);
}

function collectWorldWeights(analysis: DynamicPlayAnalysis): WorldWeightTables {
  const suitWeights = Object.fromEntries(
    SEATS.map((seat) => [
      seat,
      Object.fromEntries(SUITS.map((suit) => [suit, 0])) as Record<Suit, number>,
    ]),
  ) as Record<Seat, Record<Suit, number>>;
  const cardWeights = new Map<CardCode, Map<Seat, number>>();

  for (const entry of analysis.worlds) {
    if (entry.weight <= 0) continue;
    for (const seat of SEATS) {
      for (const card of entry.world.hands[seat] ?? []) {
        suitWeights[seat][cardSuit(card)] += entry.weight;
        let bySeat = cardWeights.get(card);
        if (bySeat === undefined) {
          bySeat = new Map<Seat, number>();
          cardWeights.set(card, bySeat);
        }
        bySeat.set(seat, (bySeat.get(seat) ?? 0) + entry.weight);
      }
    }
  }

  return { suitWeights, cardWeights };
}

function buildHoldings(
  context: PlayDecisionContext,
  weights: WorldWeightTables,
  totalWeight: number,
): DynamicSeatHolding[] {
  const { suitWeights, cardWeights } = weights;
  return SEATS.map((seat) => {
    const isSelf = seat === context.seat;
    return {
      seat,
      name: SEAT_NAMES[seat],
      isSelf,
      total: isSelf
        ? context.hand.length
        : SUITS.reduce((sum, suit) => sum + suitWeights[seat][suit] / totalWeight, 0),
      suits: SUITS.map((suit) => ({
        suit,
        count: isSelf
          ? context.hand.filter((card) => cardSuit(card) === suit).length
          : suitWeights[seat][suit] / totalWeight,
      })),
      likely: isSelf
        ? []
        : buildLikelyCards(seat, context, cardWeights, totalWeight),
    };
  });
}

function buildKeyCards(
  analysis: DynamicPlayAnalysis,
  totalWeight: number,
): DynamicKeyCardRow[] {
  return KEY_LIST.map(({ id, card }) => {
    const status = analysis.features.keyCardFeatures.keyCards[id];
    let known: string | null = null;
    if (status.location === 'MY_HAND') {
      known = status.myRevealed ? '已亮·我（在我手中）' : '在我手中';
    } else if (status.location === 'PLAYED') {
      known = status.collectedBy
        ? `已由${SEAT_NAMES[status.collectedBy]}收走`
        : '已打出';
    } else if (status.location === 'REVEALED_OTHER') {
      known = status.revealedBy
        ? `${status.isAuto ? '自动亮' : '已亮'}：${SEAT_NAMES[status.revealedBy]}`
        : '已亮';
    }

    const probabilities = known !== null
      ? []
      : SEATS.map((seat) => {
          let weight = 0;
          for (const entry of analysis.worlds) {
            if (entry.weight <= 0) continue;
            if ((entry.world.hands[seat] ?? []).includes(card)) {
              weight += entry.weight;
            }
          }
          return {
            seat,
            name: SEAT_NAMES[seat],
            probability: weight / totalWeight,
          };
        });

    return {
      id,
      name: KEY_CARD_NAMES[card] ?? cardLabel(card),
      known,
      probabilities,
    };
  });
}

function canSeatSweepAllHearts(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): boolean {
  const own = {
    hand: heartsOf(world.world.hands[seat] ?? []),
    captured: heartsOf(context.capturedCards[seat] ?? []),
  };
  const outside: CardCode[] = [];
  for (const other of SEATS) {
    if (other === seat) continue;
    outside.push(...heartsOf(world.world.hands[other] ?? []));
    outside.push(...heartsOf(context.capturedCards[other] ?? []));
  }
  if (outside.length === 0) {
    return own.hand.length + own.captured.length === 13;
  }
  return (
    canSweepHearts(own.hand, outside) &&
    own.hand.length + own.captured.length + outside.length === 13
  );
}

function canSeatSlam(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): boolean {
  if (!canSeatSweepAllHearts(context, world, seat)) return false;
  return [PIG, SHEEP, TRANSFORMER].every((card) => {
    if ((context.capturedCards[seat] ?? []).includes(card)) return true;
    if (seat === context.seat && context.hand.includes(card)) return true;
    return (world.world.hands[seat] ?? []).includes(card);
  });
}

function keyHoldingProbability(
  card: CardCode,
  seat: Seat,
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  totalWeight: number,
): number {
  if ((context.capturedCards[seat] ?? []).includes(card)) return 1;
  if (
    SEATS.some(
      (other) =>
        other !== seat && (context.capturedCards[other] ?? []).includes(card),
    )
  ) {
    return 0;
  }
  const alreadyPlayed =
    (context.playedCards ?? []).some((play) => play.card === card) ||
    context.currentTrick.some((play) => play.card === card);
  if (alreadyPlayed) return 0;

  let weight = 0;
  for (const entry of analysis.worlds) {
    if (entry.weight <= 0) continue;
    if ((entry.world.hands[seat] ?? []).includes(card)) {
      weight += entry.weight;
    }
  }
  return weight / totalWeight;
}

function buildSeatOutlooks(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  totalWeight: number,
): DynamicSeatOutlook[] {
  const weights = analysis.worlds.map((entry) => entry.weight);
  const { modelVersion } = analysis.probabilities;
  const redDoubled = context.redDoubled === true;
  return SEATS.map((seat) => {
    const fullValues = analysis.worlds.map((entry) =>
      canSeatSweepAllHearts(context, entry, seat) ? 1 : 0,
    );
    const slamValues = analysis.worlds.map((entry) =>
      canSeatSlam(context, entry, seat) ? 1 : 0,
    );

    let heartTotal = 0;
    let heartWeight = 0;
    for (const entry of analysis.worlds) {
      if (entry.weight <= 0) continue;
      const cards = [
        ...(context.capturedCards[seat] ?? []),
        ...(entry.world.hands[seat] ?? []),
      ];
      heartTotal += entry.weight * heartPoints(cards, redDoubled);
      heartWeight += entry.weight;
    }

    return {
      seat,
      name: SEAT_NAMES[seat],
      isSelf: seat === context.seat,
      fullHearts: estimateProbability(fullValues, weights, modelVersion),
      slam: estimateProbability(slamValues, weights, modelVersion),
      pig: keyHoldingProbability(PIG, seat, context, analysis, totalWeight),
      sheep: keyHoldingProbability(SHEEP, seat, context, analysis, totalWeight),
      transformer: keyHoldingProbability(
        TRANSFORMER,
        seat,
        context,
        analysis,
        totalWeight,
      ),
      heartsNegative:
        heartWeight > 0
          ? heartTotal / heartWeight
          : heartPoints(context.capturedCards[seat] ?? [], redDoubled),
    };
  });
}

function tendencyFor(probability: number): {
  tendency: DynamicTendency;
  label: string;
} {
  if (probability >= 0.95) return { tendency: 'near-lock', label: '接近锁定' };
  if (probability >= 0.7) return { tendency: 'strong', label: '强偏向' };
  if (probability >= 0.45) return { tendency: 'lean', label: '偏向' };
  return { tendency: 'balanced', label: '均衡' };
}

function mostLikelyLabel(
  probabilities: readonly { seat: Seat; name: string; probability: number }[],
  threshold = 0.05,
): string {
  const sorted = [...probabilities].sort(
    (left, right) => right.probability - left.probability,
  );
  const top = sorted[0];
  if (top === undefined) return '—';
  const tied = sorted.filter(
    (entry) => entry.probability > 0 && top.probability - entry.probability <= threshold,
  );
  return tied.length > 0 ? tied.map((entry) => entry.name).join(' / ') : '—';
}

function firstLeadForCard(
  card: CardCode,
  lit: boolean,
  played: boolean,
  firstLeadPlayed: Readonly<Record<Suit, boolean>>,
): { text: string; key: DynamicExternalCard['firstLeadKey'] } {
  if (played) return { text: '已打出', key: 'played' };
  if (firstLeadPlayed[cardSuit(card)]) {
    return { text: '已解除', key: 'released' };
  }
  if (lit) return { text: '首轮锁生效', key: 'locked' };
  return { text: '未首引', key: 'pending' };
}

function buildExternalCards(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  weights: WorldWeightTables,
  totalWeight: number,
): DynamicExternalCard[] {
  const myOwned = new Set<CardCode>(context.hand);
  for (const play of context.playedCards ?? []) {
    if (play.seat === context.seat) myOwned.add(play.card);
  }
  for (const play of context.currentTrick) {
    if (play.seat === context.seat) myOwned.add(play.card);
  }

  const playedByCard = new Map<CardCode, { seat: Seat; trick: number }>();
  (context.playedCards ?? []).forEach((play, index) => {
    playedByCard.set(play.card, {
      seat: play.seat,
      trick: Math.floor(index / 4) + 1,
    });
  });
  context.currentTrick.forEach((play) => {
    if (!playedByCard.has(play.card)) {
      playedByCard.set(play.card, {
        seat: play.seat,
        trick: context.trickNumber ?? 1,
      });
    }
  });

  const capturedByCard = new Map<CardCode, Seat>();
  for (const seat of SEATS) {
    for (const card of context.capturedCards[seat] ?? []) {
      capturedByCard.set(card, seat);
    }
  }
  const litByCard = new Map<CardCode, { seat: Seat; isAuto: boolean }>();
  for (const light of context.revealedLights ?? []) {
    litByCard.set(light.card, { seat: light.seat, isAuto: light.isAuto });
  }

  const hardVoids = analysis.features.keyCardFeatures.knownVoidSeats;
  const firstLeadPlayed = analysis.features.keyCardFeatures.firstLeadPlayed;

  return ALL_CARDS.filter((card) => !myOwned.has(card))
    .map((card) => {
      const suit = cardSuit(card);
      const play = playedByCard.get(card);
      const capturedBy = capturedByCard.get(card) ?? null;
      const light = litByCard.get(card);
      const pendingTrick =
        play !== undefined &&
        capturedBy === null &&
        context.currentTrick.some((entry) => entry.card === card);
      const knownOwner = capturedBy ?? (light !== undefined && play === undefined ? light.seat : null);

      const rawProbabilities = OPPONENTS.map((seat) => {
        let weight = 0;
        if (knownOwner === seat) {
          weight = totalWeight;
        } else if (knownOwner === null && !pendingTrick) {
          weight = weights.cardWeights.get(card)?.get(seat) ?? 0;
        }
        return {
          seat,
          name: SEAT_NAMES[seat],
          probability: totalWeight > 0 ? weight / totalWeight : 0,
        };
      });

      const top = rawProbabilities.reduce(
        (best, entry) => (entry.probability > best.probability ? entry : best),
        rawProbabilities[0]!,
      );
      const tendency =
        knownOwner !== null
          ? { tendency: 'locked' as const, label: '锁定' }
          : pendingTrick
            ? { tendency: 'pending' as const, label: '待定' }
            : tendencyFor(top.probability);

      const voidSeats = OPPONENTS.filter((seat) => hardVoids[suit]?.has(seat));
      const evidence: string[] = [];
      if (play) {
        evidence.push(`已打出·${SEAT_NAMES[play.seat]}·第${play.trick}墩`);
      }
      if (capturedBy) {
        evidence.push(`赢家·${SEAT_NAMES[capturedBy]}`);
      } else if (pendingTrick) {
        evidence.push('本墩待结算');
      }
      if (light) {
        evidence.push(`${light.isAuto ? '自动亮' : '已亮'}·${SEAT_NAMES[light.seat]}`);
      }
      if (isKeyCard(card)) {
        evidence.push('关键牌');
      }
      if (voidSeats.length > 0) {
        evidence.push(`硬缺·${voidSeats.map((seat) => SEAT_NAMES[seat]).join('/')}`);
      }
      if (knownOwner === null && !pendingTrick) {
        evidence.push(voidSeats.length > 0 ? '硬约束推断' : '采样推断');
      }

      const reliability: DynamicReliability =
        knownOwner !== null || pendingTrick
          ? 'high'
          : voidSeats.length > 0 || isKeyCard(card)
            ? 'medium'
            : 'low';

      let statusLabel = '未打出';
      if (play) {
        statusLabel = pendingTrick
          ? `已打出·${SEAT_NAMES[play.seat]}·本墩未结算`
          : `已打出·${SEAT_NAMES[play.seat]}·第${play.trick}墩`;
      } else if (light) {
        statusLabel = `已亮·${SEAT_NAMES[light.seat]}${light.isAuto ? '（自动亮）' : ''}·未打出`;
      }

      const mostLikely =
        knownOwner !== null
          ? SEAT_NAMES[knownOwner]
          : pendingTrick
            ? '本墩待定'
            : mostLikelyLabel(rawProbabilities);
      const firstLead = firstLeadForCard(
        card,
        light !== undefined,
        play !== undefined,
        firstLeadPlayed,
      );

      return {
        card,
        label: cardLabel(card),
        suit,
        rank: cardRank(card),
        isKey: isKeyCard(card),
        keyName: KEY_CARD_NAMES[card] ?? null,
        isKnown: knownOwner !== null || pendingTrick,
        isPlayed: play !== undefined,
        isPendingTrick: pendingTrick,
        statusLabel,
        playedBy: play?.seat ?? null,
        playedTrick: play?.trick ?? null,
        capturedBy,
        litBy: light?.seat ?? null,
        isAutoLit: light?.isAuto ?? false,
        probabilities: rawProbabilities,
        mostLikely,
        tendency: tendency.tendency,
        tendencyLabel: tendency.label,
        reliability,
        reliabilityLabel:
          reliability === 'high' ? '高' : reliability === 'medium' ? '中' : '低',
        evidence,
        firstLead: firstLead.text,
        firstLeadKey: firstLead.key,
      };
    })
    .sort(
      (left, right) =>
        SUITS.indexOf(left.suit) - SUITS.indexOf(right.suit) ||
        right.rank - left.rank,
    );
}

function buildVoidMatrix(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  weights: WorldWeightTables,
  totalWeight: number,
): DynamicVoidRow[] {
  const hardVoids = analysis.features.keyCardFeatures.knownVoidSeats;
  return SUITS.map((suit) => ({
    suit,
    cells: OPPONENTS.map((seat) => {
      const count = weights.suitWeights[seat][suit] / totalWeight;
      if ((context.handCounts?.[seat] ?? 0) === 0) {
        return {
          seat,
          name: SEAT_NAMES[seat],
          status: 'empty' as const,
          label: '—',
          count,
        };
      }
      if (hardVoids[suit]?.has(seat)) {
        return {
          seat,
          name: SEAT_NAMES[seat],
          status: 'hard' as const,
          label: '硬缺',
          count: 0,
        };
      }
      if (count < 0.25) {
        return {
          seat,
          name: SEAT_NAMES[seat],
          status: 'soft' as const,
          label: '软缺',
          count,
        };
      }
      return {
        seat,
        name: SEAT_NAMES[seat],
        status: 'normal' as const,
        label: count.toFixed(1),
        count,
      };
    }),
  }));
}

function buildMyHandGroups(context: PlayDecisionContext): DynamicHandGroup[] {
  const lightByCard = new Map<CardCode, { isAuto: boolean }>();
  for (const light of context.revealedLights ?? []) {
    lightByCard.set(light.card, { isAuto: light.isAuto });
  }
  return SUITS.map((suit) => {
    const cards = context.hand
      .filter((card) => cardSuit(card) === suit)
      .sort((left, right) => cardRank(right) - cardRank(left));
    return {
      suit,
      count: cards.length,
      cards: cards.map((card) => {
        const light = lightByCard.get(card);
        return {
          card,
          label: cardLabel(card),
          isKey: isKeyCard(card),
          keyName: KEY_CARD_NAMES[card] ?? null,
          lit: light !== undefined,
          auto: light?.isAuto ?? false,
        };
      }),
    };
  }).filter((group) => group.count > 0);
}

function buildRevealSummary(context: PlayDecisionContext): DynamicRevealSummary {
  const entries = (context.revealedLights ?? []).map((light) => ({
    card: light.card,
    label: cardLabel(light.card),
    keyName: KEY_CARD_NAMES[light.card] ?? cardLabel(light.card),
    seat: light.seat,
    name: SEAT_NAMES[light.seat],
    isAuto: light.isAuto,
  }));
  const activeCount = entries.filter((entry) => !entry.isAuto).length;
  const autoCount = entries.length - activeCount;
  const litSet = new Set(entries.map((entry) => entry.card));
  return {
    activeCount,
    autoCount,
    totalCount: entries.length,
    allLit: KEY_LIST.every(({ card }) => litSet.has(card)),
    entries,
  };
}

function buildFirstLeadRows(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
): DynamicFirstLeadRow[] {
  return SUITS.map((suit) => ({
    suit,
    released: analysis.features.keyCardFeatures.firstLeadPlayed[suit] === true,
    litCards: (context.revealedLights ?? [])
      .filter((light) => cardSuit(light.card) === suit)
      .map((light) => cardLabel(light.card)),
  }));
}

/**
 * Build the dialog view model. Returns null outside the play phase or when the
 * viewer's own hand is unavailable (for example a four-AI spectator table).
 */
export function buildDynamicAnalysisView(
  state: MatchGameState,
): DynamicAnalysisView | null {
  if (state.phase !== 'PLAYING') return null;
  const context = buildPlayContext(state);
  if (context === null) return null;

  const analysis = analyzeDynamicPlay(context, { sampleCount: 48 });
  const plan = buildTaskPlan(context);
  const rawTotal = analysis.worlds.reduce((sum, entry) => sum + entry.weight, 0);
  const totalWeight = rawTotal > 0 ? rawTotal : 1;
  const { features, probabilities } = analysis;
  const weights = collectWorldWeights(analysis);
  const externalCards = buildExternalCards(
    context,
    analysis,
    weights,
    totalWeight,
  );
  const externalPlayed = externalCards.filter((card) => card.isPlayed).length;

  return {
    modelVersion: probabilities.modelVersion,
    sampleCount: analysis.worlds.length,
    structure: {
      controlScore: features.controlScore,
      trapDanger: features.trapFeatures.trapDanger,
      escapeScore: features.escapeFeatures.staticEscapeScore,
      fullRedLabel:
        FULL_RED_LABEL_TEXT[features.fullRedStructure.label] ??
        features.fullRedStructure.label,
      fullRedNote: features.fullRedStructure.note,
    },
    tasks: plan.tasks.map((task, index) => ({
      index: index + 1,
      reason: task.reason,
      priority: task.priority,
      preferredSuits: task.preferredSuits,
    })),
    noTasks: plan.tasks.length === 0 ? '无活动任务，按常规策略出牌' : null,
    holdings: buildHoldings(context, weights, totalWeight),
    keyCards: buildKeyCards(analysis, totalWeight),
    scoreRows: [
      { label: '自身收全红', estimate: probabilities.pSelfFullHearts },
      { label: '自身满贯', estimate: probabilities.pSelfSlam },
      { label: '自身收猪', estimate: probabilities.pSelfCapturesPig },
      { label: '自身收羊', estimate: probabilities.pSelfCapturesSheep },
      { label: '自身收变压器', estimate: probabilities.pSelfCapturesTransformer },
      { label: '队友收全红', estimate: probabilities.pTeammateFullHearts },
    ],
    riskRows: [
      { label: '任一对手全红', estimate: probabilities.pAnyOpponentFullHearts },
      { label: '任一对手满贯', estimate: probabilities.pAnyOpponentSlam },
      { label: '自身窝猪', estimate: probabilities.pSelfNestPig },
      { label: '下一墩被迫接分', estimate: probabilities.pSelfForcedCaptureNextTrick },
      { label: '后续坏接分', estimate: probabilities.pSelfBadCaptureRemaining },
    ],
    externalCards,
    seatOutlooks: buildSeatOutlooks(context, analysis, totalWeight),
    voidMatrix: buildVoidMatrix(context, analysis, weights, totalWeight),
    myHandGroups: buildMyHandGroups(context),
    reveal: buildRevealSummary(context),
    firstLeadBySuit: buildFirstLeadRows(context, analysis),
    counts: {
      externalTotal: externalCards.length,
      externalPlayed,
      externalRemaining: externalCards.length - externalPlayed,
      externalKey: externalCards.filter((card) => card.isKey).length,
    },
    probabilityMode:
      analysis.evidence.softActions.length > 0
        ? '公开信息 + 软信号'
        : '公开信息 + 南家手牌',
    privacyNote:
      '只使用公开牌局信息与南家手牌；不含其他玩家暗牌或未公开亮牌。',
    note:
      '概率来自公开信息与南家手牌的确定性采样，属于结构估计（SOFT），' +
      '不是真实暗牌，也不覆盖规则引擎与硬规则。合法出牌、计分和胜负仍以规则引擎为准。',
  };
}
