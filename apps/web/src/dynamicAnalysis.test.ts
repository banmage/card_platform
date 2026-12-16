import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  encodeCard,
  type MatchGameState,
} from '@card-platform/pig-domain';
import {
  buildDynamicAnalysisView,
  groupExternalCardsBySuit,
} from './dynamicAnalysis';

const SPADE_A = encodeCard('♠', 14);
const SPADE_2 = encodeCard('♠', 2);
const SPADE_10 = encodeCard('♠', 10);
const HEART_K = encodeCard('♥', 13);

function stateWith(overrides: Partial<MatchGameState> = {}): MatchGameState {
  return {
    phase: 'PLAYING',
    mode: 'HUMAN_SOUTH',
    roundNumber: 1,
    dealNumber: 3,
    dealLimit: 5,
    hand: [SPADE_A, HEART_K, SHEEP, TRANSFORMER, SPADE_2],
    handCounts: { S: 5, E: 12, N: 13, W: 13 },
    capturedCards: { S: [], E: [], N: [], W: [] },
    playedCards: [{ seat: 'E', card: SPADE_10 }],
    currentTrick: [{ seat: 'E', card: SPADE_10 }],
    litCards: [{ card: PIG, seat: 'E', isAuto: false }],
    firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    leaderSeat: 'S',
    turnSeat: 'S',
    trickNumber: 1,
    teamScores: { A: 100, B: -100 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    lastRound: null,
    rounds: [],
    deals: [],
    strategyId: 'v15',
    strategyVersion: 'test',
    strategyConfigurationHash: 'test',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 1 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    lastDecision: null,
    message: '',
    matchResult: null,
    fastFinishEnabled: true,
    fastFinish: null,
    ...overrides,
  };
}

function percentRange(value: number): void {
  expect(value).toBeGreaterThanOrEqual(0);
  expect(value).toBeLessThanOrEqual(1);
}

describe('dynamic analysis dialog view', () => {
  it('builds ranked tasks, seat holdings and probability rows from public state', () => {
    const view = buildDynamicAnalysisView(stateWith());
    expect(view).not.toBeNull();
    if (view === null) return;

    for (let index = 1; index < view.tasks.length; index += 1) {
      expect(view.tasks[index - 1]!.priority).toBeGreaterThanOrEqual(
        view.tasks[index]!.priority,
      );
    }

    expect(view.holdings.map((row) => row.seat)).toEqual(['S', 'E', 'N', 'W']);
    const self = view.holdings.find((row) => row.seat === 'S');
    expect(self?.total).toBe(5);
    expect(self?.suits.find((slot) => slot.suit === '♠')?.count).toBe(2);

    for (const row of view.holdings) {
      for (const item of row.likely) {
        expect(row.isSelf).toBe(false);
        expect(item.probability).toBeGreaterThan(0);
        expect(item.probability).toBeLessThanOrEqual(1);
      }
    }

    for (const row of [...view.scoreRows, ...view.riskRows]) {
      percentRange(row.estimate.value);
      percentRange(row.estimate.ci95[0]);
      percentRange(row.estimate.ci95[1]);
    }

    expect(view.structure.metrics.map((metric) => metric.id)).toEqual([
      'control',
      'trap',
      'escape',
    ]);
    for (const metric of view.structure.metrics) {
      expect(metric.scaleMax).toBeGreaterThan(0);
      expect(metric.barPercent).toBeGreaterThanOrEqual(0);
      expect(metric.barPercent).toBeLessThanOrEqual(100);
      expect(metric.note.length).toBeGreaterThan(0);
      expect(metric.displayValue.length).toBeGreaterThan(0);
    }

    expect(view.heartFullRed.entries.map((entry) => entry.id)).toEqual([
      'total',
      'ph0',
      'ph1',
      'phA',
      'phB',
      'phT',
    ]);
    for (const entry of view.heartFullRed.entries) {
      percentRange(entry.estimate.value);
      percentRange(entry.estimate.ci95[0]);
      percentRange(entry.estimate.ci95[1]);
    }
    expect(view.heartFullRed.ph0.value + view.heartFullRed.ph1.value).toBeCloseTo(
      view.heartFullRed.total.value,
      6,
    );
    expect(view.heartFullRed.phA.value).toBeLessThanOrEqual(
      view.heartFullRed.ph0.value + 1e-9,
    );
  });

  it('drops opponent full-red tasks and keeps slam defense after an enemy completes full-red', () => {
    const hearts = Array.from({ length: 13 }, (_, index) => encodeCard('♥', index + 2));
    const view = buildDynamicAnalysisView(
      stateWith({
        hand: [
          SPADE_A,
          SPADE_2,
          encodeCard('♣', 14),
          encodeCard('♦', 14),
          encodeCard('♠', 3),
        ],
        handCounts: { S: 5, E: 0, N: 17, W: 17 },
        capturedCards: { S: [], E: hearts, N: [], W: [] },
        playedCards: [],
        currentTrick: [],
        litCards: [],
        firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
        trickNumber: 11,
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    expect(view.tasks.some((task) => task.reason.includes('破坏东家收全红'))).toBe(false);
    expect(view.tasks.some((task) => task.reason.includes('破坏西家收全红'))).toBe(false);
    expect(view.tasks.some((task) => task.reason.includes('转为破坏其收满贯'))).toBe(true);
  });

  it('marks revealed and held key cards as certain and samples the rest', () => {
    const view = buildDynamicAnalysisView(stateWith());
    expect(view).not.toBeNull();
    if (view === null) return;

    const pig = view.keyCards.find((row) => row.id === 'PIG_SQ');
    expect(pig?.known).toBe('已亮：东');
    expect(pig?.label).toBe('♠Q');
    expect(pig?.suit).toBe('♠');
    expect(pig?.isLit).toBe(true);
    expect(pig?.isAutoLit).toBe(false);
    expect(pig?.firstLead).toBe('已解除');
    expect(pig?.firstLeadKey).toBe('released');
    expect(pig?.originalHolder).toBe('E');
    expect(pig?.finalOwner).toBeNull();
    expect(pig?.probabilities).toEqual([]);

    const sheep = view.keyCards.find((row) => row.id === 'SHEEP_DJ');
    expect(sheep?.known).toBe('在我手中');
    expect(sheep?.label).toBe('♦J');
    expect(sheep?.isLit).toBe(false);
    expect(sheep?.firstLead).toBe('未首引');
    expect(sheep?.firstLeadKey).toBe('pending');
    expect(sheep?.originalHolder).toBe('S');
    expect(sheep?.finalOwner).toBeNull();

    const heartA = view.keyCards.find((row) => row.id === 'HEART_A');
    expect(heartA?.known).toBeNull();
    expect(heartA?.label).toBe('♥A');
    expect(heartA?.suit).toBe('♥');
    expect(heartA?.originalHolder).toBeNull();
    expect(heartA?.finalOwner).toBeNull();
    const total = heartA?.probabilities.reduce((sum, entry) => sum + entry.probability, 0) ?? 0;
    expect(total).toBeCloseTo(1, 5);

    const autoLitView = buildDynamicAnalysisView(
      stateWith({ litCards: [{ card: SHEEP, seat: 'S', isAuto: true }] }),
    );
    const autoSheep = autoLitView?.keyCards.find((row) => row.id === 'SHEEP_DJ');
    expect(autoSheep?.isLit).toBe(true);
    expect(autoSheep?.isAutoLit).toBe(true);
    expect(autoSheep?.firstLeadKey).toBe('locked');

    const playedView = buildDynamicAnalysisView(
      stateWith({
        playedCards: [{ seat: 'E', card: PIG }],
        currentTrick: [],
        capturedCards: { S: [], E: [], N: [PIG], W: [] },
        litCards: [],
      }),
    );
    const playedPig = playedView?.keyCards.find((row) => row.id === 'PIG_SQ');
    expect(playedPig?.originalHolder).toBe('E');
    expect(playedPig?.finalOwner).toBe('N');
    expect(playedPig?.firstLeadKey).toBe('played');
  });


  it('builds the 39-card style external table, seat outlook and void matrix', () => {
    const view = buildDynamicAnalysisView(stateWith());
    expect(view).not.toBeNull();
    if (view === null) return;

    expect(view.externalCards).toHaveLength(47);
    expect(view.counts.externalPlayed).toBe(1);
    expect(view.counts.externalTotal).toBe(47);
    expect(view.counts.externalKey).toBe(2);
    expect(view.externalCards.some((row) => row.card === SHEEP)).toBe(false);
    expect(view.externalCards.some((row) => row.card === TRANSFORMER)).toBe(false);
    expect(view.externalCards.some((row) => row.card === SPADE_A)).toBe(false);

    const pig = view.externalCards.find((row) => row.card === PIG);
    expect(pig?.isKey).toBe(true);
    expect(pig?.statusLabel).toBe('已亮·东·未打出');
    expect(pig?.mostLikely).toBe('东');
    expect(pig?.probabilities.find((entry) => entry.seat === 'E')?.probability).toBe(1);
    expect(pig?.certainty).toBe(1);
    expect(pig?.certaintyLabel).toBe('100%');
    expect(pig?.firstLead).toBe('已解除');

    const unplayedUnknown = view.externalCards.filter(
      (row) => !row.isKnown && row.card !== PIG,
    );
    for (const row of unplayedUnknown) {
      expect(row.certainty).toBeGreaterThanOrEqual(0);
      expect(row.certainty).toBeLessThanOrEqual(1);
    }

    expect(view.seatOutlooks.map((row) => row.seat)).toEqual(['S', 'E', 'N', 'W']);
    const east = view.seatOutlooks.find((row) => row.seat === 'E');
    const south = view.seatOutlooks.find((row) => row.seat === 'S');
    expect(east?.pig).toBe(1);
    expect(south?.pig).toBe(0);
    for (const row of view.seatOutlooks) {
      percentRange(row.fullHearts.value);
      percentRange(row.slam.value);
      // Before hearts are broken, full-red estimates keep a structural non-zero floor.
      expect(row.fullHearts.value).toBeGreaterThan(0);
      expect(row.slam.value).toBeLessThanOrEqual(row.fullHearts.value + 1e-9);
      expect(row.heartsNegative).toBeLessThanOrEqual(0);
      expect(Number.isFinite(row.scoreEstimate)).toBe(true);
      percentRange(row.finalPig);
      percentRange(row.finalSheep);
      percentRange(row.finalTransformer);
    }
    for (const key of ['finalPig', 'finalSheep', 'finalTransformer'] as const) {
      const sum = view.seatOutlooks.reduce((total, row) => total + row[key], 0);
      expect(sum).toBeCloseTo(1, 6);
    }

    expect(view.voidMatrix).toHaveLength(4);
    expect(view.voidMatrix.every((row) => row.cells.length === 3)).toBe(true);
    expect(view.myHandGroups).toHaveLength(4);
    expect(view.reveal.activeCount).toBe(1);
    expect(view.reveal.autoCount).toBe(0);
    expect(view.reveal.totalCount).toBe(1);
    expect(view.reveal.allLit).toBe(false);
    expect(view.firstLeadBySuit.find((row) => row.suit === '♠')?.released).toBe(true);
  });

  it('keeps a short heart suit out of the high full-red probability', () => {
    const HEART_A = encodeCard('♥', 14);
    const HEART_6 = encodeCard('♥', 6);
    const HEART_3 = encodeCard('♥', 3);
    const hand = [
      HEART_A,
      HEART_6,
      HEART_3,
      encodeCard('♠', 14),
      encodeCard('♠', 13),
      encodeCard('♠', 2),
      encodeCard('♦', 14),
      encodeCard('♦', 2),
      encodeCard('♣', 14),
      encodeCard('♣', 2),
      encodeCard('♣', 3),
      encodeCard('♣', 4),
      encodeCard('♣', 5),
    ];
    const view = buildDynamicAnalysisView(
      stateWith({
        hand,
        handCounts: { S: 13, E: 13, N: 13, W: 13 },
        playedCards: [],
        currentTrick: [],
        litCards: [],
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    expect(view.heartFullRed.label).toBe('不成立');
    expect(view.heartFullRed.sweepFeasible).toBe(false);
    expect(view.heartFullRed.ph0.value).toBe(0);
    expect(view.heartFullRed.total.value).toBeLessThan(0.05);
    expect(view.heartFullRed.ph1.value).toBeCloseTo(
      view.heartFullRed.total.value,
      6,
    );
  });

  it('does not treat South holding pig/sheep as an automatic final capture', () => {
    const view = buildDynamicAnalysisView(
      stateWith({
        hand: [SPADE_A, HEART_K, PIG, SHEEP, SPADE_2],
        litCards: [],
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    const south = view.seatOutlooks.find((row) => row.seat === 'S');
    expect(south?.finalPig).toBeGreaterThan(0);
    expect(south?.finalPig).toBeLessThan(1);
    expect(south?.finalSheep).toBeGreaterThan(0);
    expect(south?.finalSheep).toBeLessThan(1);
    for (const key of ['finalPig', 'finalSheep', 'finalTransformer'] as const) {
      const sum = view.seatOutlooks.reduce((total, row) => total + row[key], 0);
      expect(sum).toBeCloseTo(1, 6);
    }
  });

  it('moves a North-lit sheep to South in final ownership when South controls diamonds', () => {
    const hand = [
      encodeCard('♥', 13),
      encodeCard('♥', 12),
      encodeCard('♥', 11),
      encodeCard('♦', 14),
      encodeCard('♦', 12),
      encodeCard('♦', 7),
      encodeCard('♦', 4),
      encodeCard('♠', 2),
      encodeCard('♠', 3),
      encodeCard('♣', 2),
      encodeCard('♣', 3),
      encodeCard('♣', 4),
      encodeCard('♣', 5),
    ];
    const view = buildDynamicAnalysisView(
      stateWith({
        hand,
        handCounts: { S: 13, E: 13, N: 13, W: 13 },
        playedCards: [],
        currentTrick: [],
        litCards: [{ card: SHEEP, seat: 'N', isAuto: false }],
        firstLedSuitStatus: {
          '♠': 'NOT_LED',
          '♥': 'NOT_LED',
          '♦': 'NOT_LED',
          '♣': 'NOT_LED',
        },
        leaderSeat: 'S',
        turnSeat: 'S',
        trickNumber: 1,
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    const south = view.seatOutlooks.find((row) => row.seat === 'S');
    const north = view.seatOutlooks.find((row) => row.seat === 'N');
    expect(south?.sheep).toBe(0);
    expect(north?.sheep).toBe(1);
    expect(south?.finalSheep).toBeGreaterThan(0.95);
    expect(north?.finalSheep).toBeLessThan(0.05);
    expect(
      view.seatOutlooks.reduce((sum, row) => sum + row.finalSheep, 0),
    ).toBeCloseTo(1, 6);

    const weakerHand = [...hand];
    weakerHand[3] = encodeCard('♦', 13);
    const weakerView = buildDynamicAnalysisView(
      stateWith({
        hand: weakerHand,
        handCounts: { S: 13, E: 13, N: 13, W: 13 },
        playedCards: [],
        currentTrick: [],
        litCards: [{ card: SHEEP, seat: 'N', isAuto: false }],
        firstLedSuitStatus: {
          '♠': 'NOT_LED',
          '♥': 'NOT_LED',
          '♦': 'NOT_LED',
          '♣': 'NOT_LED',
        },
        leaderSeat: 'S',
        turnSeat: 'S',
        trickNumber: 1,
      }),
    );
    const weakerSouth = weakerView?.seatOutlooks.find((row) => row.seat === 'S');
    expect(weakerSouth?.finalSheep).toBeLessThan(south?.finalSheep ?? 0);
    expect(weakerSouth?.finalSheep).toBeGreaterThan(0);
    expect(
      weakerView?.seatOutlooks.reduce((sum, row) => sum + row.finalSheep, 0),
    ).toBeCloseTo(1, 6);
  });

  it('marks cards of a suit with a sole remaining holder as 100% certain', () => {
    const CLUB_2 = encodeCard('♣', 2);
    const HEART_2 = encodeCard('♥', 2);
    const DIAMOND_2 = encodeCard('♦', 2);
    const SPADE_3 = encodeCard('♠', 3);
    const CLUB_A = encodeCard('♣', 14);
    const view = buildDynamicAnalysisView(
      stateWith({
        playedCards: [
          { seat: 'E', card: CLUB_2 },
          { seat: 'N', card: HEART_2 },
          { seat: 'W', card: DIAMOND_2 },
          { seat: 'S', card: SPADE_3 },
        ],
        currentTrick: [],
        trickNumber: 2,
        capturedCards: {
          S: [],
          E: [CLUB_2, HEART_2, DIAMOND_2, SPADE_3],
          N: [],
          W: [],
        },
        litCards: [],
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    const clubA = view.externalCards.find((row) => row.card === CLUB_A);
    expect(clubA).toBeDefined();
    expect(clubA?.probabilities.find((entry) => entry.seat === 'E')?.probability).toBe(1);
    expect(clubA?.certainty).toBe(1);
    expect(clubA?.certaintyLabel).toBe('100%');
    expect(clubA?.evidence).toContain('独家剩余·东');

    const east = view.seatOutlooks.find((row) => row.seat === 'E');
    expect(east?.captured.some((card) => card.label === '♥2')).toBe(true);
    const south = view.seatOutlooks.find((row) => row.seat === 'S');
    // East has captured a heart, so full-red is broken for the other seats.
    expect(south?.fullHearts.value).toBe(0);
  });

  it('builds a pre-play view during lighting so South can decide what to light', () => {
    const view = buildDynamicAnalysisView(
      stateWith({
        phase: 'LIGHTING',
        hand: ALL_CARDS.slice(0, 13),
        handCounts: { S: 13, E: 13, N: 13, W: 13 },
        capturedCards: { S: [], E: [], N: [], W: [] },
        playedCards: [],
        currentTrick: [],
        litCards: [],
        firstLedSuitStatus: {
          '♠': 'NOT_LED',
          '♥': 'NOT_LED',
          '♦': 'NOT_LED',
          '♣': 'NOT_LED',
        },
        trickNumber: 1,
        lightingStatus: [
          { seat: 'S', submitted: false, count: 0 },
          { seat: 'E', submitted: false, count: 0 },
          { seat: 'N', submitted: false, count: 0 },
          { seat: 'W', submitted: false, count: 0 },
        ],
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    expect(view.viewerSeat).toBe('S');
    expect(view.sampleCount).toBeGreaterThan(0);
    expect(view.externalCards).toHaveLength(39);
    expect(view.seatOutlooks).toHaveLength(4);
    expect(view.externalCards.every((row) => row.probabilities.length === 3)).toBe(
      true,
    );
  });

  it('returns null in other phases or without an own hand', () => {
    expect(buildDynamicAnalysisView(stateWith({ phase: 'DEAL_END' }))).toBeNull();
    expect(buildDynamicAnalysisView(stateWith({ phase: 'MATCH_END' }))).toBeNull();
    expect(buildDynamicAnalysisView(stateWith({ hand: [] }))).toBeNull();
  });

  it('does not treat big cards in my own hand as another seat holding', () => {
    const view = buildDynamicAnalysisView(stateWith());
    expect(view).not.toBeNull();
    if (view === null) return;

    for (const row of view.holdings.filter((entry) => !entry.isSelf)) {
      const labels = row.likely.map((item: { label: string }) => item.label);
      expect(labels).not.toContain('♠A');
      expect(labels).not.toContain('♥K');
      expect(labels).not.toContain('♦J');
      expect(labels).not.toContain('♣10');
    }
  });

  it('reports a completed full-red as 100% and keeps a held suit without external cards', () => {
    const heartTwo = encodeCard('♥', 2);
    const hand = [encodeCard('♣', 14)];
    const opponentHands = {
      E: [encodeCard('♠', 2)],
      N: [encodeCard('♦', 2)],
      W: [encodeCard('♦', 3)],
    };
    const currentTrick = [
      { seat: 'S' as const, card: heartTwo },
      { seat: 'E' as const, card: encodeCard('♣', 2) },
      { seat: 'N' as const, card: encodeCard('♣', 3) },
      { seat: 'W' as const, card: encodeCard('♣', 4) },
    ];
    const used = new Set([
      ...hand,
      ...opponentHands.E,
      ...opponentHands.N,
      ...opponentHands.W,
      ...currentTrick.map((play) => play.card),
    ]);
    // Trick 12 endgame: South won the first 11 tricks (12 hearts + key cards)
    // and is winning the last heart trick, so the sweep is already complete.
    const captured = ALL_CARDS.filter((card) => !used.has(card));
    expect(captured.filter((card) => cardSuit(card) === '♥')).toHaveLength(12);
    for (const key of [PIG, SHEEP, TRANSFORMER]) {
      expect(captured).toContain(key);
    }

    const seats = ['S', 'E', 'N', 'W'] as const;
    const playedCards: { seat: (typeof seats)[number]; card: number }[] = [];
    for (let index = 0; index < captured.length; index += 4) {
      captured.slice(index, index + 4).forEach((card, offset) => {
        playedCards.push({ seat: seats[offset]!, card });
      });
    }
    playedCards.push(...currentTrick);

    const view = buildDynamicAnalysisView(
      stateWith({
        hand,
        handCounts: { S: 1, E: 1, N: 1, W: 1 },
        capturedCards: { S: captured, E: [], N: [], W: [] },
        playedCards,
        currentTrick,
        litCards: [],
        firstLedSuitStatus: {
          '♠': 'LED',
          '♥': 'LED',
          '♦': 'LED',
          '♣': 'LED',
        },
        trickNumber: 12,
      }),
    );
    expect(view).not.toBeNull();
    if (view === null) return;

    expect(view.heartFullRed.label).toBe('已成全红');
    expect(view.heartFullRed.sweepFeasible).toBe(true);
    expect(view.heartFullRed.total.value).toBe(1);
    expect(view.heartFullRed.ph0.value).toBe(1);
    const south = view.seatOutlooks.find((row) => row.seat === 'S');
    expect(south?.fullHearts.value).toBe(1);
    expect(south?.slam.value).toBe(1);

    // Every club is either in South's hand or already played, so the main table
    // has no external club rows. The suit group must still list South's ♣A.
    const remaining = view.externalCards.filter((row) => !row.isPlayed);
    expect(remaining.filter((row) => row.suit === '♣')).toHaveLength(0);
    const groups = groupExternalCardsBySuit(remaining, hand);
    expect(groups.map((group) => group.suit)).toContain('♣');
    expect(groups.find((group) => group.suit === '♣')?.rows).toHaveLength(0);
  });

  it('drops the viewer-held empty suit group when the search excludes it', () => {
    const row = { suit: '♠' as const, rank: 2, isKey: false };
    const hand = [encodeCard('♣', 14)];
    const matchesQuery = (
      entry: { suit: string },
      term: string,
    ): boolean => term.length === 0 || entry.suit.includes(term);

    expect(
      groupExternalCardsBySuit([row], hand, { matchesQuery }).map(
        (group) => group.suit,
      ),
    ).toEqual(['♠', '♣']);
    expect(
      groupExternalCardsBySuit([row], hand, {
        query: '♥',
        matchesQuery,
      }),
    ).toEqual([]);
  });
});
