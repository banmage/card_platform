import { describe, expect, it } from 'vitest';
import { encodeCard, type CardCode, type Seat } from '@card-platform/pig-domain';
import {
  buildPlayChoices,
  findDealCorrection,
  upsertDealCorrection,
  type DealCorrection,
} from './dealAnnotations';

const C = encodeCard;

function hands(
  cards: Record<Seat, CardCode[]>,
): Record<Seat, readonly CardCode[]> {
  return cards;
}

describe('deal play choices', () => {
  it('reconstructs legal alternatives for every recorded play', () => {
    const choices = buildPlayChoices({
      originalHands: hands({
        S: [C('♠', 2), C('♠', 5), C('♥', 3)],
        W: [C('♠', 3), C('♠', 6), C('♥', 4)],
        N: [C('♠', 4), C('♠', 7), C('♥', 5)],
        E: [C('♠', 8), C('♥', 6), C('♦', 2)],
      }),
      litCards: [],
      playedCards: [
        { seat: 'S', card: C('♠', 2) },
        { seat: 'W', card: C('♠', 3) },
        { seat: 'N', card: C('♠', 4) },
        { seat: 'E', card: C('♠', 8) },
      ],
    });

    expect(choices.map(({ playIndex, trickNumber, playInTrick, seat }) => ({
      playIndex,
      trickNumber,
      playInTrick,
      seat,
    }))).toEqual([
      { playIndex: 0, trickNumber: 1, playInTrick: 0, seat: 'S' },
      { playIndex: 1, trickNumber: 1, playInTrick: 1, seat: 'W' },
      { playIndex: 2, trickNumber: 1, playInTrick: 2, seat: 'N' },
      { playIndex: 3, trickNumber: 1, playInTrick: 3, seat: 'E' },
    ]);

    expect(choices[0]?.alternatives).toEqual([C('♠', 5), C('♥', 3)]);
    expect(choices[1]?.alternatives).toEqual([C('♠', 6)]);
    expect(choices[2]?.alternatives).toEqual([C('♠', 7)]);
    expect(choices[3]?.alternatives).toEqual([]);
  });
});

describe('deal correction annotations', () => {
  const first: DealCorrection = {
    roundNumber: 1,
    dealNumber: 1,
    playIndex: 2,
    trickNumber: 1,
    playInTrick: 2,
    seat: 'N',
    originalCard: C('♠', 4),
    correctedCard: C('♥', 5),
    errorReason: '没有跟出领出花色',
    recommendationReason: '先垫红桃',
  };
  const replacement: DealCorrection = {
    ...first,
    correctedCard: C('♠', 7),
    errorReason: '应该用大牌控墩',
    recommendationReason: '',
  };

  it('replaces an earlier annotation for the same play', () => {
    const updated = upsertDealCorrection([first], replacement);
    expect(updated).toEqual([replacement]);
    expect(findDealCorrection(updated, 1, 1, 2)).toEqual(replacement);
    expect(findDealCorrection(updated, 1, 2, 2)).toBeNull();
  });

  it('keeps annotations for different plays ordered by play index', () => {
    const later = { ...first, playIndex: 8, trickNumber: 3, playInTrick: 0 };
    expect(upsertDealCorrection([later, first], replacement).map(({ playIndex }) => playIndex)).toEqual([
      2,
      8,
    ]);
  });
});
