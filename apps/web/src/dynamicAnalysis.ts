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
  isScoringCard,
  slamRoundScores,
  teamForSeat,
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
  estimateFinalSheepShares,
  knownPlayedSet,
  projectTrickWinner,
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
const HEART_CARDS: readonly CardCode[] = ALL_CARDS.filter(
  (card) => cardSuit(card) === '♥',
);
const GOODS_CARDS: readonly CardCode[] = [PIG, SHEEP, TRANSFORMER];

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

export type DynamicFirstLeadKey = 'locked' | 'released' | 'pending' | 'played';

export interface DynamicKeyCardRow {
  readonly id: KeyCardId;
  readonly card: CardCode;
  readonly label: string;
  readonly suit: Suit;
  readonly name: string;
  readonly isLit: boolean;
  readonly isAutoLit: boolean;
  readonly firstLead: string;
  readonly firstLeadKey: DynamicFirstLeadKey;
  /** Seat that originally held the card, when public/certain. */
  readonly originalHolder: Seat | null;
  /** Seat that has finally collected the card; null while unassigned. */
  readonly finalOwner: Seat | null;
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

export type DynamicCertaintyLevel = 'high' | 'medium' | 'low';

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
  readonly certainty: number;
  readonly certaintyLevel: DynamicCertaintyLevel;
  readonly certaintyLabel: string;
  readonly evidence: readonly string[];
  readonly firstLead: string;
  readonly firstLeadKey: DynamicFirstLeadKey;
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
  /** Sampled final-ownership probability for pig/sheep/transformer. */
  readonly finalPig: number;
  readonly finalSheep: number;
  readonly finalTransformer: number;
  /** Public captured hearts and key scoring cards (pig/sheep/transformer). */
  readonly captured: readonly {
    readonly card: CardCode;
    readonly label: string;
    readonly keyName: string | null;
    readonly isHeart: boolean;
  }[];
  /** Expected heart points from captured hearts plus hearts still in hand. */
  readonly heartsNegative: number;
  /** Expected deal score under sampled current holdings and light rules. */
  readonly scoreEstimate: number;
}

export interface DynamicStructureMetric {
  readonly id: 'control' | 'trap' | 'escape';
  readonly label: string;
  readonly value: number;
  readonly displayValue: string;
  readonly scaleMax: number;
  readonly scaleLabel: string;
  readonly barPercent: number;
  readonly note: string;
}

export interface DynamicFullRedEntry {
  readonly id: 'total' | 'ph0' | 'ph1' | 'phA' | 'phB' | 'phT';
  readonly label: string;
  readonly description: string;
  readonly estimate: ProbabilityEstimate;
}

export interface DynamicHeartFullRed {
  readonly label: string;
  readonly note: string;
  readonly heartsLength: number;
  readonly honorsLabel: string;
  readonly missingHonorsLabel: string;
  readonly topSequenceLabel: string;
  readonly sweepFeasible: boolean;
  readonly total: ProbabilityEstimate;
  readonly ph0: ProbabilityEstimate;
  readonly ph1: ProbabilityEstimate;
  readonly phA: ProbabilityEstimate;
  readonly phB: ProbabilityEstimate;
  readonly phT: ProbabilityEstimate;
  readonly entries: readonly DynamicFullRedEntry[];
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
  readonly lit: boolean;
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
  readonly viewerSeat: Seat;
  readonly structure: {
    readonly controlScore: number;
    readonly trapDanger: number;
    readonly escapeScore: number;
    readonly fullRedLabel: string;
    readonly fullRedNote: string;
    readonly metrics: readonly DynamicStructureMetric[];
  };
  readonly heartFullRed: DynamicHeartFullRed;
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
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  totalWeight: number,
): DynamicKeyCardRow[] {
  const firstLeadPlayed = analysis.features.keyCardFeatures.firstLeadPlayed;
  return KEY_LIST.map(({ id, card }) => {
    const status = analysis.features.keyCardFeatures.keyCards[id];
    const isLit = (context.revealedLights ?? []).some(
      (light) => light.card === card,
    );
    const firstLead = firstLeadForCard(
      card,
      isLit,
      status.location === 'PLAYED',
      firstLeadPlayed,
    );
    const playedSeat =
      (context.playedCards ?? []).find((play) => play.card === card)?.seat ??
      context.currentTrick.find((play) => play.card === card)?.seat ??
      null;
    let originalHolder: Seat | null = null;
    if (status.location === 'MY_HAND') {
      originalHolder = context.seat;
    } else if (status.location === 'PLAYED') {
      originalHolder = playedSeat ?? status.collectedBy;
    } else if (status.location === 'REVEALED_OTHER') {
      originalHolder = status.revealedBy;
    }
    const finalOwner =
      status.location === 'PLAYED' ? status.collectedBy : null;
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
      card,
      label: cardLabel(card),
      suit: cardSuit(card),
      name: KEY_CARD_NAMES[card] ?? cardLabel(card),
      isLit,
      isAutoLit: status.isAuto,
      firstLead: firstLead.text,
      firstLeadKey: firstLead.key,
      originalHolder,
      finalOwner,
      known,
      probabilities,
    };
  });
}

