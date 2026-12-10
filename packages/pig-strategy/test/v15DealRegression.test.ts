import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  knownPlayedSet,
  projectTrickWinner,
} from '../src/v15/evaluate';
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

function plays(entries: readonly (readonly [Seat, CardCode])[]): TrickPlay[] {
  return entries.map(([seat, card]) => ({ seat, card }));
}

describe('reviewed deal regressions', () => {
  it('sheds ♣Q on the first club lead when an opponent lit the transformer (deal 1_2_2)', () => {
    /*
     * East lit ♣10 and still holds it. North cannot collect all red and is not
     * chasing a slam, but holds ♣Q/A plus small clubs. Recorded play led ♣6,
     * kept ♣Q/A, and later had to capture the lit transformer with ♣A. The
     * classic line starts the cap-shedding route with ♣Q now, then discards
     * ♣A on an off-suit trick so the second club round can be ducked low.
     */
    const playedCards = plays([
      ['W', 12], ['S', 9], ['E', 1], ['N', 0],
      ['W', 8], ['S', 5], ['E', 29], ['N', 7],
      ['W', 6], ['S', 4], ['E', 32], ['N', 25],
      ['W', 21], ['S', 17], ['E', 19], ['N', 15],
      ['W', 24], ['S', 23], ['E', 18], ['N', 27],
      ['W', 36], ['S', 31], ['E', 33], ['N', 38],
    ]);
    const hand = [
      C('♣', 6), C('♦', 11), C('♣', 11), C('♣', 5),
      C('♦', 6), C('♣', 12), C('♣', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: {
        S: [],
        E: [],
        N: [C('♦', 12), C('♦', 7), C('♦', 9), C('♦', 14)],
        W: [
          C('♠', 14), C('♠', 11), C('♠', 3), C('♠', 2),
          C('♠', 10), C('♠', 7), C('♦', 5), C('♠', 9),
          C('♠', 8), C('♠', 6), C('♦', 8), C('♥', 14),
          C('♥', 10), C('♥', 6), C('♥', 8), C('♥', 4),
          C('♥', 13), C('♥', 12), C('♥', 7), C('♦', 3),
        ],
      },
      litCards: [PIG, TRANSFORMER],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: TRANSFORMER, seat: 'E', isAuto: false },
      ],
      teamScores: { A: 760, B: -290 },
      roundNumber: 2,
      dealNumber: 2,
      trickNumber: 7,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'NOT_LED' },
      playedCards,
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      leaderSeat: 'W',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 1 },
        { seat: 'E', submitted: true, count: 1 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    }));
    expect(decision.card).toBe(C('♣', 12));
    expect(decision.reason).toContain('先领♣Q脱手');
  });

  it('does not overtake partner South’s winning ♣K during partner all-red (deal 1_3_1)', () => {
    /*
     * South has captured eight hearts and is collecting all red. At trick 9
     * South leads ♣K (its last club); the rest of South's hand is spades.
     * East follows ♣3 and only West's ♣J is still unseen, so South's ♣K is
     * already safe. North's ♣A would win a clean trick but steal the lead and
     * strand the remaining hearts. Duck with ♣10.
     */
    const playedCards = plays([
      ['W', 44], ['S', 39], ['E', 49], ['N', 46],
      ['E', 42], ['N', 41], ['W', 43], ['S', 45],
      ['S', 4], ['E', 8], ['N', 3], ['W', 1],
      ['E', 32], ['N', 34], ['W', 37], ['S', 38],
      ['S', 5], ['E', 12], ['N', 0], ['W', 11],
      ['E', 36], ['N', 33], ['W', 35], ['S', 10],
      ['E', 18], ['N', 14], ['W', 16], ['S', 22],
      ['S', 24], ['E', 23], ['N', 17], ['W', 15],
    ]);
    const hand = [C('♣', 14), TRANSFORMER, C('♥', 9), C('♦', 3), HEART_A];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♣', 14), TRANSFORMER],
      currentTrick: [
        { seat: 'S', card: C('♣', 13) },
        { seat: 'E', card: C('♣', 3) },
      ],
      capturedCards: {
        S: [
          C('♣', 5), C('♣', 4), C('♣', 6), C('♣', 8),
          C('♦', 8), C('♦', 10), C('♦', 13), C('♦', 14),
          C('♥', 7), C('♥', 3), C('♥', 5), C('♥', 11),
          C('♥', 13), C('♥', 12), C('♥', 6), C('♥', 4),
        ],
        E: [
          C('♣', 7), C('♣', 2), C('♣', 12), C('♣', 9),
          C('♠', 6), C('♠', 10), C('♠', 5), C('♠', 3),
          C('♠', 7), C('♠', 14), C('♠', 2), C('♠', 13),
          C('♦', 12), C('♦', 9), C('♦', 11), C('♠', 12),
        ],
        N: [],
        W: [],
      },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'W', isAuto: false }],
      roundNumber: 3,
      dealNumber: 1,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards,
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      leaderSeat: 'W',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 0 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 1 },
      ],
    }));
    expect(decision.card).toBe(TRANSFORMER);
    expect(decision.reason).toContain('配合同伴S收全红');
  });

  it('does not give a pending partner a phantom chance to rescue an opponent’s pig', () => {
    /*
     * Mirror of the forced-pig projection: East is winning the trick with the
     * pig, North ducks, and South is still pending. South would never choose
     * to overtake its own partner's winning card just to take the pig, so the
     * projection must keep the pig with East unless South is forced to follow
     * with a higher spade. The old one-sided rule only modelled opponents
     * ducking when our side was winning and gave South a phantom ~31% rescue
     * chance, which inflated the cost of ducking for North.
     */
    const ctx = context({
      seat: 'N',
      hand: [C('♠', 13), C('♥', 5), C('♦', 4), C('♣', 3)],
      legalCards: [C('♠', 13), C('♥', 5), C('♦', 4), C('♣', 3)],
      currentTrick: [{ seat: 'E', card: PIG }],
      handCounts: { S: 4, E: 3, N: 4, W: 4 },
      leaderSeat: 'E',
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const projection = projectTrickWinner(
      ctx,
      [...ctx.currentTrick, { seat: 'N', card: C('♥', 5) }],
      knownPlayedSet(ctx.playedCards ?? [], ctx.capturedCards),
    );
    expect(projection.probabilities.S).toBe(0);
    expect(projection.winner).toBe('E');
  });

  it('does not donate the lit transformer to South’s forced pig (deal 1_3_1-2)', () => {
    /*
     * East leads ♠J. South lit the pig and public counting leaves ♠Q as the
     * only unseen spade, so South must win this trick with the pig. North lit
     * ♣10; discarding it here would put the ×4 multiplier on South's −200
     * pig pile. The projection must treat the forced pig as South's winner,
     * and North must discard a heart instead.
     */
    const playedCards = plays([
      ['S', 18], ['E', 16], ['N', 23], ['W', 17],
      ['N', 28], ['W', 33], ['S', 32], ['E', 31],
      ['W', 6], ['S', 4], ['E', 0], ['N', 11],
      ['N', 38], ['W', 36], ['S', 35], ['E', 30],
      ['N', 5], ['W', 2], ['S', 7], ['E', 12],
      ['E', 8], ['N', 19], ['W', 3], ['S', 1],
    ]);
    const hand = [
      TRANSFORMER, C('♥', 10), C('♣', 5), C('♣', 6),
      C('♥', 4), C('♣', 12), C('♣', 2),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [{ seat: 'E', card: C('♠', 11) }],
      capturedCards: {
        S: [],
        E: [
          C('♠', 7), C('♠', 4), C('♠', 9), C('♠', 14),
          C('♠', 10), C('♥', 8), C('♠', 5), C('♠', 3),
        ],
        N: [
          C('♥', 7), C('♥', 5), C('♥', 12), C('♥', 6),
          C('♠', 8), C('♠', 6), C('♠', 2), C('♠', 13),
          C('♦', 14), C('♦', 12), C('♦', 11), C('♦', 6),
        ],
        W: [C('♦', 4), C('♦', 9), C('♦', 8), C('♦', 7)],
      },
      litCards: [SHEEP, PIG, HEART_A, TRANSFORMER],
      revealedLights: [
        { card: SHEEP, seat: 'S', isAuto: false },
        { card: PIG, seat: 'S', isAuto: false },
        { card: HEART_A, seat: 'W', isAuto: false },
        { card: TRANSFORMER, seat: 'N', isAuto: true },
      ],
      redDoubled: true,
      roundNumber: 3,
      dealNumber: 1,
      trickNumber: 7,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'NOT_LED' },
      playedCards,
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      leaderSeat: 'S',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 2 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 1 },
        { seat: 'W', submitted: true, count: 1 },
      ],
    });

    const projection = projectTrickWinner(
      ctx,
      [...ctx.currentTrick, { seat: 'N', card: C('♥', 4) }],
      knownPlayedSet(ctx.playedCards ?? [], ctx.capturedCards),
    );
    expect(projection.winner).toBe('S');

    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(TRANSFORMER);
    expect(decision.reason).not.toContain('让负分敌方收下变压器被放大');
  });
});
