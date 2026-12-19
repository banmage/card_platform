import { describe, expect, it } from 'vitest';
import { encodeCard, type CardCode, type Seat, type TrickPlay } from '@card-platform/pig-domain';
import {
  PLAY_COLUMNS,
  buildDealExportData,
  buildDealRoundScore,
  buildPlayRows,
  buildSeatGoods,
  makeDealId,
  makeTrickId,
  type DealExportSource,
} from './dealReview';

const C = encodeCard;

function trick(...plays: TrickPlay[]): TrickPlay[] {
  return plays;
}

describe('deal review replay matrix', () => {
  it('uses the 北→西→南→东 wrap header', () => {
    expect(PLAY_COLUMNS).toEqual(['N', 'W', 'S', 'E', 'N', 'W', 'S']);
  });

  it('places each trick under the seat columns starting from its leader', () => {
    const playedCards = [
      ...trick(
        { seat: 'N', card: C('♠', 2) },
        { seat: 'W', card: C('♠', 3) },
        { seat: 'S', card: C('♠', 4) },
        { seat: 'E', card: C('♠', 5) },
      ),
      ...trick(
        { seat: 'E', card: C('♥', 5) },
        { seat: 'N', card: C('♥', 6) },
        { seat: 'W', card: C('♥', 7) },
        { seat: 'S', card: C('♥', 8) },
      ),
      ...trick(
        { seat: 'W', card: C('♦', 2) },
        { seat: 'S', card: C('♦', 3) },
        { seat: 'E', card: C('♦', 4) },
        { seat: 'N', card: C('♦', 5) },
      ),
    ];

    const rows = buildPlayRows({ playedCards });

    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.index)).toEqual([0, 1, 2]);

    expect(rows[0]?.leader).toBe('N');
    expect(rows[0]?.winner).toBe('E');
    expect(rows[0]?.cells.map((cell) => cell.card)).toEqual([
      C('♠', 2),
      C('♠', 3),
      C('♠', 4),
      C('♠', 5),
      null,
      null,
      null,
    ]);
    expect(rows[0]?.cells.map((cell) => cell.position)).toEqual([...PLAY_COLUMNS]);
    expect(rows[0]?.cells.map((cell) => cell.playIndex)).toEqual([0, 1, 2, 3, null, null, null]);
    expect(rows[1]?.cells.map((cell) => cell.playIndex)).toEqual([null, null, null, 4, 5, 6, 7]);
    expect(rows[2]?.cells.map((cell) => cell.playIndex)).toEqual([null, 8, 9, 10, 11, null, null]);

    expect(rows[1]?.leader).toBe('E');
    expect(rows[1]?.winner).toBe('S');
    expect(rows[1]?.cells.map((cell) => cell.card)).toEqual([
      null,
      null,
      null,
      C('♥', 5),
      C('♥', 6),
      C('♥', 7),
      C('♥', 8),
    ]);

    expect(rows[2]?.leader).toBe('W');
    expect(rows[2]?.winner).toBe('N');
    expect(rows[2]?.cells.map((cell) => cell.card)).toEqual([
      null,
      C('♦', 2),
      C('♦', 3),
      C('♦', 4),
      C('♦', 5),
      null,
      null,
    ]);
  });

  it('ignores an incomplete final trick and empty input', () => {
    expect(buildPlayRows(null)).toEqual([]);
    expect(buildPlayRows({ playedCards: [] })).toEqual([]);
    expect(
      buildPlayRows({
        playedCards: [
          { seat: 'N', card: C('♠', 2) },
          { seat: 'W', card: C('♠', 3) },
          { seat: 'S', card: C('♠', 4) },
        ],
      }),
    ).toEqual([]);
  });
});

