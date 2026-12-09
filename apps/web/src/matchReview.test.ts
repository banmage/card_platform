import { describe, expect, it } from 'vitest';
import type { DealRecord, Seat } from '@card-platform/pig-domain';
import type { DealCorrection } from './dealAnnotations';
import type { CompletedMatchExport } from './dealReview';
import { nextMatchNumber, resolveMatchReview } from './matchReview';

function deal(roundNumber: number, dealNumber: number): DealRecord {
  return { roundNumber, dealNumber } as unknown as DealRecord;
}

function archivedMatch(
  matchNumber: number,
  matchKey: string,
  deals: readonly DealRecord[],
  corrections: readonly DealCorrection[] = [],
  humanSeats: readonly Seat[] = ['S'],
): CompletedMatchExport {
  return { matchNumber, matchKey, deals, corrections, humanSeats };
}

describe('match history numbering', () => {
  it('always offers the next number after the highest archived 盘', () => {
    expect(nextMatchNumber([])).toBe(1);
    expect(nextMatchNumber([{ matchNumber: 1 }])).toBe(2);
    expect(nextMatchNumber([{ matchNumber: 3 }, { matchNumber: 1 }, { matchNumber: 2 }])).toBe(4);
  });
});

describe('match review selection', () => {
  it('falls back to the live match when nothing is selected', () => {
    const liveDeal = deal(1, 2);
    const source = resolveMatchReview({
      selectedMatchNumber: null,
      currentMatchNumber: 2,
      currentMatchKey: 'local:live',
      currentDeals: [liveDeal],
      currentHumanSeats: ['S'],
      completedMatches: [archivedMatch(1, 'local:old', [deal(1, 1)])],
    });

    expect(source.matchNumber).toBe(2);
    expect(source.matchKey).toBe('local:live');
    expect(source.deals).toEqual([liveDeal]);
    expect(source.humanSeats).toEqual(['S']);
    expect(source.archived).toBe(false);
  });

  it('switches to an archived match and marks it read-only', () => {
    const archivedDeal = deal(4, 3);
    const corrections: DealCorrection[] = [
      {
        roundNumber: 4,
        dealNumber: 3,
        playIndex: 7,
        trickNumber: 2,
        playInTrick: 3,
        seat: 'E',
        originalCard: 1,
        correctedCard: 2,
        errorReason: '测试',
        recommendationReason: '',
      },
    ];
    const source = resolveMatchReview({
      selectedMatchNumber: 1,
      currentMatchNumber: 2,
      currentMatchKey: 'local:live',
      currentDeals: [deal(1, 1)],
      currentHumanSeats: ['S'],
      completedMatches: [
        archivedMatch(1, 'local:old', [archivedDeal], corrections, ['E']),
      ],
    });

    expect(source.matchNumber).toBe(1);
    expect(source.matchKey).toBe('local:old');
    expect(source.deals).toEqual([archivedDeal]);
    expect(source.humanSeats).toEqual(['E']);
    expect(source.snapshotCorrections).toEqual(corrections);
    expect(source.archived).toBe(true);
  });

  it('keeps the just-finished live match editable', () => {
    const source = resolveMatchReview({
      selectedMatchNumber: 3,
      currentMatchNumber: 3,
      currentMatchKey: 'local:live',
      currentDeals: [deal(5, 2)],
      currentHumanSeats: ['S'],
      completedMatches: [archivedMatch(3, 'local:live', [deal(5, 2)])],
    });

    expect(source.matchNumber).toBe(3);
    expect(source.matchKey).toBe('local:live');
    expect(source.archived).toBe(false);
  });

  it('ignores an unknown selected 盘 instead of blanking the review', () => {
    const source = resolveMatchReview({
      selectedMatchNumber: 99,
      currentMatchNumber: 2,
      currentMatchKey: 'local:live',
      currentDeals: [deal(1, 1)],
      currentHumanSeats: ['S'],
      completedMatches: [],
    });

    expect(source.matchNumber).toBe(2);
    expect(source.deals).toHaveLength(1);
    expect(source.archived).toBe(false);
  });
});
