import { describe, expect, it } from 'vitest';
import { encodeCard, type CardCode, type Seat } from '../src/cards';
import {
  EMPTY_FIRST_LED_STATUS,
  getLegalCards,
  pickTimeoutCard,
  resolveTrickWinner,
  type FirstLedStatus,
  type TrickPlay,
} from '../src/legality';
import { isScoringCard } from '../src/scoring';

const card = (suit: '♠' | '♥' | '♦' | '♣', rank: number) => encodeCard(suit, rank);

describe('getLegalCards', () => {
  it('filters a lit card from the first lead of its suit', () => {
    const hand = [card('♠', 12), card('♠', 3), card('♥', 2)];
    expect(getLegalCards(hand, [], [card('♠', 12)], EMPTY_FIRST_LED_STATUS)).toEqual([
      card('♠', 3),
      card('♥', 2),
    ]);
  });

  it('allows a lit card as a lead after that suit has already been led', () => {
    const status: FirstLedStatus = { ...EMPTY_FIRST_LED_STATUS, '♠': 'LED' };
    const pig = card('♠', 12);
    expect(getLegalCards([pig], [], [pig], status)).toEqual([pig]);
  });

  it('uses the lead-suit fallback when every held card of that suit is lit', () => {
    const pig = card('♠', 12);
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♠', 2) }];
    expect(getLegalCards([pig, card('♥', 2)], trick, [pig], EMPTY_FIRST_LED_STATUS)).toEqual([
      pig,
    ]);
  });

  it('filters a lit card from the forced follow on the suit’s first lead', () => {
    const pig = card('♠', 12);
    const three = card('♠', 3);
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♠', 2) }];
    expect(
      getLegalCards([pig, three], trick, [pig], EMPTY_FIRST_LED_STATUS),
    ).toEqual([three]);
  });

  it('forces the lit card when it is the only card left in the led suit', () => {
    const pig = card('♠', 12);
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♠', 2) }];
    expect(getLegalCards([pig], trick, [pig], EMPTY_FIRST_LED_STATUS)).toEqual([pig]);
  });

  it('allows following with a lit card after the suit has been led once', () => {
    const sheep = card('♦', 11);
    const three = card('♦', 3);
    const status: FirstLedStatus = { ...EMPTY_FIRST_LED_STATUS, '♦': 'LED' };
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♦', 2) }];
    expect(getLegalCards([sheep, three], trick, [sheep], status)).toEqual([sheep, three]);
  });

  it('allows discarding a lit card off-suit on a suit’s first lead', () => {
    const sheep = card('♦', 11);
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♠', 2) }];
    expect(getLegalCards([sheep], trick, [sheep], EMPTY_FIRST_LED_STATUS)).toEqual([sheep]);
  });

  it('requires following suit when possible and permits discards when void', () => {
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♦', 2) }];
    expect(
      getLegalCards(
        [card('♦', 3), card('♠', 2)],
        trick,
        [],
        EMPTY_FIRST_LED_STATUS,
      ),
    ).toEqual([card('♦', 3)]);
    expect(
      getLegalCards([card('♠', 2), card('♥', 2)], trick, [], EMPTY_FIRST_LED_STATUS),
    ).toEqual([card('♠', 2), card('♥', 2)]);
  });

  it('does not consume first-lead restrictions when a lit card is discarded off-suit', () => {
    const pig = card('♠', 12);
    const trick: TrickPlay[] = [{ seat: 'S', card: card('♥', 2) }];
    expect(getLegalCards([pig], trick, [pig], EMPTY_FIRST_LED_STATUS)).toEqual([pig]);
  });

  it('rejects malformed hands and impossible trick sizes', () => {
    expect(() => getLegalCards([], [], [], EMPTY_FIRST_LED_STATUS)).toThrow('empty hand');
    expect(() =>
      getLegalCards([card('♠', 2), card('♠', 2)], [], [], EMPTY_FIRST_LED_STATUS),
    ).toThrow('duplicate');
    const overfullTrick: TrickPlay[] = [
      { seat: 'S', card: card('♠', 2) },
      { seat: 'E', card: card('♠', 3) },
      { seat: 'N', card: card('♠', 4) },
      { seat: 'W', card: card('♠', 5) },
    ];
    expect(() => getLegalCards([card('♠', 6)], overfullTrick, [], EMPTY_FIRST_LED_STATUS)).toThrow(
      'more than three',
    );
  });
});

describe('OPS-02 timeout cards', () => {
  it('classifies scoring cards as pig, sheep, transformer and every heart', () => {
    expect(isScoringCard(card('♠', 12))).toBe(true);
    expect(isScoringCard(card('♦', 11))).toBe(true);
    expect(isScoringCard(card('♣', 10))).toBe(true);
    expect(isScoringCard(card('♥', 2))).toBe(true);
    expect(isScoringCard(card('♠', 2))).toBe(false);
    expect(isScoringCard(card('♦', 12))).toBe(false);
  });

  it('prefers a non-scoring card even when it outranks a scoring card', () => {
    expect(pickTimeoutCard([card('♥', 2), card('♠', 14)])).toBe(card('♠', 14));
    expect(pickTimeoutCard([card('♠', 12), card('♦', 3)])).toBe(card('♦', 3));
  });

  it('falls back to the smallest scoring card by rank and suit order', () => {
    expect(pickTimeoutCard([card('♠', 12), card('♣', 10), card('♥', 2), card('♦', 11)])).toBe(
      card('♥', 2),
    );
  });

  it('uses ♠ < ♥ < ♦ < ♣ for equal ranks and rejects empty sets', () => {
    expect(pickTimeoutCard([card('♣', 5), card('♥', 5), card('♦', 5), card('♠', 5)])).toBe(
      card('♠', 5),
    );
    expect(() => pickTimeoutCard([])).toThrow('empty legal set');
    expect(() => pickTimeoutCard([card('♠', 2), card('♠', 2)])).toThrow('duplicates');
  });
});

describe('resolveTrickWinner', () => {
  it('returns the highest card of the led suit, regardless of off-suit rank', () => {
    const trick: TrickPlay[] = [
      { seat: 'S', card: card('♦', 10) },
      { seat: 'E', card: card('♠', 14) },
      { seat: 'N', card: card('♦', 12) },
      { seat: 'W', card: card('♦', 11) },
    ];
    expect(resolveTrickWinner(trick)).toBe('N');
  });

  it('rejects incomplete or duplicate-seat tricks', () => {
    const partial: TrickPlay[] = [{ seat: 'S', card: card('♠', 2) }];
    expect(() => resolveTrickWinner(partial)).toThrow('four cards');
    const duplicateSeats: TrickPlay[] = [
      { seat: 'S', card: card('♠', 2) },
      { seat: 'S', card: card('♠', 3) },
      { seat: 'N', card: card('♠', 4) },
      { seat: 'W', card: card('♠', 5) },
    ];
    expect(() => resolveTrickWinner(duplicateSeats)).toThrow('one card from each seat');
  });
});
