import { describe, expect, it } from 'vitest';
import { encodeCard, type CardCode, type Seat, type TrickPlay } from '@card-platform/pig-domain';
import {
  PLAY_COLUMNS,
  buildDealRoundScore,
  buildPlayRows,
  buildSeatGoods,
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
      deal: { A: 890, B: -900 },
      after: { A: 990, B: -1000 },
    });
  });

  it('returns null when the selected deal is not available', () => {
    expect(buildDealRoundScore([deal1], { roundNumber: 1, dealNumber: 2 })).toBeNull();
    expect(buildDealRoundScore([], deal1)).toBeNull();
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