function pendingTrickWinner(context: PlayDecisionContext): {
  readonly winner: Seat;
  readonly probability: number;
} | null {
  if (context.currentTrick.length === 0) return null;
  return projectTrickWinner(
    context,
    context.currentTrick,
    knownPlayedSet(context.playedCards ?? [], context.capturedCards),
  );
}

function heartAccountingForSeat(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): { outside: CardCode[]; pendingOwn: CardCode[] } {
  const outside: CardCode[] = [];
  for (const other of SEATS) {
    if (other === seat) continue;
    outside.push(...heartsOf(world.world.hands[other] ?? []));
    outside.push(...heartsOf(context.capturedCards[other] ?? []));
  }

  /*
   * Current-trick hearts are not in any hand or captured pile yet. If the
   * projected winner is this seat, they are already as good as captured;
   * otherwise they still belong to the outside. Leaving all of them outside
   * made a finished full red show 0% in the middle of the last heart trick.
   */
  const trickHearts = heartsOf(context.currentTrick.map((play) => play.card));
  const projection = pendingTrickWinner(context);
  if (
    projection !== null &&
    projection.winner === seat &&
    projection.probability >= 0.999
  ) {
    return { outside, pendingOwn: trickHearts };
  }
  outside.push(...trickHearts);
  return { outside, pendingOwn: [] };
}

/**
 * Public-information check for a completed heart sweep. When all 13 hearts are
 * already captured, held, or sitting in a trick this seat is winning, no card
 * can escape and the structural label must say so instead of "不成立" merely
 * because the hand itself no longer contains hearts.
 */
function heartCompletionForSeat(
  context: PlayDecisionContext,
  seat: Seat,
): { readonly complete: boolean; readonly hearts: CardCode[] } {
  const captured = heartsOf(context.capturedCards[seat] ?? []);
  const hand = seat === context.seat ? heartsOf(context.hand) : [];
  const trickHearts = heartsOf(context.currentTrick.map((play) => play.card));
  const projection = pendingTrickWinner(context);
  const pendingOwn =
    projection !== null &&
    projection.winner === seat &&
    projection.probability >= 0.999
      ? trickHearts
      : [];
  const hearts = [...captured, ...pendingOwn, ...hand];
  return { complete: hearts.length === 13, hearts };
}

function fullRedWorldEstimate(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
  controlScore: number,
): number {
  const captured = context.capturedCards[seat] ?? [];
  const capturedHearts = heartsOf(captured);
  for (const other of SEATS) {
    if (other === seat) continue;
    // Once another seat has captured any heart, this seat can no longer take all 13.
    if (heartsOf(context.capturedCards[other] ?? []).length > 0) return 0;
  }

  const handHearts = heartsOf(world.world.hands[seat] ?? []);
  const { outside, pendingOwn } = heartAccountingForSeat(context, world, seat);
  const ownHearts = [...capturedHearts, ...pendingOwn, ...handHearts];
  if (outside.length === 0) return ownHearts.length === 13 ? 1 : 0;
  // A seat with no hearts left in hand can never win another heart trick.
  if (handHearts.length === 0) return 0;

  const strictFeasible =
    canSweepHearts(handHearts, outside) &&
    ownHearts.length + outside.length === 13;
  if (strictFeasible) return 1;

  const ownRanks = handHearts.map(cardRank).sort((left, right) => right - left);
  const outsideRanks = outside.map(cardRank).sort((left, right) => right - left);
  let remaining = [...outsideRanks];
  let covered = 0;
  for (const rank of ownRanks) {
    if (remaining.length === 0) break;
    if (rank <= remaining[0]!) break;
    const take = Math.min(3, remaining.length);
    remaining = remaining.slice(take);
    covered += take;
  }
  const coverage = covered / outsideRanks.length;
  const topRank = ownRanks[0] ?? 0;
  const dominance =
    outsideRanks.filter((rank) => rank < topRank).length / outsideRanks.length;
  const hasHeartA = ownHearts.some((card) => card === HEART_A);
  const lengthFactor = Math.min(1, ownHearts.length / 6);
  const sideControl = clamp01(controlScore / 100);

  let estimate =
    0.02 +
    0.28 * (hasHeartA ? 1 : 0) +
    0.25 * coverage +
    0.15 * dominance +
    0.15 * lengthFactor +
    0.15 * sideControl;
  // Without ♥A the sweep must rely on a non-pure path/opponent discard.
  if (!hasHeartA) estimate *= 0.35;
  // A single heart in hand is still structurally unlikely to collect all 13.
  estimate *= Math.min(1, 0.25 + handHearts.length / 4);
  /*
   * When the strict heart sequence fails, the remaining route is PH1: winning
   * side-suit tricks and hoping opponents discard hearts. That route is a low
   * residual, not a continuation of the pure-heart score. Without this cap a
   * short suit such as ♥A/6/3 still scores ~70% from the ♥A bonus alone.
   */
  const nonPureCap =
    ownHearts.length >= 5 ? 0.08 : ownHearts.length === 4 ? 0.04 : 0.015;
  return Math.min(nonPureCap, clamp01(estimate));
}