describe('deal round score progression', () => {
  const deal1 = {
    roundNumber: 1,
    dealNumber: 1,
    score: {
      teams: { A: 100, B: -100 },
      isSlam: false,
      slamSeat: null,
      slamAllLit: false,
    },
  };
  const deal2 = {
    roundNumber: 1,
    dealNumber: 2,
    score: {
      teams: { A: -50, B: 50 },
      isSlam: false,
      slamSeat: null,
      slamAllLit: false,
    },
  };
  const round2Deal1 = {
    roundNumber: 2,
    dealNumber: 1,
    score: {
      teams: { A: 30, B: -30 },
      isSlam: false,
      slamSeat: null,
      slamAllLit: false,
    },
  };

  it('accumulates deals within the same round', () => {
    expect(buildDealRoundScore([deal1, deal2], deal2)).toEqual({
      before: { A: 100, B: -100 },
      deal: { A: -50, B: 50 },
      after: { A: 50, B: -50 },
    });
  });

  it('keeps an imported trial deal anchored to its recorded pre-deal score', () => {
    const trialDeal = {
      ...deal1,
      scoresBefore: { A: 250, B: -250 },
    };
    expect(buildDealRoundScore([trialDeal], trialDeal)).toEqual({
      before: { A: 250, B: -250 },
      deal: { A: 100, B: -100 },
      after: { A: 350, B: -350 },
    });
  });

  it('starts a new round from zero', () => {
    expect(buildDealRoundScore([deal1, deal2, round2Deal1], round2Deal1)).toEqual({
      before: { A: 0, B: 0 },
      deal: { A: 30, B: -30 },
      after: { A: 30, B: -30 },
    });
  });

  it('lets a slam replace the round total while keeping before + deal = after', () => {
    const slam = {
      roundNumber: 1,
      dealNumber: 2,
      score: {
        teams: { A: 0, B: 0 },
        isSlam: true,
        slamSeat: 'S' as const,
        slamAllLit: false,
      },
    };

    expect(buildDealRoundScore([deal1, slam], slam)).toEqual({
      before: { A: 100, B: -100 },
      deal: { A: 890, B: -1100 },
      after: { A: 990, B: -1200 },
    });
  });

  it('returns null when the selected deal is not available', () => {
    expect(buildDealRoundScore([deal1], { roundNumber: 1, dealNumber: 2 })).toBeNull();
    expect(buildDealRoundScore([], deal1)).toBeNull();
  });
});

