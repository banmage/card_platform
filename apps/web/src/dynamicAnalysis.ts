import {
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
  type DynamicPlayAnalysis,
  type KeyCardId,
  type ProbabilityEstimate,
} from '@card-platform/pig-strategy';

/**
 * Web view model for the「动态分析」dialog.
 *
 * It only receives the public match state plus the human seat's own hand. The
 * sampled worlds are produced by the strategy package from that same public
 * information, so the dialog never sees another seat's real hidden hand.
 */

const SUITS: readonly Suit[] = HAND_SUIT_ORDER;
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
  readonly note: string;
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

function buildHoldings(
  context: PlayDecisionContext,
  analysis: DynamicPlayAnalysis,
  totalWeight: number,
): DynamicSeatHolding[] {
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
      known = '在我手中';
    } else if (status.location === 'PLAYED') {
      known = status.collectedBy
        ? `已由${SEAT_NAMES[status.collectedBy]}收走`
        : '已打出';
    } else if (status.location === 'REVEALED_OTHER') {
      known = status.revealedBy
        ? `已亮：${SEAT_NAMES[status.revealedBy]}`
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
    holdings: buildHoldings(context, analysis, totalWeight),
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
    note:
      '概率来自公开信息与南家手牌的确定性采样，属于结构估计（SOFT），' +
      '不是真实暗牌，也不覆盖规则引擎与硬规则。',
  };
}