/**
 * A key card still in the seat's hand is guaranteed to be won when no opponent
 * can still beat it. This covers the endgame where South holds the top card of
 * every suit: keeping the old 0.85-per-card penalty made a certain slam look
 * like ~61% even though no higher card remained outside.
 */
function keyCardSafeToWin(
  world: WeightedWorld,
  seat: Seat,
  card: CardCode,
): boolean {
  const suit = cardSuit(card);
  const rank = cardRank(card);
  return !SEATS.some(
    (other) =>
      other !== seat &&
      (world.world.hands[other] ?? []).some(
        (held) => cardSuit(held) === suit && cardRank(held) > rank,
      ),
  );
}

function slamWorldEstimate(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
  fullEstimate: number,
): number {
  if (fullEstimate <= 0) return 0;
  const projection = pendingTrickWinner(context);
  let factor = 1;
  for (const card of GOODS_CARDS) {
    if ((context.capturedCards[seat] ?? []).includes(card)) continue;
    if (
      SEATS.some(
        (other) =>
          other !== seat && (context.capturedCards[other] ?? []).includes(card),
      )
    ) {
      return 0;
    }
    if (context.currentTrick.some((play) => play.card === card)) {
      if (
        projection !== null &&
        projection.winner === seat &&
        projection.probability >= 0.999
      ) {
        continue;
      }
      return 0;
    }
    if ((world.world.hands[seat] ?? []).includes(card)) {
      if (!keyCardSafeToWin(world, seat, card)) {
        factor *= 0.85;
      }
    } else {
      factor *= 0.2;
    }
  }
  return clamp01(fullEstimate * factor);
}

function sumHeartValues(cards: readonly CardCode[], doubled: boolean): number {
  return heartPoints(cards, doubled);
}

function isSlamPile(cards: readonly CardCode[]): boolean {
  return (
    GOODS_CARDS.every((card) => cards.includes(card)) &&
    HEART_CARDS.every((card) => cards.includes(card))
  );
}

function currentTrickLeader(context: PlayDecisionContext): Seat | null {
  const trick = context.currentTrick;
  if (trick.length === 0) return null;
  const leadSuit = cardSuit(trick[0]!.card);
  let winner = trick[0]!;
  for (const play of trick.slice(1)) {
    if (
      cardSuit(play.card) === leadSuit &&
      cardRank(play.card) > cardRank(winner.card)
    ) {
      winner = play;
    }
  }
  return winner.seat;
}

function originalSpadeCountForWorld(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
): number {
  const cards = new Set<CardCode>();
  for (const card of world.world.hands[seat] ?? []) {
    if (cardSuit(card) === '♠') cards.add(card);
  }
  for (const play of [...(context.playedCards ?? []), ...context.currentTrick]) {
    if (play.seat === seat && cardSuit(play.card) === '♠') {
      cards.add(play.card);
    }
  }
  return cards.size;
}

function scorePilesForWorld(
  context: PlayDecisionContext,
  world: WeightedWorld,
  piles: Readonly<Record<Seat, readonly CardCode[]>>,
): Record<Seat, number> {
  const litCards = new Set(context.litCards);
  const redDoubled = litCards.has(HEART_A);
  const slamSeat = SEATS.find((seat) => isSlamPile(piles[seat])) ?? null;
  if (slamSeat !== null) {
    const allLit = [PIG, SHEEP, TRANSFORMER, HEART_A].every((card) =>
      litCards.has(card),
    );
    const teams = slamRoundScores(slamSeat, allLit);
    return Object.fromEntries(
      SEATS.map((seat) => [seat, teams[teamForSeat(seat)] / 2]),
    ) as Record<Seat, number>;
  }

  const pigLighter = (context.revealedLights ?? []).find(
    (light) => light.card === PIG,
  )?.seat;
  const scores = {} as Record<Seat, number>;
  for (const seat of SEATS) {
    const cards = piles[seat];
    const hasPig = cards.includes(PIG);
    const hasSheep = cards.includes(SHEEP);
    const hasTransformer = cards.includes(TRANSFORMER);
    const hearts = heartsOf(cards);
    const baseScore =
      (hasPig ? -100 : 0) +
      (hasSheep ? 100 : 0) +
      sumHeartValues(hearts, false);
    const lightingAdjustment =
      (hasPig && litCards.has(PIG) ? -100 : 0) +
      (hasSheep && litCards.has(SHEEP) ? 100 : 0) +
      (redDoubled ? sumHeartValues(hearts, false) : 0);
    const heartScoreAfterLight = sumHeartValues(hearts, redDoubled);
    const fullRedAdjustment =
      hearts.length === 13
        ? (redDoubled ? 400 : 200) - heartScoreAfterLight
        : 0;
    const pigAdjustment =
      hasPig &&
      litCards.has(PIG) &&
      pigLighter === seat &&
      originalSpadeCountForWorld(context, world, seat) !== 1
        ? -200
        : 0;
    const scoreBeforeTransformer =
      baseScore + lightingAdjustment + fullRedAdjustment + pigAdjustment;
    let transformerAdjustment = 0;
    if (hasTransformer) {
      const otherScoringCards = cards.filter(
        (card) => card !== TRANSFORMER && isScoringCard(card),
      );
      if (otherScoringCards.length === 0) {
        transformerAdjustment = litCards.has(TRANSFORMER) ? 100 : 50;
      } else {
        const multiplier = litCards.has(TRANSFORMER) ? 4 : 2;
        if (scoreBeforeTransformer !== 0) {
          transformerAdjustment =
            scoreBeforeTransformer * (multiplier - 1);
        }
      }
    }
    scores[seat] = scoreBeforeTransformer + transformerAdjustment;
  }
  return scores;
}

