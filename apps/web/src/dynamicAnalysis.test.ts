import { describe, expect, it } from 'vitest';
import {
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type MatchGameState,
} from '@card-platform/pig-domain';
import { buildDynamicAnalysisView } from './dynamicAnalysis';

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
  });

  it('marks revealed and held key cards as certain and samples the rest', () => {
    const view = buildDynamicAnalysisView(stateWith());
    expect(view).not.toBeNull();
    if (view === null) return;

    const pig = view.keyCards.find((row) => row.id === 'PIG_SQ');
    expect(pig?.known).toBe('已亮：东');
    expect(pig?.probabilities).toEqual([]);

    const sheep = view.keyCards.find((row) => row.id === 'SHEEP_DJ');
    expect(sheep?.known).toBe('在我手中');

    const heartA = view.keyCards.find((row) => row.id === 'HEART_A');
    expect(heartA?.known).toBeNull();
    const total = heartA?.probabilities.reduce((sum, entry) => sum + entry.probability, 0) ?? 0;
    expect(total).toBeCloseTo(1, 5);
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
    expect(pig?.firstLead).toBe('已解除');

    expect(view.seatOutlooks.map((row) => row.seat)).toEqual(['S', 'E', 'N', 'W']);
    const east = view.seatOutlooks.find((row) => row.seat === 'E');
    const south = view.seatOutlooks.find((row) => row.seat === 'S');
    expect(east?.pig).toBe(1);
    expect(south?.pig).toBe(0);
    for (const row of view.seatOutlooks) {
      percentRange(row.fullHearts.value);
      percentRange(row.slam.value);
      expect(row.heartsNegative).toBeLessThanOrEqual(0);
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

  it('returns null outside the play phase or without an own hand', () => {
    expect(buildDynamicAnalysisView(stateWith({ phase: 'LIGHTING' }))).toBeNull();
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
});
