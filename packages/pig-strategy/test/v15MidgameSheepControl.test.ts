import { describe, expect, it } from 'vitest';
import {
  cardSuit,
  encodeCard,
  type PlayDecisionContext,
} from '@card-platform/pig-domain';
import { choosePlayV15 } from '../src/v15/play';

const C = encodeCard;

/**
 * Mid-game position: the opponent on our right has lit the sheep and is
 * cashing a boss diamond. We still hold the only diamond above the sheep.
 */
function context(overrides: Partial<PlayDecisionContext> = {}): PlayDecisionContext {
  const hand = [
    C('♦', 13), C('♦', 3), C('♦', 2),
    C('♠', 12), C('♠', 11), C('♠', 3),
    C('♥', 8),
  ];
  return {
    seat: 'E',
    hand,
    legalCards: [C('♦', 13), C('♦', 3), C('♦', 2)],
    currentTrick: [{ seat: 'S', card: C('♦', 14) }],
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [C('♦', 11)],
    revealedLights: [{ card: C('♦', 11), seat: 'S', isAuto: false }],
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 7,
    firstLedSuitStatus: {
      '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED',
    },
    playedCards: [{ seat: 'S', card: C('♦', 14) }],
    handCounts: { S: 6, E: 7, N: 7, W: 7 },
    leaderSeat: 'S',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 1 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    ...overrides,
  };
}

describe('V1.5 mid-game sheep-control preservation', () => {
  it('keeps the boss diamond above the live lit sheep when the trick is already lost', () => {
    /*
     * South's ♦A has already won the trick and the lit ♦J is still live.
     * Spending ♦K here cannot win the trick; it only removes the only card
     * that can overtake the sheep on South's next diamond lead. The P-34
     * control-preservation rule must not be limited to the last five cards.
     */
    const decision = choosePlayV15(context());
    expect(decision.card).not.toBe(C('♦', 13));
    expect([C('♦', 3), C('♦', 2)]).toContain(decision.card);
    expect(decision.reason).toContain('P-34');
    expect(decision.reason).toContain('保留可擒亮羊');
  });

  it('does not apply the preservation bias when the sheep is not lit', () => {
    /*
     * Without a live lit sheep, ♦K is just an ordinary boss card. Keeping it
     * is not a task, and the normal follow-suit preference for a low card
     * does not need to be overridden by P-34.
     */
    const decision = choosePlayV15(context({
      litCards: [],
      revealedLights: [],
    }));
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.reason).not.toContain('P-34');
  });

  it('does not apply the preservation bias after the lit sheep is captured', () => {
    /*
     * Once the sheep has already been taken, the diamond above it no longer
     * guards anything. The rule must release instead of permanently treating
     * the boss diamond as untouchable.
     */
    const decision = choosePlayV15(context({
      capturedCards: {
        S: [C('♦', 11)],
        E: [], N: [], W: [],
      },
    }));
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.reason).not.toContain('P-34');
  });

  it('uses the preserved boss diamond to capture the sheep on the next lead', () => {
    /*
     * The complement of the first case: after shedding a low diamond, South
     * leads the lit sheep. The kept ♦K must now overtake it, proving the
     * preserved control is actually spent on the capture rather than hoarded.
     */
    const first = choosePlayV15(context());
    const trick7 = [
      { seat: 'S' as const, card: C('♦', 14) },
      { seat: 'E' as const, card: first.card },
      { seat: 'N' as const, card: C('♦', 12) },
      { seat: 'W' as const, card: C('♦', 7) },
    ];
    const nextHand = context().hand.filter((card) => card !== first.card);
    const nextDecision = choosePlayV15(context({
      hand: nextHand,
      legalCards: nextHand.filter((card) => cardSuit(card) === '♦'),
      currentTrick: [{ seat: 'S', card: C('♦', 11) }],
      capturedCards: { S: trick7.map(({ card }) => card), E: [], N: [], W: [] },
      trickNumber: 8,
      playedCards: [...trick7, { seat: 'S', card: C('♦', 11) }],
      handCounts: { S: 6, E: nextHand.length, N: 7, W: 7 },
    }));
    expect(nextDecision.card).toBe(C('♦', 13));
    expect(nextDecision.reason).toContain('我方收下羊');
  });
});