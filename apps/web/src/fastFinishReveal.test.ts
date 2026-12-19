import { describe, expect, it } from 'vitest';
import { shouldRevealOtherSeatHands } from './fastFinishReveal';

describe('shouldRevealOtherSeatHands', () => {
  const state = (
    phase: 'LIGHTING' | 'PLAYING' | 'DEAL_END' | 'MATCH_END',
    fastFinish: { mode: 'DEAL_END' | 'AUTO_PLAY'; reason: 'NO_SCORING_CARDS' | 'UNBEATABLE_LEADER'; leaderSeat: 'S' } | null,
  ) => ({ phase, fastFinish });

  it('stays closed outside an active fast-finish window', () => {
    expect(shouldRevealOtherSeatHands(null, false)).toBe(false);
    expect(shouldRevealOtherSeatHands(state('LIGHTING', null), false)).toBe(false);
    expect(shouldRevealOtherSeatHands(state('PLAYING', null), false)).toBe(false);
    expect(shouldRevealOtherSeatHands(state('DEAL_END', null), false)).toBe(false);
  });

  it('opens once either fast-finish reason is detected', () => {
    expect(
      shouldRevealOtherSeatHands(
        state('PLAYING', {
          mode: 'AUTO_PLAY',
          reason: 'UNBEATABLE_LEADER',
          leaderSeat: 'S',
        }),
        false,
      ),
    ).toBe(true);
    expect(
      shouldRevealOtherSeatHands(
        state('PLAYING', {
          mode: 'DEAL_END',
          reason: 'NO_SCORING_CARDS',
          leaderSeat: 'S',
        }),
        false,
      ),
    ).toBe(true);
  });

  it('stays open while fast-finish tricks are stepped card by card', () => {
    expect(shouldRevealOtherSeatHands(state('PLAYING', null), true)).toBe(true);
    expect(shouldRevealOtherSeatHands(state('DEAL_END', null), true)).toBe(false);
  });
});