function finalPilesForWorld(
  context: PlayDecisionContext,
  world: WeightedWorld,
): Record<Seat, CardCode[]> {
  const piles = Object.fromEntries(
    SEATS.map((seat) => [
      seat,
      [
        ...(context.capturedCards[seat] ?? []),
        ...(world.world.hands[seat] ?? []),
      ] as CardCode[],
    ]),
  ) as Record<Seat, CardCode[]>;
  const trickWinner = currentTrickLeader(context);
  if (trickWinner !== null) {
    piles[trickWinner].push(...context.currentTrick.map((play) => play.card));
  }
  return piles;
}

function scoreWorldForSeats(
  context: PlayDecisionContext,
  world: WeightedWorld,
): Record<Seat, number> {
  return scorePilesForWorld(context, world, finalPilesForWorld(context, world));
}

function purePathSplit(
  context: PlayDecisionContext,
  world: WeightedWorld,
  seat: Seat,
  totalWorld: number,
): { ph0: number; phA: number; phB: number; phT: number } {
  if (totalWorld <= 0) return { ph0: 0, phA: 0, phB: 0, phT: 0 };
  const handHearts = heartsOf(world.world.hands[seat] ?? []);
  const capturedHearts = heartsOf(context.capturedCards[seat] ?? []);
  const aInHand = handHearts.includes(HEART_A);
  const aOwned = aInHand || capturedHearts.includes(HEART_A);
  if (!aOwned) return { ph0: 0, phA: 0, phB: 0, phT: 0 };

  const { outside, pendingOwn } = heartAccountingForSeat(context, world, seat);
  const ownCount = handHearts.length + capturedHearts.length + pendingOwn.length;
  const complete = outside.length === 0 && ownCount === 13;
  const strictFeasible =
    handHearts.length > 0 &&
    outside.length > 0 &&
    canSweepHearts(handHearts, outside) &&
    ownCount + outside.length === 13;
  // PH0 is a pure-heart path. If the greedy sequence cannot clear the outside
  // hearts, PH0 must be zero and the residual total belongs to PH1 instead of
  // being handed a 55–90% share just because the hand holds ♥A.
  const pureShare = strictFeasible || complete ? 1 : 0;
  const ph0 = totalWorld * pureShare;
  const heartLed = context.firstLedSuitStatus?.['♥'] === 'LED';
  const aLit = context.litCards.includes(HEART_A);
  const hasLead =
    context.currentTrick.length === 0 && context.leaderSeat === seat;
  let phA = 0;
  let phB = 0;
  let phT = 0;
  if (aInHand && !aLit && !heartLed) {
    if (hasLead) {
      phA = ph0 * 0.65;
      phB = ph0 * 0.35;
    } else {
      phB = ph0 * 0.3;
      phT = ph0 * 0.7;
    }
  } else if (aInHand) {
    phB = ph0 * 0.4;
    phT = ph0 * 0.6;
  } else {
    phT = ph0;
  }
  return { ph0, phA, phB, phT };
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

function capturedScoringCards(
  context: PlayDecisionContext,
  seat: Seat,
): DynamicSeatOutlook['captured'] {
  const captured = context.capturedCards[seat] ?? [];
  const hearts = heartsOf(captured).sort(
    (left, right) => cardRank(right) - cardRank(left),
  );
  const goods = GOODS_CARDS.filter((card) => captured.includes(card));
  return [...hearts, ...goods].map((card) => ({
    card,
    label: cardLabel(card),
    keyName: KEY_CARD_NAMES[card] ?? null,
    isHeart: cardSuit(card) === '♥',
  }));
}

function buildSeatOutlooks(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  totalWeight: number,
): DynamicSeatOutlook[] {
  const weights = analysis.worlds.map((entry) => entry.weight);
  const { modelVersion } = analysis.probabilities;
  const redDoubled = context.redDoubled === true;
  const controlScore = analysis.features.controlScore;
  const seatControl = (seat: Seat): number =>
    seat === context.seat ? controlScore : 50;
  const scoreTotals = Object.fromEntries(
    SEATS.map((seat) => [seat, 0]),
  ) as Record<Seat, number>;
  const finalCaptureTotals = Object.fromEntries(
    SEATS.map((seat) => [seat, { pig: 0, sheep: 0, transformer: 0 }]),
  ) as Record<Seat, { pig: number; sheep: number; transformer: number }>;
  let scoreWeight = 0;
  for (const entry of analysis.worlds) {
    if (entry.weight <= 0) continue;
    const piles = finalPilesForWorld(context, entry);
    const worldScores = scorePilesForWorld(context, entry, piles);
    for (const seat of SEATS) {
      scoreTotals[seat] += entry.weight * worldScores[seat];
      if (piles[seat].includes(PIG)) finalCaptureTotals[seat].pig += entry.weight;
      if (piles[seat].includes(SHEEP)) finalCaptureTotals[seat].sheep += entry.weight;
      if (piles[seat].includes(TRANSFORMER)) {
        finalCaptureTotals[seat].transformer += entry.weight;
      }
    }
    scoreWeight += entry.weight;
  }
  const captureProbability = (
    seat: Seat,
    card: 'pig' | 'sheep' | 'transformer',
  ): number =>
    totalWeight > 0 ? finalCaptureTotals[seat][card] / totalWeight : 0;

  /*
   * Sampling the current world tells us where a key card is now, not who will
   * capture it after the remaining tricks. Use the strategy's self-capture
   * estimate for South and distribute the remaining probability over the other
   * seats according to their sampled ownership. This prevents "South holds the
   * sheep/pig" from being displayed as an automatic 100% final capture.
   */
  const finalOwnershipShares = (
    card: 'pig' | 'sheep' | 'transformer',
    selfShare: number,
  ): Record<Seat, number> => {
    const others = SEATS.filter((seat) => seat !== context.seat);
    const base = Object.fromEntries(
      SEATS.map((seat) => [seat, captureProbability(seat, card)]),
    ) as Record<Seat, number>;
    const shares = {} as Record<Seat, number>;
    const selfProbability = clamp01(selfShare);
    const remaining = clamp01(1 - selfProbability);
    shares[context.seat] = selfProbability;
    const otherTotal = others.reduce((sum, seat) => sum + base[seat]!, 0);
    if (otherTotal > 1e-9) {
      for (const seat of others) {
        shares[seat] = base[seat]! * remaining / otherTotal;
      }
    } else {
      for (const seat of others) {
        shares[seat] = remaining / others.length;
      }
    }
    return shares;
  };

  const finalShares = {
    pig: finalOwnershipShares(
      'pig',
      analysis.probabilities.pSelfCapturesPig.value,
    ),
    sheep: estimateFinalSheepShares(context, analysis.worlds),
    transformer: finalOwnershipShares(
      'transformer',
      analysis.probabilities.pSelfCapturesTransformer.value,
    ),
  };

  return SEATS.map((seat) => {
    const fullValues = analysis.worlds.map((entry) =>
      fullRedWorldEstimate(context, entry, seat, seatControl(seat)),
    );
    const slamValues = analysis.worlds.map((entry, index) =>
      slamWorldEstimate(context, entry, seat, fullValues[index] ?? 0),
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
      finalPig: finalShares.pig[seat]!,
      finalSheep: finalShares.sheep[seat]!,
      finalTransformer: finalShares.transformer[seat]!,
      captured: capturedScoringCards(context, seat),
      heartsNegative:
        heartWeight > 0
          ? heartTotal / heartWeight
          : heartPoints(context.capturedCards[seat] ?? [], redDoubled),
      scoreEstimate:
        scoreWeight > 0
          ? scoreTotals[seat] / scoreWeight
          : analysis.worlds[0] !== undefined
            ? scoreWorldForSeats(context, analysis.worlds[0])[seat]
            : 0,
    };
  });
}

function honorLabel(rank: number): string {
  const labels: Record<number, string> = {
    11: 'J',
    12: 'Q',
    13: 'K',
    14: 'A',
  };
  return labels[rank] ?? String(rank);
}

function buildHeartFullRed(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  total: ProbabilityEstimate,
): DynamicHeartFullRed {
  const weights = analysis.worlds.map((entry) => entry.weight);
  const { modelVersion } = analysis.probabilities;
  const structure = analysis.features.fullRedStructure;
  const controlScore = analysis.features.controlScore;
  const self = context.seat;
  const ph0Values: number[] = [];
  const ph1Values: number[] = [];
  const phAValues: number[] = [];
  const phBValues: number[] = [];
  const phTValues: number[] = [];
  for (const entry of analysis.worlds) {
    const totalWorld = fullRedWorldEstimate(
      context,
      entry,
      self,
      controlScore,
    );
    const split = purePathSplit(
      context,
      entry,
      self,
      totalWorld,
    );
    ph0Values.push(split.ph0);
    ph1Values.push(Math.max(0, totalWorld - split.ph0));
    phAValues.push(split.phA);
    phBValues.push(split.phB);
    phTValues.push(split.phT);
  }
  const ph0 = estimateProbability(ph0Values, weights, modelVersion);
  const ph1 = estimateProbability(ph1Values, weights, modelVersion);
  const phA = estimateProbability(phAValues, weights, modelVersion);
  const phB = estimateProbability(phBValues, weights, modelVersion);
  const phT = estimateProbability(phTValues, weights, modelVersion);
  const heldHonors = new Set<number>();
  if (structure.hasA) heldHonors.add(14);
  if (structure.hasK) heldHonors.add(13);
  if (structure.hasQ) heldHonors.add(12);
  if (structure.hasJ) heldHonors.add(11);
  const honors = [14, 13, 12, 11].filter((rank) => heldHonors.has(rank));
  const entries: DynamicFullRedEntry[] = [
    {
      id: 'total',
      label: '收全红总概率 P_R',
      description: '纯红桃路径与非纯红桃路径之和',
      estimate: total,
    },
    {
      id: 'ph0',
      label: 'PH0 · 纯红桃路径',
      description: '♥A 归我，且所有红桃都由红桃墩清收',
      estimate: ph0,
    },
    {
      id: 'ph1',
      label: 'PH1 · 非纯红桃路径',
      description: '需要副牌赢墩、对手垫红桃或搭档传递',
      estimate: ph1,
    },
    {
      id: 'phA',
      label: 'PHA · 首引 ♥A 路径',
      description: 'PH0_A：我首引红桃且首张为 ♥A',
      estimate: phA,
    },
    {
      id: 'phB',
      label: 'PH0_B · 非 A 首引路径',
      description: '我首引非 ♥A 红桃过关后再拔齐',
      estimate: phB,
    },
    {
      id: 'phT',
      label: 'PH0_T · 接管路径',
      description: '他人首引红桃后我赢墩接管并清收',
      estimate: phT,
    },
  ];
  const completion = heartCompletionForSeat(context, self);
  const completedRanks = new Set(
    completion.hearts.map((card) => cardRank(card)),
  );
  const completedHonors = [14, 13, 12, 11].filter((rank) =>
    completedRanks.has(rank),
  );
  const completedHonorsLabel =
    completedHonors.length > 0
      ? completedHonors.map(honorLabel).join(' ')
      : '无';
  return {
    label: completion.complete
      ? '已成全红'
      : (FULL_RED_LABEL_TEXT[structure.label] ?? structure.label),
    note: completion.complete
      ? '13 张红桃已全部归我，收全红已经成立'
      : structure.note,
    heartsLength: completion.complete ? 13 : structure.heartsLength,
    honorsLabel: completion.complete
      ? completedHonorsLabel
      : honors.length > 0
        ? honors.map(honorLabel).join(' ')
        : '无',
    missingHonorsLabel:
      completion.complete
        ? '无'
        : structure.missingHonors.length > 0
          ? structure.missingHonors.map(honorLabel).join(' ')
          : '无',
    topSequenceLabel:
      completion.complete
        ? completedHonorsLabel
        : structure.topSequence.length > 0
          ? structure.topSequence.map(honorLabel).join(' ')
          : '无',
    sweepFeasible: completion.complete ? true : structure.sweepFeasible,
    total,
    ph0,
    ph1,
    phA,
    phB,
    phT,
    entries,
  };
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
      const voidSeats = OPPONENTS.filter((seat) => hardVoids[suit]?.has(seat));
      const remainingOpponents = OPPONENTS.filter(
        (seat) =>
          !hardVoids[suit]?.has(seat) &&
          (context.handCounts?.[seat] ?? 1) > 0,
      );
      const exclusiveHolder =
        knownOwner === null &&
        !pendingTrick &&
        play === undefined &&
        remainingOpponents.length === 1
          ? remainingOpponents[0]!
          : null;

      const rawProbabilities = OPPONENTS.map((seat) => {
        let weight = 0;
        if (knownOwner === seat || exclusiveHolder === seat) {
          weight = totalWeight;
        } else if (knownOwner === null && exclusiveHolder === null && !pendingTrick) {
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
        knownOwner !== null || exclusiveHolder !== null
          ? { tendency: 'locked' as const, label: '锁定' }
          : pendingTrick
            ? { tendency: 'pending' as const, label: '待定' }
            : tendencyFor(top.probability);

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
      if (exclusiveHolder !== null) {
        evidence.push(`独家剩余·${SEAT_NAMES[exclusiveHolder]}`);
      } else if (knownOwner === null && !pendingTrick && play === undefined) {
        evidence.push(voidSeats.length > 0 ? '硬约束推断' : '采样推断');
      }

      const certainty =
        play !== undefined ||
        knownOwner !== null ||
        pendingTrick ||
        exclusiveHolder !== null
          ? 1
          : Math.min(1, top.probability);
      const certaintyLevel: DynamicCertaintyLevel =
        certainty >= 0.85 ? 'high' : certainty >= 0.6 ? 'medium' : 'low';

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
        certainty,
        certaintyLevel,
        certaintyLabel: `${Math.round(certainty * 100)}%`,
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

/**
 * Group the external-card rows by suit for the overview table. A suit whose
 * external rows are all gone must still appear when the viewer holds cards in
 * it, otherwise South cannot see that they are the sole remaining holder.
 */
export function groupExternalCardsBySuit<
  T extends Pick<DynamicExternalCard, 'suit' | 'rank' | 'isKey'>,
>(
  rows: readonly T[],
  viewerHand: readonly CardCode[],
  options: {
    readonly query?: string;
    readonly matchesQuery?: (row: T, term: string) => boolean;
  } = {},
): { readonly suit: Suit; readonly rows: readonly T[] }[] {
  const term = (options.query ?? '').trim().toLowerCase();
  const matchesQuery = options.matchesQuery ?? (() => true);
  const filtered = rows
    .filter((row) => matchesQuery(row, term))
    .sort((left, right) => {
      // Suit ascending by default, with key cards pinned inside each suit.
      if (left.isKey !== right.isKey) return left.isKey ? -1 : 1;
      return (
        SUITS.indexOf(left.suit) - SUITS.indexOf(right.suit) ||
        right.rank - left.rank
      );
    });

  return SUITS.map((suit) => ({
    suit,
    rows: filtered.filter((row) => row.suit === suit),
  })).filter(
    (group) =>
      group.rows.length > 0 ||
      // Keep a suit with no external cards when the viewer still holds it and
      // the current search does not exclude the suit itself.
      ((term.length === 0 || group.suit.toLowerCase().includes(term)) &&
        viewerHand.some((card) => cardSuit(card) === group.suit)),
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
  const litCards = new Set<CardCode>(
    (context.revealedLights ?? []).map((light) => light.card),
  );
  return SUITS.map((suit) => {
    const cards = context.hand
      .filter((card) => cardSuit(card) === suit)
      .sort((left, right) => cardRank(right) - cardRank(left));
    return {
      suit,
      count: cards.length,
      cards: cards.map((card) => ({
        card,
        label: cardLabel(card),
        isKey: isKeyCard(card),
        lit: litCards.has(card),
      })),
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
 * Build the dialog view model. Lighting is included so the viewer can inspect
 * the deal before deciding what to reveal; the analysis still reads only public
 * information plus the viewer's own hand. Returns null in other phases or when
 * the viewer's own hand is unavailable (for example a four-AI spectator table).
 */
export function buildDynamicAnalysisView(
  state: MatchGameState,
): DynamicAnalysisView | null {
  if (state.phase !== 'PLAYING' && state.phase !== 'LIGHTING') return null;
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
  const seatOutlooks = buildSeatOutlooks(context, analysis, totalWeight);
  const selfOutlook = seatOutlooks.find((row) => row.seat === context.seat)!;
  const teammateOutlook = seatOutlooks.find((row) => row.seat === 'N')!;
  const heartFullRed = buildHeartFullRed(
    context,
    analysis,
    selfOutlook.fullHearts,
  );
  const worldWeights = analysis.worlds.map((entry) => entry.weight);
  const opponentFull = estimateProbability(
    analysis.worlds.map((entry) =>
      clamp01(
        fullRedWorldEstimate(context, entry, 'E', 50) +
          fullRedWorldEstimate(context, entry, 'W', 50),
      ),
    ),
    worldWeights,
    probabilities.modelVersion,
  );
  const opponentSlam = estimateProbability(
    analysis.worlds.map((entry) => {
      const eastFull = fullRedWorldEstimate(context, entry, 'E', 50);
      const westFull = fullRedWorldEstimate(context, entry, 'W', 50);
      return clamp01(
        slamWorldEstimate(context, entry, 'E', eastFull) +
          slamWorldEstimate(context, entry, 'W', westFull),
      );
    }),
    worldWeights,
    probabilities.modelVersion,
  );
  const structureMetrics: DynamicStructureMetric[] = [
    {
      id: 'control',
      label: '控制分',
      value: features.controlScore,
      displayValue: String(Math.round(features.controlScore)),
      scaleMax: 100,
      scaleLabel: '0–100',
      barPercent: clamp01(features.controlScore / 100) * 100,
      note: '综合各门顶张、连张、长度与上手/跟牌控制；0 为无控制，100 为满控。',
    },
    {
      id: 'trap',
      label: '陷阱风险',
      value: features.trapFeatures.trapDanger,
      displayValue: features.trapFeatures.trapDanger.toFixed(2),
      scaleMax: 1,
      scaleLabel: '0–1',
      barPercent: clamp01(features.trapFeatures.trapDanger) * 100,
      note: '综合中间张（7–10）暴露、短门被打穿、控制与上手缺口；0 为无风险，1 为最高风险。',
    },
    {
      id: 'escape',
      label: '脱手潜力',
      value: features.escapeFeatures.staticEscapeScore,
      displayValue: String(Math.round(features.escapeFeatures.staticEscapeScore)),
      scaleMax: 100,
      scaleLabel: '0–100',
      barPercent:
        clamp01(features.escapeFeatures.staticEscapeScore / 100) * 100,
      note: '综合相对低牌受保护比例与缺门/短门可垫牌空间；0 为难以脱手，100 为脱手空间充足。',
    },
  ];

  /*
   * Task list refinements for the viewer:
   * - Once an opponent has completed full-red, tasks that try to stop East/West
   *   from collecting red are moot; the plan has already moved on to breaking
   *   their slam, so drop the stale red-collection entries.
   * - Breaking an opponent slam is the largest scoring swing in this phase;
   *   surface it above the other goals unless another side already captured a
   *   key goods card (in which case no slam task should exist at all).
   */
  const viewerTeam = teamForSeat(context.seat);
  const enemySeats = SEATS.filter((seat) => teamForSeat(seat) !== viewerTeam);
  const enemyCompletedFullRed = enemySeats.some(
    (seat) =>
      (context.capturedCards[seat] ?? []).filter((card) => cardSuit(card) === '♥').length >= 13,
  );
  const goodsOwners = new Map<CardCode, Seat>();
  for (const seat of SEATS) {
    for (const card of context.capturedCards[seat] ?? []) {
      if (card === PIG || card === SHEEP || card === TRANSFORMER) {
        goodsOwners.set(card, seat);
      }
    }
  }
  const anotherSideHasGoods = (target: Seat): boolean =>
    [...goodsOwners.values()].some((owner) => owner !== target);
  const viewTasks = plan.tasks
    .filter(
      (task) =>
        !(
          task.kind === 'BREAK_OPP_FULL_RED' &&
          enemyCompletedFullRed &&
          enemySeats.includes(task.target)
        ),
    )
    .map((task) => ({
      ...task,
      priority:
        task.kind === 'BREAK_OPP_SLAM' && !anotherSideHasGoods(task.target)
          ? task.priority + 80
          : task.priority,
    }))
    .sort((left, right) => right.priority - left.priority);

  return {
    modelVersion: probabilities.modelVersion,
    sampleCount: analysis.worlds.length,
    viewerSeat: context.seat,
    structure: {
      controlScore: features.controlScore,
      trapDanger: features.trapFeatures.trapDanger,
      escapeScore: features.escapeFeatures.staticEscapeScore,
      fullRedLabel: heartFullRed.label,
      fullRedNote: heartFullRed.note,
      metrics: structureMetrics,
    },
    heartFullRed,
    tasks: viewTasks.map((task, index) => ({
      index: index + 1,
      reason: task.reason,
      priority: task.priority,
      preferredSuits: task.preferredSuits,
    })),
    noTasks: viewTasks.length === 0 ? '无活动任务，按常规策略出牌' : null,
    holdings: buildHoldings(context, weights, totalWeight),
    keyCards: buildKeyCards(context, analysis, totalWeight),
    scoreRows: [
      { label: '自身满贯', estimate: selfOutlook.slam },
      { label: '自身收猪', estimate: probabilities.pSelfCapturesPig },
      { label: '自身收羊', estimate: probabilities.pSelfCapturesSheep },
      { label: '自身收变压器', estimate: probabilities.pSelfCapturesTransformer },
      { label: '队友收全红', estimate: teammateOutlook.fullHearts },
    ],
    riskRows: [
      { label: '任一对手全红', estimate: opponentFull },
      { label: '任一对手满贯', estimate: opponentSlam },
      { label: '自身窝猪', estimate: probabilities.pSelfNestPig },
      { label: '下一墩被迫接分', estimate: probabilities.pSelfForcedCaptureNextTrick },
      { label: '后续坏接分', estimate: probabilities.pSelfBadCaptureRemaining },
    ],
    externalCards,
    seatOutlooks,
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
      '不是真实暗牌，也不覆盖规则引擎与硬规则。全红/满贯概率在未破红时保留结构性非零下界；' +
      '座席分数预估按采样世界的当前持牌视作终局收货并结合规则估算。合法出牌、计分和胜负仍以规则引擎为准。',
  };
}