describe('deal play-data export', () => {
  const played = [
    { seat: 'S' as const, card: C('♠', 2) },
    { seat: 'W' as const, card: C('♠', 3) },
    { seat: 'N' as const, card: C('♠', 4) },
    { seat: 'E' as const, card: C('♠', 5) },
  ];
  const deal1: DealExportSource = {
    roundNumber: 1,
    dealNumber: 1,
    score: {
      teams: { A: 100, B: -100 },
      isSlam: false,
      slamSeat: null,
      slamAllLit: false,
    },
    litCards: [{ seat: 'S', card: C('♠', 12), isAuto: false }],
    playedCards: played,
  };
  const deal2: DealExportSource = {
    roundNumber: 1,
    dealNumber: 2,
    score: {
      teams: { A: -50, B: 50 },
      isSlam: false,
      slamSeat: null,
      slamAllLit: false,
    },
    litCards: [{ seat: 'E', card: C('♥', 14), isAuto: true }],
    playedCards: played,
  };
  const round2Deal1: DealExportSource = {
    roundNumber: 2,
    dealNumber: 1,
    score: {
      teams: { A: 30, B: -30 },
      isSlam: false,
      slamSeat: null,
      slamAllLit: false,
    },
    litCards: [],
    playedCards: played,
  };

  it('declares seat player names and team names first', () => {
    const data = buildDealExportData(
      [deal1],
      { kind: 'deal', matchNumber: 1, roundNumber: 1, dealNumber: 1 },
      { humanSeats: ['S'] },
    );

    expect(data.seats).toEqual({
      E: { name: '东家（AI）', team: 'B队' },
      S: { name: '南家（真人）', team: 'A队' },
      W: { name: '西家（AI）', team: 'B队' },
      N: { name: '北家（AI）', team: 'A队' },
    });
  });

  it('exports one deal with the pre-deal score and raw light/play data only', () => {
    const data = buildDealExportData([deal1, deal2], {
      kind: 'deal',
      matchNumber: 3,
      roundNumber: 1,
      dealNumber: 2,
    });

    expect(data.scope).toBe('deal');
    expect(data.matchNumber).toBe(3);
    expect(data.roundNumber).toBe(1);
    expect(data.deals).toEqual([
      {
        dealId: '3_1_2',
        matchNumber: 3,
        roundNumber: 1,
        dealNumber: 2,
        scoresBefore: { A: 100, B: -100 },
        litCards: [{ seat: 'E', card: C('♥', 14), isAuto: true }],
        playedCards: played,
        corrections: [],
      },
    ]);
    expect(Object.keys(data.deals[0]!)).toEqual([
      'dealId',
      'matchNumber',
      'roundNumber',
      'dealNumber',
      'scoresBefore',
      'litCards',
      'playedCards',
      'corrections',
    ]);
  });

  it('keeps the recorded pre-deal score when a trial deal is exported again', () => {
    const trialDeal: DealExportSource = {
      ...deal1,
      scoresBefore: { A: 250, B: -250 },
    };
    const data = buildDealExportData([trialDeal], {
      kind: 'deal',
      matchNumber: 4,
      roundNumber: 1,
      dealNumber: 1,
    });

    expect(data.deals[0]?.scoresBefore).toEqual({ A: 250, B: -250 });
  });

  it('exports human corrections with the selected deal only', () => {
    const data = buildDealExportData(
      [deal1, deal2],
      { kind: 'deal', matchNumber: 1, roundNumber: 1, dealNumber: 2 },
      {
        corrections: [
          {
            roundNumber: 1,
            dealNumber: 2,
            playIndex: 1,
            trickNumber: 1,
            playInTrick: 1,
            seat: 'W',
            originalCard: C('♠', 3),
            correctedCard: C('♠', 2),
            errorReason: '不该顶队友的牌',
            recommendationReason: '先出小牌保留控制',
          },
          {
            roundNumber: 1,
            dealNumber: 1,
            playIndex: 0,
            trickNumber: 1,
            playInTrick: 0,
            seat: 'S',
            originalCard: C('♠', 2),
            correctedCard: C('♠', 4),
            errorReason: '另一副的标注',
            recommendationReason: '',
          },
        ],
      },
    );

    expect(data.deals[0]?.corrections).toEqual([
      {
        dealId: '1_1_2',
        trickId: '1_1_2.01',
        playIndex: 1,
        trickNumber: 1,
        playInTrick: 1,
        seat: 'W',
        originalCard: C('♠', 3),
        correctedCard: C('♠', 2),
        errorReason: '不该顶队友的牌',
        recommendationReason: '先出小牌保留控制',
      },
    ]);
  });

  it('builds 盘_局_副 and deal.trick identifiers', () => {
    expect(makeDealId(1, 1, 1)).toBe('1_1_1');
    expect(makeTrickId('1_1_1', 3)).toBe('1_1_1.03');
    expect(makeTrickId('12_5_20', 13)).toBe('12_5_20.13');
  });

  it('exports a whole round in order', () => {
    const round = buildDealExportData([round2Deal1, deal2, deal1], {
      kind: 'round',
      matchNumber: 1,
      roundNumber: 1,
    });
    expect(round.scope).toBe('round');
    expect(round.roundNumber).toBe(1);
    expect(round.deals.map(({ dealNumber }) => dealNumber)).toEqual([1, 2]);
    expect(round.deals[1]?.scoresBefore).toEqual({ A: 100, B: -100 });
  });

  it('exports every completed deal of the selected 盘 in 局/副 order', () => {
    const match = buildDealExportData([round2Deal1, deal2, deal1], {
      kind: 'match',
      matchNumber: 2,
    });
    expect(match.scope).toBe('match');
    expect(match.matchNumber).toBe(2);
    expect(match.roundNumber).toBeUndefined();
    expect(match.deals.map(({ dealId }) => dealId)).toEqual(['2_1_1', '2_1_2', '2_2_1']);
    expect(match.deals[2]?.scoresBefore).toEqual({ A: 0, B: 0 });
  });
});

describe('deal review goods', () => {
  it('lists only pigs, sheep, transformers and hearts per seat', () => {
    const captured = (cards: CardCode[]) => cards;
    const deal = {
      capturedCards: {
        S: captured([C('♠', 12), C('♥', 5), C('♠', 2), C('♦', 11)]),
        E: captured([C('♣', 10), C('♥', 2), C('♦', 3)]),
        N: captured([C('♠', 14), C('♣', 4)]),
        W: captured([C('♥', 14), C('♥', 9), C('♠', 5)]),
      } satisfies Record<Seat, CardCode[]>,
    };

    expect(buildSeatGoods(deal)).toEqual({
      S: [C('♠', 12), C('♥', 5), C('♦', 11)],
      E: [C('♥', 2), C('♣', 10)],
      N: [],
      W: [C('♥', 14), C('♥', 9)],
    });
  });

  it('returns empty lists when no deal is selected', () => {
    expect(buildSeatGoods(null)).toEqual({ S: [], E: [], N: [], W: [] });
  });
});
