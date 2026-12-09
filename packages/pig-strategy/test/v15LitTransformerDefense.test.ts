import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { choosePlayV15 } from '../src/v15/play';

const C = encodeCard;

function context(overrides: Partial<PlayDecisionContext> & {
  readonly seat: Seat;
  readonly hand: readonly CardCode[];
  readonly legalCards: readonly CardCode[];
}): PlayDecisionContext {
  return {
    currentTrick: [],
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [],
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 1,
    firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    playedCards: [],
    handCounts: { S: 13, E: 13, N: 13, W: 13 },
    leaderSeat: 'S',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    ...overrides,
  };
}

describe('V1.5 endgame negative-trick protection (P-62)', () => {
  it('ducks an opponent-led clean trick instead of overtaking with the boss', () => {
    /*
     * Replays 1_4_1 trick 9: West leads ♦8, South follows with ♦K/♦3/♦2 and
     * East/North are still to act. ♦K would win a trick that currently has no
     * points, but the void opponents behind South dump hearts into it. P-34
     * "shed the boss" must yield to "do not take a negative trick".
     */
    const decision = choosePlayV15(context({
      seat: 'S',
      hand: [C('♦', 13), C('♦', 3), C('♦', 2), C('♣', 4), C('♣', 14)],
      legalCards: [C('♦', 13), C('♦', 3), C('♦', 2)],
      currentTrick: [{ seat: 'W', card: C('♦', 8) }],
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [C('♦', 14), C('♦', 12), C('♦', 11), C('♦', 10)],
      },
      handCounts: { S: 5, E: 5, N: 5, W: 4 },
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).not.toBe(C('♦', 13));
    expect([C('♦', 3), C('♦', 2)]).toContain(decision.card);
    expect(decision.reason).not.toContain('P-34 残局：优先脱手场最大非计分张');
  });
});

describe('V1.5 lit-transformer defense (P-61)', () => {
  it('keeps the lit transformer instead of donating it to a full-red opponent', () => {
    /*
     * Replays 1_3_3 trick 1: East lit ♣10, North lit ♥A and is collecting all
     * red. East is void in hearts and can dump ♣10 into North's ♥K trick.
     * North's pile is still negative today, so the raw ×4 looks good; it flips
     * to +400 once the thirteenth heart lands. The lit-transformer donor must
     * keep the card.
     */
    const decision = choosePlayV15(context({
      seat: 'E',
      hand: [
        TRANSFORMER, C('♠', 4), C('♠', 7), C('♠', 10), C('♠', 11),
        C('♦', 7), C('♣', 7), C('♣', 6), C('♣', 13), C('♦', 10),
        C('♦', 3), C('♦', 2), C('♣', 4),
      ],
      legalCards: [
        TRANSFORMER, C('♠', 4), C('♠', 7), C('♠', 10), C('♠', 11),
        C('♦', 7), C('♣', 7), C('♣', 6), C('♣', 13), C('♦', 10),
        C('♦', 3), C('♦', 2), C('♣', 4),
      ],
      currentTrick: [
        { seat: 'N', card: C('♥', 13) },
        { seat: 'W', card: C('♥', 11) },
        { seat: 'S', card: C('♥', 9) },
      ],
      litCards: [TRANSFORMER, HEART_A],
      revealedLights: [
        { card: TRANSFORMER, seat: 'E', isAuto: false },
        { card: HEART_A, seat: 'N', isAuto: false },
      ],
      redDoubled: true,
      trickNumber: 1,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).not.toBe(TRANSFORMER);
  });

  it('does not feed pig or hearts into a partner who is taking the lit transformer', () => {
    /*
     * North lit the pig and still holds it. South already took the lit
     * transformer and the sheep, so South's pile is a positive ×4 pile. North
     * is void in clubs; the pig/heart "sell" tasks must not override the fact
     * that dumping either card there multiplies the team's own negatives.
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [PIG, C('♥', 13), C('♦', 2)],
      legalCards: [PIG, C('♥', 13), C('♦', 2)],
      currentTrick: [
        { seat: 'S', card: C('♣', 14) },
        { seat: 'E', card: C('♣', 5) },
      ],
      capturedCards: {
        S: [TRANSFORMER, SHEEP],
        E: [],
        N: [],
        W: [],
      },
      litCards: [TRANSFORMER, PIG],
      revealedLights: [
        { card: TRANSFORMER, seat: 'S', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      handCounts: { S: 3, E: 4, N: 3, W: 4 },
      trickNumber: 8,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♦', 2));
  });
});
