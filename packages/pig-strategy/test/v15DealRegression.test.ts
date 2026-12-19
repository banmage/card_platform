import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  encodeCard,
  resolveTrickWinner,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  knownPlayedSet,
  projectTrickWinner,
} from '../src/v15/evaluate';
import { evaluateCardWithTaskPlan } from '../src/v15/planner';
import { choosePlayV15 } from '../src/v15/play';
import { buildTaskPlan } from '../src/v15/tasks';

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
  it('wins partner’s opening heart with the full-red probe instead of ducking (deal 1_2_1)', () => {
    /*
     * 复盘 1_2_1 第1墩：南家♥8 领、东家♥5 跟，北家亮♥A 且持♥A/K/Q/9/7。
     * 这是绝对收全红的牌：北家只要用♥Q（外面只剩♥J/10/6/4/3/2，压不过Q）
     * 赢下本墩，再连拔♥A/♥K，13张红桃就能全部收进北家。
     *
     * 旧逻辑却跟了♥7，把首墩让给南家的♥8，全红当场断掉。根因是两条普通防守
     * 规则盖过了OWN_FULL_RED：
     *   1. P-20“同伴当前赢墩，让墩”把反超同伴的♥Q/♥K 重罚；
     *   2. 北家手里有♣10变压器，红桃负分被当作“自己持变不收负分墩”。
     * 全红后红桃会翻正，变压器只会放大正分；这两条都不应压过全红主线。
     */
    const hand = [
      C('♥', 7), C('♣', 8), C('♣', 10), C('♠', 7), C('♦', 13),
      C('♥', 14), C('♠', 4), C('♣', 12), C('♠', 11), C('♥', 9),
      C('♥', 12), C('♣', 13), C('♥', 13),
    ];
    const currentTrick = plays([
      ['S', C('♥', 8)],
      ['E', C('♥', 5)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♥', 7), C('♥', 9), C('♥', 12), C('♥', 13), C('♥', 14)],
      currentTrick,
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'N', isAuto: false }],
      redDoubled: true,
      playedCards: currentTrick,
      trickNumber: 1,
      handCounts: { S: 12, E: 12, N: 13, W: 13 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 12));
    expect(decision.reason).toContain('探路');
    expect(decision.reason).not.toContain('自己持变时不收负分墩');
    expect(decision.reason).not.toContain('P-20');
  });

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

  it('sheds the last ♥Q while holding the transformer and void in the led suit (deal 1_2_2 trick 9)', () => {
    /*
     * North has already captured the unlit transformer, together with the lit
     * sheep and ♥K, so every further heart in North’s pile is doubled. At trick
     * 9 East leads ♦7, North is void, and North’s hand is ♣3/♥Q/♠5/♠K/♣A.
     * Keeping ♥Q only defers it: East next leads a heart, North must follow
     * with ♥Q, and South has to overtake with ♥A to protect North. Shedding ♥Q
     * on the diamond trick gives the heart to the trick winner at face value
     * and keeps South’s ♥A. The old projection treated “partner is currently
     * projected to win” as “North wins the trick” and penalised ♥Q for
     * overtaking a negative trick, so North discarded ♣3 instead.
     */
    const playedCards = plays([
      ['W', 45], ['S', 46], ['E', 41], ['N', 47],
      ['N', 44], ['W', 49], ['S', 10], ['E', 39],
      ['W', 8], ['S', 5], ['E', 7], ['N', 6],
      ['W', 33], ['S', 38], ['E', 34], ['N', 28],
      ['S', 2], ['E', 0], ['N', 4], ['W', 1],
      ['N', 12], ['W', 27], ['S', 35], ['E', 9],
      ['N', 48], ['W', 43], ['S', 37], ['E', 24],
      ['N', 15], ['W', 16], ['S', 20], ['E', 21],
      ['E', 31],
    ]);
    const hand = [
      C('♣', 3), C('♥', 12), C('♠', 5), C('♠', 13), C('♣', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [{ seat: 'E', card: C('♦', 7) }],
      capturedCards: {
        S: [C('♦', 9), C('♦', 14), C('♦', 10), C('♦', 4)],
        E: [C('♥', 4), C('♥', 5), C('♥', 9), C('♥', 10)],
        N: [
          C('♣', 8), C('♣', 9), C('♣', 4), C('♣', 10),
          C('♠', 4), C('♠', 2), C('♠', 6), C('♠', 3),
          C('♠', 14), C('♦', 3), C('♦', 11), C('♠', 11),
          C('♣', 11), C('♣', 6), C('♦', 13), C('♥', 13),
        ],
        W: [
          C('♣', 7), C('♣', 12), C('♠', 12), C('♣', 2),
          C('♠', 10), C('♠', 7), C('♠', 9), C('♠', 8),
        ],
      },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      teamScores: { A: -280, B: -420 },
      roundNumber: 2,
      dealNumber: 2,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards,
      handCounts: { S: 5, E: 4, N: 5, W: 5 },
      leaderSeat: 'E',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 1 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    }));
    expect(decision.card).toBe(C('♥', 12));
    expect(decision.reason).toContain('己方已收变压器');
  });

  it('cashes ♣A early when it cannot collect all red and West lit the transformer (deal 1_4_2 T1)', () => {
    /*
     * North cannot collect all red (East lit ♥A and has the heart length), so
     * ♣A is not a control worth keeping. West, the next player, lit ♣10; if
     * North keeps ♣A, the later club round forces it to overtake ♣10 and carry
     * the ×4 into North’s pile together with the pig/hearts. North’s captured
     * pile is still clean, so cashing ♣A now is safe and starts the shed
     * route: South can follow ♣K, then win the next club with ♣Q.
     */
    const hand = [
      C('♠', 13), C('♠', 14), C('♥', 2), C('♥', 3), C('♥', 10),
      C('♥', 13), C('♦', 2), C('♦', 10), C('♦', 14), C('♣', 2),
      C('♣', 4), C('♣', 6), C('♣', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [PIG, SHEEP, TRANSFORMER, HEART_A],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'E', isAuto: false },
        { card: TRANSFORMER, seat: 'W', isAuto: false },
        { card: HEART_A, seat: 'E', isAuto: true },
      ],
      redDoubled: true,
      teamScores: { A: 470, B: -90 },
      roundNumber: 4,
      dealNumber: 2,
      trickNumber: 1,
      playedCards: [],
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      leaderSeat: 'N',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 1 },
        { seat: 'E', submitted: true, count: 2 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 1 },
      ],
    }));
    expect(decision.card).toBe(C('♣', 14));
    expect(decision.reason).toContain('先领♣A脱手');
  });

  it('dumps ♣K under partner’s ♣A to shed the last high club cap (deal 1_4_2 T1)', () => {
    /*
     * After North cashes ♣A, South still holds ♣K/Q/5. West’s lit ♣10 is
     * loose, so keeping both caps sets up a later forced overtake of the
     * transformer. ♣A is already publicly boss and winning; dumping ♣K under
     * it does not change the trick, and leaves only ♣Q for the next club round.
     */
    const hand = [
      C('♠', 2), C('♠', 6), C('♠', 7), C('♠', 9), C('♠', 12),
      C('♥', 4), C('♥', 5), C('♥', 6), C('♥', 8), C('♦', 5),
      C('♣', 5), C('♣', 12), C('♣', 13),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♣', 5), C('♣', 12), C('♣', 13)],
      currentTrick: [{ seat: 'N', card: C('♣', 14) }],
      litCards: [PIG, SHEEP, TRANSFORMER, HEART_A],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'E', isAuto: false },
        { card: TRANSFORMER, seat: 'W', isAuto: false },
        { card: HEART_A, seat: 'E', isAuto: true },
      ],
      redDoubled: true,
      teamScores: { A: 470, B: -90 },
      roundNumber: 4,
      dealNumber: 2,
      trickNumber: 1,
      playedCards: [{ seat: 'N', card: C('♣', 14) }],
      handCounts: { S: 13, E: 13, N: 12, W: 13 },
      leaderSeat: 'N',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 1 },
        { seat: 'E', submitted: true, count: 2 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 1 },
      ],
    }));
    expect(decision.card).toBe(C('♣', 13));
    expect(decision.reason).toContain('先卸♣K');
  });

  it('keeps the guaranteed ♥K stopper and dumps ♥10 instead of overtaking East’s ♥J (deal 1_4_2 T4)', () => {
    /*
     * South leads ♥6, East follows ♥J, and North holds ♥K/10/3/2. Two
     * hearts higher than ♥10 remain unaccounted for (East's lit ♥A and the
     * unseen ♥Q), and North has three other hearts to absorb them, so East's full
     * red is mathematically impossible even after ♥10 leaves: ♥K remains a
     * guaranteed stopper. Do not spend ♥K to overtake East's probe and drag
     * four negative hearts into our own pile; dump ♥10 to East and keep the
     * bigger control.
     */
    const hand = [
      C('♥', 13), C('♣', 2), C('♣', 14), C('♥', 3), C('♠', 13),
      C('♠', 14), C('♦', 14), C('♥', 2), C('♥', 10), C('♦', 2),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♥', 13), C('♥', 3), C('♥', 2), C('♥', 10)],
      currentTrick: plays([
        ['S', C('♥', 6)],
        ['E', C('♥', 11)],
      ]),
      capturedCards: {
        S: [
          C('♣', 6), C('♣', 9), C('♣', 13), C('♣', 3),
          C('♣', 8), C('♣', 4), C('♣', 7), C('♣', 12),
        ],
        E: [C('♦', 5), C('♦', 12), C('♦', 10), C('♦', 8)],
        N: [],
        W: [],
      },
      litCards: [PIG, SHEEP, TRANSFORMER, HEART_A],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'E', isAuto: false },
        { card: TRANSFORMER, seat: 'W', isAuto: false },
        { card: HEART_A, seat: 'E', isAuto: true },
      ],
      redDoubled: true,
      teamScores: { A: 470, B: -90 },
      roundNumber: 4,
      dealNumber: 2,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      playedCards: plays([
        ['N', C('♣', 6)], ['W', C('♣', 9)], ['S', C('♣', 13)], ['E', C('♣', 3)],
        ['S', C('♦', 5)], ['E', C('♦', 12)], ['N', C('♦', 10)], ['W', C('♦', 8)],
        ['E', C('♣', 8)], ['N', C('♣', 4)], ['W', C('♣', 7)], ['S', C('♣', 12)],
      ]),
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'S',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 1 },
        { seat: 'E', submitted: true, count: 2 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 1 },
      ],
    }));
    expect(decision.card).toBe(C('♥', 10));
    expect(decision.reason).toContain('避免收红心负分');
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

  it('sheds a dead ♠K once partner has captured hearts (deal 1_1_2)', () => {
    /*
     * South captured a heart trick at trick 2, so no opponent can still score
     * an all-red. North's ♠K is the publicly highest remaining spade but has
     * no full-red control value left; keeping it only forces North to win the
     * next spade trick, where West dumps ♥A. At trick 3 East's ♠A already wins
     * the trick and at trick 4 North is void in hearts, so both are safe
     * moments to shed the dead boss instead of keeping ♠2.
     */
    const heartsWonBySouth = [C('♥', 6), C('♥', 8), C('♥', 5), C('♥', 12)];
    const eastWonTrickOne = [C('♠', 8), C('♠', 6), C('♠', 10), C('♠', 11)];
    const trick1And2 = plays([
      ['N', C('♠', 8)], ['W', C('♠', 6)], ['S', C('♠', 10)], ['E', C('♠', 11)],
      ['E', C('♥', 6)], ['N', C('♥', 8)], ['W', C('♥', 5)], ['S', C('♥', 12)],
    ]);

    const trick3 = context({
      seat: 'N',
      hand: [
        C('♠', 4), C('♠', 2), C('♠', 13), C('♣', 9), C('♦', 4),
        C('♦', 5), C('♣', 5), C('♦', 6), C('♣', 7), C('♣', 11), C('♦', 11),
      ],
      legalCards: [C('♠', 4), C('♠', 2), C('♠', 13)],
      currentTrick: [
        { seat: 'S', card: C('♠', 9) },
        { seat: 'E', card: C('♠', 14) },
      ],
      capturedCards: {
        S: heartsWonBySouth,
        E: eastWonTrickOne,
        N: [],
        W: [],
      },
      teamScores: { A: 0, B: -390 },
      roundNumber: 1,
      dealNumber: 2,
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [
        ...trick1And2,
        { seat: 'S', card: C('♠', 9) },
        { seat: 'E', card: C('♠', 14) },
      ],
      handCounts: { S: 10, E: 10, N: 11, W: 11 },
      leaderSeat: 'S',
    });
    const shedAtTrick3 = choosePlayV15(trick3);
    expect(shedAtTrick3.card).toBe(C('♠', 13));
    expect(shedAtTrick3.reason).toContain('P-69');

    const trick4 = context({
      seat: 'N',
      hand: [
        C('♠', 2), C('♠', 13), C('♣', 9), C('♦', 4), C('♦', 5),
        C('♣', 5), C('♦', 6), C('♣', 7), C('♣', 11), C('♦', 11),
      ],
      legalCards: [
        C('♠', 2), C('♠', 13), C('♣', 9), C('♦', 4), C('♦', 5),
        C('♣', 5), C('♦', 6), C('♣', 7), C('♣', 11), C('♦', 11),
      ],
      currentTrick: [{ seat: 'E', card: C('♥', 7) }],
      capturedCards: {
        S: heartsWonBySouth,
        E: [
          ...eastWonTrickOne,
          C('♠', 9), C('♠', 14), C('♠', 4), C('♥', 4),
        ],
        N: [],
        W: [],
      },
      teamScores: { A: 0, B: -390 },
      roundNumber: 1,
      dealNumber: 2,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [
        ...trick1And2,
        { seat: 'S', card: C('♠', 9) },
        { seat: 'E', card: C('♠', 14) },
        { seat: 'N', card: C('♠', 4) },
        { seat: 'W', card: C('♥', 4) },
        { seat: 'E', card: C('♥', 7) },
      ],
      handCounts: { S: 10, E: 9, N: 10, W: 10 },
      leaderSeat: 'E',
    });
    const shedAtTrick4 = choosePlayV15(trick4);
    expect(shedAtTrick4.card).toBe(C('♠', 13));
    expect(shedAtTrick4.reason).toContain('P-69');

    /*
     * Guard the gate: with no captured heart the opponents may still be on an
     * all-red, so P-69 must not be the reason to throw the boss away.
     */
    const noHeartCaptured = choosePlayV15({
      ...trick4,
      capturedCards: {
        S: [],
        E: [
          ...eastWonTrickOne,
          C('♠', 9), C('♠', 14), C('♠', 4), C('♥', 4),
        ],
        N: [],
        W: [],
      },
    });
    expect(noHeartCaptured.reason).not.toContain('P-69');
  });

  it('sheds the ♠K pig pen under an opponent ♠A (deal 1_1_2 export 1)', () => {
    /*
     * The second export of 1_1_2 is a different shuffle. South lit ♠Q and
     * led into West's ♠8; South's own ♠A already wins the trick, so East's
     * ♠K cannot change it. East kept ♠K (played ♠7) and later used it to
     * take South's lit pig (−200 for East) even though letting ♠Q become the
     * boss would force South to self-capture it (窝猪 −400, and South's pile
     * already has the lit transformer). Once the trick is won by a card above
     * our pen, the pen should be shed here, not hoarded.
     */
    const decision = choosePlayV15(context({
      seat: 'E',
      hand: [
        C('♠', 7), C('♥', 14), C('♥', 12), C('♣', 9), C('♣', 8), C('♣', 6),
        C('♠', 13), C('♠', 6), C('♥', 10), C('♣', 12), C('♣', 11), C('♣', 4),
        C('♣', 5),
      ],
      legalCards: [C('♠', 7), C('♠', 13), C('♠', 6)],
      currentTrick: [
        { seat: 'W', card: C('♠', 8) },
        { seat: 'S', card: C('♠', 14) },
      ],
      litCards: [PIG, TRANSFORMER, SHEEP, HEART_A],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: TRANSFORMER, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'N', isAuto: false },
        { card: HEART_A, seat: 'E', isAuto: true },
      ],
      teamScores: { A: -60, B: -860 },
      roundNumber: 1,
      dealNumber: 2,
      trickNumber: 1,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [
        { seat: 'W', card: C('♠', 8) },
        { seat: 'S', card: C('♠', 14) },
      ],
      handCounts: { S: 12, E: 13, N: 13, W: 12 },
      leaderSeat: 'W',
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('卸♠K猪圈');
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

  it('keeps ♥A instead of dumping it into partner’s transformer pile (deal 1_1_4 T12)', () => {
    /*
     * 1_1_4 第12墩：西家领♣A，南家跟♣4，东家缺门，手里只剩♥A/♦5。
     * 西家此前已收下♣10变压器（第5墩），当前捕获堆里还有♥J/K/8/2 等负分。
     * 旧 P-60“短红弃大”只看到“同伴领必得张邀垫”，给♥A +150，把♥A 垫进
     * 西家的×2 变压器堆。正确账是：♥A 留在东家，下一墩西家领♥Q 时由东家
     * 的♥A 接走红桃，把负分收进没有变压器的自家堆，同时保护西家的倍率堆。
     */
    const playedCards = plays([
      ['S', 9], ['E', 6], ['N', 7], ['W', 8],
      ['S', 50], ['E', 42], ['N', 44], ['W', 46],
      ['S', 49], ['E', 45], ['N', 43], ['W', 40],
      ['S', 18], ['E', 21], ['N', 14], ['W', 15],
      ['E', 22], ['N', 47], ['W', 24], ['S', 19],
      ['W', 30], ['S', 32], ['E', 33], ['N', 35],
      ['N', 5], ['W', 3], ['S', 37], ['E', 12],
      ['E', 31], ['N', 28], ['W', 1], ['S', 36],
      ['S', 17], ['E', 20], ['N', 34], ['W', 16],
      ['E', 27], ['N', 38], ['W', 10], ['S', 26],
      ['N', 4], ['W', 11], ['S', 13], ['E', 2],
      ['W', 51], ['S', 41],
    ]);
    const decision = choosePlayV15(context({
      seat: 'E',
      hand: [C('♥', 14), C('♦', 5)],
      legalCards: [C('♥', 14), C('♦', 5)],
      currentTrick: [{ seat: 'W', card: C('♣', 14) }, { seat: 'S', card: C('♣', 4) }],
      capturedCards: {
        S: [
          C('♠', 11), C('♠', 8), C('♠', 9), C('♠', 10), C('♣', 13),
          C('♣', 5), C('♣', 7), C('♣', 9), C('♣', 12), C('♣', 8),
          C('♣', 6), C('♣', 3), C('♦', 7), C('♦', 4), C('♠', 3),
          C('♦', 12),
        ],
        E: [
          C('♥', 7), C('♥', 10), C('♥', 3), C('♥', 4), C('♠', 7),
          C('♠', 5), C('♦', 13), C('♠', 14), C('♥', 6), C('♥', 9),
          C('♦', 10), C('♥', 5),
        ],
        N: [
          C('♦', 6), C('♦', 8), C('♦', 9), C('♦', 11), C('♦', 3),
          C('♦', 14), C('♠', 12), C('♦', 2),
        ],
        W: [
          C('♥', 11), C('♣', 10), C('♥', 13), C('♥', 8), C('♠', 6),
          C('♠', 13), C('♥', 2), C('♠', 4),
        ],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'W', isAuto: false }],
      teamScores: { A: -580, B: -520 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 12,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards,
      handCounts: { S: 1, E: 2, N: 2, W: 1 },
      leaderSeat: 'W',
      lightingStatus: [],
    }));
    expect(decision.card).toBe(C('♦', 5));
    expect(decision.reason).not.toContain('P-60');
    expect(decision.reason).not.toContain('短红弃大');
  });

  it('keeps ♣10 while the current winner is still collecting all red (deal 1_1_4 export 1 T5)', () => {
    /*
     * 1_1_4 导出1 第5墩：东家领♥J，已经收下♥7/♥10/♥3/♥4 四张红桃，其他三家
     * 一张红桃都没有，全红仍然活着。北家缺门，手里有♣10变压器。
     *
     * 公开投影把南家/西家判成更可能的赢家（各约46%），东家只有约7%，旧逻辑
     * 因此按“最终赢家是负分方/队友”给♣10定价，完全没看“当前赢家仍是全红
     * 目标”这一事实。实际牌路西家♥K 赢下本墩，但北家出牌时无法确认红桃会
     * 被谁拿走；只要东家仍有赢墩机会，♣10 就可能落进会翻正的全红堆。
     *
     * 正确口径：在其他家已经拿到红桃、公开证明全红断掉之前，不把变压器垫进
     * 全红目标当前赢着的墩。现在北家改垫♠6，保留♣10。
     */
    const playedCards = plays([
      ['S', 9], ['E', 6], ['N', 7], ['W', 8],
      ['S', 50], ['E', 42], ['N', 44], ['W', 46],
      ['S', 49], ['E', 45], ['N', 43], ['W', 40],
      ['S', 18], ['E', 21], ['N', 14], ['W', 15],
      ['E', 22],
    ]);
    const hand = [
      C('♣', 10), C('♦', 11), C('♠', 7), C('♦', 4), C('♦', 10),
      C('♦', 14), C('♠', 6), C('♣', 11), C('♠', 2),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [{ seat: 'E', card: C('♥', 11) }],
      capturedCards: {
        S: [
          C('♠', 11), C('♠', 8), C('♠', 9), C('♠', 10), C('♣', 13),
          C('♣', 5), C('♣', 7), C('♣', 9), C('♣', 12), C('♣', 8),
          C('♣', 6), C('♣', 3),
        ],
        E: [C('♥', 7), C('♥', 10), C('♥', 3), C('♥', 4)],
        N: [],
        W: [],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'W', isAuto: false }],
      teamScores: { A: -580, B: -520 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards,
      handCounts: { S: 9, E: 8, N: 9, W: 9 },
      leaderSeat: 'E',
      lightingStatus: [],
    }));
    expect(decision.card).not.toBe(TRANSFORMER);
    expect(decision.card).not.toBe(SHEEP);
    expect(decision.reason).not.toContain('让负分敌方收下变压器被放大');
  });
});

describe('V1.5.2 convention and discipline regressions', () => {
  it('leads the lit sheep to partner after partner’s small-diamond ♦A signal', () => {
    const hand = [
      SHEEP, C('♠', 14), C('♠', 6), C('♥', 4), C('♣', 5), C('♣', 9), C('♥', 11),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      playedCards: plays([
        ['N', C('♦', 5)], ['E', C('♦', 6)],
        ['S', C('♦', 7)], ['W', C('♦', 8)],
      ]),
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      handCounts: { S: 7, E: 12, N: 12, W: 12 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(SHEEP);
    expect(decision.reason).toContain('呆傻牵羊');
    expect(decision.reason).not.toContain('推演');
  });

  it('follows partner’s first ♦A with ♦K when partner lit the sheep and we hold ♦KQx', () => {
    const hand = [
      C('♠', 2), C('♥', 3), C('♦', 13), C('♦', 12),
      C('♦', 5), C('♣', 2), C('♣', 3), C('♣', 4),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♦', 13), C('♦', 12), C('♦', 5)],
      currentTrick: [{ seat: 'N', card: C('♦', 14) }],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      handCounts: { S: 8, E: 8, N: 8, W: 8 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.card).not.toBe(C('♦', 12));
    expect(decision.reason).toContain('跟♦K否认♦A');
    expect(decision.reason).toContain('保留♦Q');
  });

  it('pads a small diamond and keeps ♦KQ control on our own positive route', () => {
    const hand = [
      C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♥', 10),
      C('♦', 13), C('♦', 12), C('♦', 5),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♦', 13), C('♦', 12), C('♦', 5)],
      currentTrick: [{ seat: 'N', card: C('♦', 14) }],
      capturedCards: { S: [C('♥', 8), C('♥', 9)], E: [], N: [], W: [] },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      handCounts: { S: 8, E: 8, N: 8, W: 8 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♦', 5));
    expect(decision.reason).toContain('保留♦KQ控盘');
  });

  it('opens the short diamond with a self-lit pig even after the sheep is lit', () => {
    const hand = [
      PIG, C('♦', 5), C('♣', 12), C('♥', 6), C('♣', 5), C('♥', 8),
      C('♠', 9), C('♠', 7), C('♠', 6), C('♥', 5), C('♥', 4), C('♠', 2),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [PIG, SHEEP],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'E', isAuto: false },
      ],
      handCounts: { S: 12, E: 12, N: 12, W: 12 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♦', 5));
    expect(decision.reason).toContain('方片短门');
    expect(decision.reason).not.toContain('推演');
  });

  it('keeps ♦A while an opponent’s lit sheep is unresolved', () => {
    const hand = [
      C('♦', 14), C('♦', 8), C('♣', 2), C('♥', 3),
      C('♠', 4), C('♣', 5), C('♥', 6),
    ];
    const decision = choosePlayV15(context({
      seat: 'E',
      hand,
      legalCards: [C('♦', 14), C('♦', 8)],
      currentTrick: [{ seat: 'S', card: C('♦', 4) }],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♦', 8));
    expect(decision.reason).toContain('保留♦A守羊');
  });

  it('sheds ♣A early while helping partner collect all red', () => {
    const hand = [
      C('♥', 2), C('♥', 3), C('♥', 4), C('♥', 5), C('♥', 6),
      C('♣', 14), C('♣', 4),
    ];
    const partnerHearts = [
      C('♥', 7), C('♥', 8), C('♥', 9), C('♥', 10),
      C('♥', 11), C('♥', 12), C('♥', 13), C('♥', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♣', 14), C('♣', 4)],
      currentTrick: [
        { seat: 'E', card: C('♣', 8) },
        { seat: 'N', card: C('♣', 7) },
        { seat: 'W', card: C('♣', 5) },
      ],
      capturedCards: { S: [], E: [], N: partnerHearts, W: [] },
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(C('♣', 14));
    expect(decision.reason).toContain('先卸♣A');
  });

  it('leads the largest heart to break an opponent’s full red', () => {
    const hand = [
      C('♥', 9), C('♥', 6), C('♥', 4), C('♣', 2), C('♠', 3),
    ];
    const played = plays([
      ['S', C('♣', 3)], ['E', C('♣', 7)],
      ['N', C('♣', 8)], ['W', C('♣', 9)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      playedCards: played,
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'E', isAuto: false }],
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 5, E: 4, N: 4, W: 4 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 9));
    expect(decision.reason).toContain('领出最大红桃♥9');
  });

  it('discards the largest heart void to break an opponent’s full red without lookahead override', () => {
    const hand = [
      C('♥', 9), C('♥', 6), C('♠', 14), C('♣', 2),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'E', card: C('♦', 8) },
        { seat: 'N', card: C('♦', 11) },
        { seat: 'W', card: C('♦', 5) },
      ],
      trickNumber: 10,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      handCounts: { S: 4, E: 4, N: 4, W: 4 },
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(C('♥', 9));
    expect(decision.reason).toContain('缺门垫最大红桃♥9');
    expect(decision.reason).not.toContain('推演');
    expect(decision.reason).not.toContain('残局MCTS');
  });

  it('discards the largest heart as an early void while an opponent is still collecting all red', () => {
    const hand = [
      C('♥', 6), C('♦', 2), C('♥', 8), C('♣', 3), C('♦', 13),
      C('♣', 10), C('♣', 7), C('♣', 11), C('♦', 14), C('♣', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♠', 10) },
        { seat: 'E', card: C('♠', 14) },
      ],
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 8));
    expect(decision.reason).toContain('缺门垫最大红桃♥8');
  });

  it('follows under partner’s winning heart instead of covering it', () => {
    const hand = [
      C('♥', 12), C('♥', 8), C('♥', 6), C('♥', 5),
      C('♣', 2), C('♠', 3),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♥', 12), C('♥', 8), C('♥', 6), C('♥', 5)],
      currentTrick: [
        { seat: 'S', card: C('♥', 10) },
        { seat: 'E', card: C('♥', 3) },
      ],
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 8));
    expect(decision.reason).toContain('P-20');
    expect(decision.reason).toContain('不盖同伴');
  });

  it('dumps its lowest heart when the opponent’s all-red is already broken', () => {
    const hand = [
      C('♥', 12), C('♥', 8), C('♥', 5), C('♣', 2), C('♠', 3),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♥', 12), C('♥', 8), C('♥', 5)],
      currentTrick: [
        { seat: 'E', card: C('♥', 10) },
        { seat: 'N', card: C('♥', 3) },
        { seat: 'W', card: C('♥', 4) },
      ],
      capturedCards: { S: [C('♥', 2)], E: [], N: [], W: [] },
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(C('♥', 5));
    expect(decision.reason).not.toContain('不盖对手');
    expect(decision.reason).toContain('避免收红心负分');
  });

  it('preserves ♥K as the last full-red stopper on 1_1_1 trick 4', () => {
    /*
     * 1_1_1 T4: South lit ♥A, covered North’s ♥J with ♥Q on T3 (capturing
     * four hearts), and now cashes ♥A. West holds ♥K/♥4/♥3. Giving ♥K to
     * ♥A removes the only guaranteed stopper and hands South the all-red;
     * West must keep ♥K and follow low with ♥3 instead.
     */
    const currentTrick = plays([
      ['S', C('♥', 14)],
      ['E', C('♠', 5)],
      ['N', C('♥', 10)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [
        C('♥', 13), C('♥', 4), C('♥', 3), C('♠', 10), C('♣', 14),
        C('♠', 8), C('♣', 4), C('♦', 11), C('♦', 6), C('♦', 14),
      ],
      legalCards: [C('♥', 13), C('♥', 4), C('♥', 3)],
      currentTrick,
      capturedCards: {
        S: [C('♥', 8), C('♥', 11), C('♥', 6), C('♥', 12)],
        E: [C('♠', 13), C('♠', 12), C('♦', 11)],
        N: [],
        W: [],
      },
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      redDoubled: true,
      teamScores: { A: 0, B: 0 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: currentTrick,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 3));
    expect(decision.reason).toContain('P-73');
    expect(decision.reason).toContain('保留最后保证阻挡张♥K');
    expect(decision.reason).toContain('♥3');
  });

  it('allows cashing ♥K when another guaranteed heart stopper (♥10) remains', () => {
    const currentTrick = plays([
      ['S', C('♥', 14)],
      ['E', C('♠', 5)],
      ['N', C('♥', 9)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [
        C('♥', 13), C('♥', 10), C('♥', 3), C('♠', 10), C('♣', 14),
        C('♠', 8), C('♣', 4), C('♦', 11), C('♦', 6), C('♦', 14),
      ],
      legalCards: [C('♥', 13), C('♥', 10), C('♥', 3)],
      currentTrick,
      capturedCards: {
        S: [C('♥', 8), C('♥', 11), C('♥', 6), C('♥', 12)],
        E: [C('♠', 13), C('♠', 12), C('♦', 11)],
        N: [],
        W: [],
      },
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      redDoubled: true,
      teamScores: { A: 0, B: 0 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: currentTrick,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 13));
    expect(decision.reason).not.toContain('P-73');
  });

  it('allows spending the stopper when keeping it risks the transformer at danger or bankruptcy', () => {
    const currentTrick = plays([
      ['S', C('♥', 14)],
      ['E', C('♠', 5)],
      ['N', C('♥', 10)],
    ]);
    const t4 = (teamScores: { A: number; B: number }) => choosePlayV15(context({
      seat: 'W',
      hand: [
        C('♥', 13), C('♥', 4), C('♥', 3), C('♠', 10), C('♣', 14),
        C('♠', 8), C('♣', 4), C('♦', 11), C('♦', 6), C('♦', 14),
      ],
      legalCards: [C('♥', 13), C('♥', 4), C('♥', 3)],
      currentTrick,
      capturedCards: {
        S: [C('♥', 8), C('♥', 11), C('♥', 6), C('♥', 12)],
        E: [C('♠', 13), C('♠', 12), C('♦', 11)],
        N: [],
        W: [],
      },
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      redDoubled: true,
      teamScores,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: currentTrick,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'S',
    }));
    const safe = t4({ A: 0, B: -620 });
    expect(safe.card).toBe(C('♥', 3));
    expect(safe.reason).toContain('P-73');
    for (const teamScores of [{ A: 0, B: -650 }, { A: 0, B: -1050 }]) {
      const risky = t4(teamScores);
      expect(risky.card).toBe(C('♥', 13));
      expect(risky.reason).not.toContain('P-73');
    }
  });

  it('discards ♥A instead of keeping hearts for an unsupported own full-red (deal 1_1_1 T5)', () => {
    /*
     * 1_1_1 第5墩：南家已收羊♦J 与变压器♣10、0张红桃；北家第三家缺♦，
     * 手牌 ♠8/♣Q/♥7/♣J/♠5/♥5/♣4/♥K/♥A，自己捕获堆为空，13张红桃全未出。
     * 旧逻辑把 ♥A/K/7/5 当成自收全红主线，重罚把红桃垫给敌方，于是北家
     * 垫♠8 保留红桃。公开信息下这手牌没有已收进展、未亮♥A 且第三大仅♥7，
     * 不构成可信全红；垫出♥A 后仍留♥K 作保证阻挡张，敌方全红仍不可能。
     * 应把 ♥A 负分垫给敌方赢墩。
     */
    const playedBefore = plays([
      ['W', C('♠', 10)], ['S', C('♠', 7)], ['E', C('♠', 2)], ['N', C('♠', 9)],
      ['W', C('♦', 9)], ['S', C('♦', 13)], ['E', C('♦', 10)], ['N', C('♦', 2)],
      ['S', C('♠', 6)], ['E', C('♠', 14)], ['N', C('♠', 12)], ['W', C('♠', 11)],
      ['E', C('♦', 7)], ['N', TRANSFORMER], ['W', C('♦', 8)], ['S', SHEEP],
    ]);
    const currentTrick = plays([
      ['S', C('♦', 6)], ['E', C('♦', 12)],
    ]);
    const hand = [
      C('♠', 8), C('♣', 12), C('♥', 7), C('♣', 11), C('♠', 5),
      C('♥', 5), C('♣', 4), C('♥', 13), HEART_A,
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick,
      capturedCards: {
        S: [
          C('♦', 9), C('♦', 13), C('♦', 10), C('♦', 2),
          C('♦', 7), TRANSFORMER, C('♦', 8), SHEEP,
        ],
        E: [C('♠', 6), C('♠', 14), PIG, C('♠', 11)],
        N: [],
        W: [C('♠', 10), C('♠', 7), C('♠', 2), C('♠', 9)],
      },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [...playedBefore, ...currentTrick],
      handCounts: { S: 8, E: 8, N: 9, W: 9 },
      leaderSeat: 'S',
    });
    const plan = buildTaskPlan(ctx);
    expect(plan.tasks.some((task) => task.kind === 'OWN_FULL_RED')).toBe(false);
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(HEART_A);
    expect(decision.reason).toContain('把红心负分送给敌方');
    expect(decision.reason).toContain('把♥A送给敌方');
    expect(decision.reason).not.toContain('P-55');
  });

  it('plays the relative middle spade to keep both ends', () => {
    const hand = [
      C('♠', 11), C('♦', 12), C('♠', 10), C('♠', 5), C('♠', 13),
      C('♠', 4), C('♦', 11), C('♦', 5), C('♥', 14), C('♦', 10),
      C('♦', 4), C('♦', 3),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♠', 11), C('♠', 10), C('♠', 5), C('♠', 13), C('♠', 4)],
      currentTrick: [{ seat: 'W', card: C('♠', 7) }],
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [C('♣', 8), C('♣', 6), C('♣', 9), C('♣', 13)],
      },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      teamScores: { A: -20, B: -210 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: plays([
        ['S', C('♣', 7)], ['E', C('♣', 5)],
        ['N', C('♣', 8)], ['W', C('♣', 12)],
        ['W', C('♠', 7)],
      ]),
      handCounts: { S: 12, E: 12, N: 12, W: 11 },
      leaderSeat: 'W',
    }));
    expect(decision.card).toBe(C('♠', 11));
    expect(decision.reason).toContain('中间张');
  });

  it('plays ♣J instead of ♣2 when the final-player trick value favors the higher club', () => {
    const hand = [
      C('♣', 11), C('♥', 5), C('♣', 2), C('♥', 14), C('♥', 2),
      C('♥', 12), C('♦', 6), C('♦', 4), C('♥', 8),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♣', 11), C('♣', 2)],
      currentTrick: [
        { seat: 'E', card: C('♣', 6) },
        { seat: 'N', card: C('♣', 4) },
        { seat: 'W', card: C('♣', 3) },
      ],
      capturedCards: {
        S: [C('♠', 9), C('♠', 10), C('♠', 7), C('♠', 8)],
        E: [C('♦', 3), C('♦', 10), C('♦', 14), C('♦', 8)],
        N: [],
        W: [C('♣', 9), C('♣', 8), C('♣', 7), C('♣', 13),
          C('♥', 10), C('♥', 9), C('♥', 3), C('♥', 6)],
      },
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      redDoubled: true,
      teamScores: { A: 100, B: 200 },
      roundNumber: 1,
      dealNumber: 2,
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      handCounts: { S: 9, E: 8, N: 8, W: 8 },
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(C('♣', 11));
    expect(decision.reason).not.toContain('缺门垫牌安全信号');
  });

  it('prefers the largest exit card in the second half when the hand is mostly negative', () => {
    const hand = [
      C('♣', 14), C('♣', 13), C('♥', 3),
      C('♥', 4), C('♥', 5), PIG,
    ];
    const played = plays([
      ['E', C('♠', 2)], ['N', C('♠', 3)],
      ['W', C('♠', 4)], ['S', C('♠', 5)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      playedCards: played,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♣', 14));
    expect(decision.reason).toContain('后半副余牌多为负分');
  });

  it('sheds a dead spade boss early when our side has no full-red or slam route', () => {
    /*
     * North has no active full-red/slam plan and holds ♠A plus ♠2. Partner
     * already wins the clean spade trick with a lower card; keeping ♠A would
     * leave it as North's only spade on the next spade round, forcing North to
     * overtake and swallow an opponent's heart dump meant for partner. Shed the
     * boss now while the trick carries no scoring card, even though it means
     * overtaking partner this trick.
     */
    const playedBeforeTrick = plays([
      ['W', C('♠', 9)], ['S', C('♠', 10)], ['E', C('♠', 3)], ['N', C('♠', 6)],
      ['S', C('♦', 3)], ['E', C('♦', 6)], ['N', C('♦', 8)], ['W', C('♦', 7)],
      ['N', C('♣', 9)], ['W', C('♣', 11)], ['S', C('♣', 10)], ['E', C('♣', 7)],
    ]);
    const currentTrick: TrickPlay[] = [
      { seat: 'W', card: C('♠', 5) },
      { seat: 'S', card: C('♠', 8) },
      { seat: 'E', card: C('♠', 7) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♠', 2), C('♠', 14), C('♣', 4), C('♥', 8), C('♥', 9),
        C('♦', 5), C('♥', 11), C('♦', 2), C('♦', 12), C('♦', 4),
      ],
      legalCards: [C('♠', 2), C('♠', 14)],
      currentTrick,
      capturedCards: {
        S: [C('♠', 9), C('♠', 10), C('♠', 3), C('♠', 6)],
        E: [],
        N: [C('♦', 3), C('♦', 6), C('♦', 8), C('♦', 7)],
        W: [C('♣', 9), C('♣', 11), C('♣', 10), C('♣', 7)],
      },
      litCards: [PIG, SHEEP],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'E', isAuto: false },
      ],
      teamScores: { A: 110, B: -330 },
      roundNumber: 2,
      dealNumber: 5,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [...playedBeforeTrick, ...currentTrick],
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'W',
    }));
    expect(decision.card).toBe(C('♠', 14));
    expect(decision.reason).toContain('顶张早卸');
    expect(decision.reason).not.toContain('2字约定战术例外');

    /*
     * After shedding ♠A, North keeps ♠2 as the only remaining small spade.
     * On the later spade trick partner's ♠K wins and collects the opponent's
     * dumped ♥Q; North cannot overtake and swallow it.
     */
    const laterHand = [
      C('♠', 2), C('♣', 4), C('♥', 11), C('♦', 5),
      C('♦', 2), C('♦', 12), C('♦', 4),
    ];
    const laterDecision = choosePlayV15(context({
      seat: 'N',
      hand: laterHand,
      legalCards: [C('♠', 2)],
      currentTrick: plays([
        ['S', C('♠', 13)],
        ['E', C('♥', 12)],
      ]),
      capturedCards: {
        S: [
          C('♠', 9), C('♠', 10), C('♠', 3), C('♠', 6),
          C('♥', 9), C('♥', 4), C('♥', 10), C('♥', 3),
        ],
        N: [
          C('♦', 3), C('♦', 6), C('♦', 8), C('♦', 7),
          C('♠', 5), C('♠', 8), C('♠', 7), C('♠', 14),
          C('♥', 8), C('♥', 6), C('♥', 7), C('♥', 5),
        ],
        E: [],
        W: [C('♣', 9), C('♣', 11), C('♣', 10), C('♣', 7)],
      },
      litCards: [PIG, SHEEP],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'E', isAuto: false },
      ],
      teamScores: { A: 110, B: -330 },
      roundNumber: 2,
      dealNumber: 5,
      trickNumber: 7,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [
        ...playedBeforeTrick, ...currentTrick,
        { seat: 'N', card: C('♠', 14) },
        { seat: 'N', card: C('♥', 8) }, { seat: 'W', card: C('♥', 6) },
        { seat: 'S', card: C('♥', 7) }, { seat: 'E', card: C('♥', 5) },
        { seat: 'N', card: C('♥', 9) }, { seat: 'W', card: C('♥', 4) },
        { seat: 'S', card: C('♥', 10) }, { seat: 'E', card: C('♥', 3) },
        { seat: 'S', card: C('♠', 13) }, { seat: 'E', card: C('♥', 12) },
      ],
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      leaderSeat: 'S',
    }));
    expect(laterDecision.card).toBe(C('♠', 2));
    expect(resolveTrickWinner([
      { seat: 'S', card: C('♠', 13) },
      { seat: 'E', card: C('♥', 12) },
      { seat: 'N', card: laterDecision.card },
      { seat: 'W', card: C('♠', 4) },
    ])).toBe('S');
  });

  it('opens with a spade instead of clubs for 1_1_7 North after lighting ♣10 and ♦J', () => {
    /*
     * Deal 1_1_7 North: ♠10543 ♥K ♦J63 ♣AQ1085, scores {A:-720,B:-720},
     * opening leader with no ♠Q and no ♠A/K pig pen. P-01 branch C used to
     * treat OWN_BUFFER as danger and suppress branch A, so North led ♣Q into
     * the long club suit. With own lights still in hand, branch A must still
     * fire: own lit cards are not "外部亮牌" and must not block the spade
     * opening declaration.
     */
    const hand = [
      C('♠', 10), C('♠', 5), C('♠', 4), C('♠', 3),
      C('♥', 13),
      C('♦', 11), C('♦', 6), C('♦', 3),
      C('♣', 14), C('♣', 12), C('♣', 10), C('♣', 8), C('♣', 5),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [SHEEP, TRANSFORMER],
      revealedLights: [
        { card: SHEEP, seat: 'N', isAuto: false },
        { card: TRANSFORMER, seat: 'N', isAuto: false },
      ],
      teamScores: { A: -720, B: -720 },
      roundNumber: 1,
      dealNumber: 7,
      trickNumber: 1,
      playedCards: [],
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      leaderSeat: 'N',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 0 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 2 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    }));
    expect(decision.card).toBe(C('♠', 10));
    expect(cardSuit(decision.card)).toBe('♠');
    expect(decision.card).not.toBe(TRANSFORMER);
    expect(decision.reason).toContain('P-01 分支A');
    expect(decision.reason).toContain('S-01');
  });

  it('does not drop the lit ♣10 on the 1_1_7 club continuation (T3/T4)', () => {
    /*
     * Follow the fixed 1_1_7 opening: T1 ♠10 wins, T2 ♣Q wins, T3 North
     * leads ♣8 instead of cashing/dropping the lit ♣10 so East’s ♣J takes the
     * trick. On T4 East leads ♣2 and North, holding ♣A/10/5, must play ♣5
     * under partner South’s ♣K instead of overtaking with ♣A or dumping the
     * lit ♣10, leaving West’s ♥A with South rather than swallowing it.
     */
    const lights = [SHEEP, TRANSFORMER];
    const revealedLights = [
      { card: SHEEP, seat: 'N' as const, isAuto: false },
      { card: TRANSFORMER, seat: 'N' as const, isAuto: false },
    ];
    const opens = plays([
      ['N', C('♠', 10)], ['W', C('♠', 8)],
      ['S', C('♠', 9)], ['E', C('♠', 7)],
      ['N', C('♣', 12)], ['W', C('♣', 9)],
      ['S', C('♣', 4)], ['E', C('♣', 6)],
    ]);
    const t3Hand = [
      C('♣', 14), C('♣', 10), C('♠', 4), C('♥', 13), C('♠', 3), C('♦', 3),
      C('♠', 5), C('♣', 5), C('♦', 6), C('♦', 11), C('♣', 8),
    ];
    const lightsStatus = [
      { seat: 'S' as const, submitted: true, count: 0 },
      { seat: 'E' as const, submitted: true, count: 0 },
      { seat: 'N' as const, submitted: true, count: 2 },
      { seat: 'W' as const, submitted: true, count: 0 },
    ];
    const t3 = choosePlayV15(context({
      seat: 'N',
      hand: t3Hand,
      legalCards: t3Hand,
      litCards: lights,
      revealedLights,
      teamScores: { A: -720, B: -720 },
      roundNumber: 1,
      dealNumber: 7,
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: opens,
      capturedCards: {
        S: [],
        E: [],
        N: [C('♠', 10), C('♠', 8), C('♠', 9), C('♠', 7), C('♣', 12), C('♣', 9), C('♣', 4), C('♣', 6)],
        W: [],
      },
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      leaderSeat: 'N',
      lightingStatus: lightsStatus,
    }));
    expect(t3.card).toBe(C('♣', 8));
    expect(t3.card).not.toBe(TRANSFORMER);

    const t3Trick = plays([
      ['N', C('♣', 8)], ['W', C('♣', 7)],
      ['S', C('♣', 3)], ['E', C('♣', 11)],
    ]);
    const t4Hand = [
      C('♣', 14), C('♣', 10), C('♠', 4), C('♥', 13), C('♠', 3), C('♦', 3),
      C('♠', 5), C('♣', 5), C('♦', 6), C('♦', 11),
    ];
    const t4TrickLead = plays([['E', C('♣', 2)]]);
    const t4 = choosePlayV15(context({
      seat: 'N',
      hand: t4Hand,
      legalCards: [C('♣', 14), C('♣', 10), C('♣', 5)],
      litCards: lights,
      revealedLights,
      teamScores: { A: -720, B: -720 },
      roundNumber: 1,
      dealNumber: 7,
      trickNumber: 4,
      currentTrick: t4TrickLead,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: [...opens, ...t3Trick, ...t4TrickLead],
      capturedCards: {
        S: [],
        E: [C('♣', 8), C('♣', 7), C('♣', 3), C('♣', 11)],
        N: [C('♠', 10), C('♠', 8), C('♠', 9), C('♠', 7), C('♣', 12), C('♣', 9), C('♣', 4), C('♣', 6)],
        W: [],
      },
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'E',
      lightingStatus: lightsStatus,
    }));
    expect(t4.card).toBe(C('♣', 5));
    expect(t4.card).not.toBe(TRANSFORMER);
    expect(t4.card).not.toBe(C('♣', 14));
  });

  it('leads the larger of connected low hearts first', () => {
    const hand = [
      C('♥', 6), C('♥', 5), C('♦', 4), C('♦', 5), C('♦', 2),
    ];
    const played = plays([
      ['E', C('♣', 2)], ['N', C('♣', 3)],
      ['W', C('♣', 4)], ['S', C('♣', 5)],
      ['W', C('♠', 3)], ['E', C('♠', 4)],
      ['N', C('♠', 5)], ['S', C('♠', 6)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      playedCards: played,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♥', 6));
    expect(decision.reason).toContain('连张先出较大一张');
  });
  it('plays ♠J instead of ♠8 on 1_1_1 trick 1', () => {
    const hand = [
      C('♠', 8), C('♣', 13), C('♥', 3), C('♠', 11), C('♣', 12),
      C('♦', 7), C('♣', 6), C('♠', 13), C('♣', 9), C('♦', 5),
      C('♥', 12), C('♦', 4), C('♣', 5),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♠', 8), C('♠', 11), C('♠', 13)],
      currentTrick: plays([['S', C('♠', 9)], ['E', C('♠', 10)]]),
      playedCards: plays([['S', C('♠', 9)], ['E', C('♠', 10)]]),
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      trickNumber: 1,
      handCounts: { S: 12, E: 12, N: 13, W: 13 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♠', 11));
    expect(decision.card).not.toBe(C('♠', 8));
    expect(decision.reason).toContain('中间张');
  });

  it('leads a diamond from the upper seat of the opponent-lit sheep on 1_1_1 T2', () => {
    const t1 = plays([
      ['S', C('♠', 9)], ['E', C('♠', 10)],
      ['N', C('♠', 8)], ['W', C('♠', 14)],
    ]);
    const hand = [
      C('♣', 7), C('♥', 6), C('♠', 7), C('♣', 11), C('♦', 10),
      C('♣', 10), C('♠', 5), C('♥', 13), C('♦', 9), C('♥', 8),
      C('♦', 3), C('♦', 8),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: hand,
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [C('♠', 9), C('♠', 10), C('♠', 8), C('♠', 14)],
      },
      playedCards: t1,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      trickNumber: 2,
      leaderSeat: 'W',
      handCounts: { S: 12, E: 12, N: 12, W: 12 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♦', 10));
  });

  it('follows the 1_1_1 club trick with ♣9 and keeps continuing clubs', () => {
    const t1 = plays([
      ['S', C('♠', 9)], ['E', C('♠', 10)],
      ['N', C('♠', 8)], ['W', C('♠', 14)],
    ]);
    const t2Current = plays([
      ['W', C('♣', 7)], ['S', C('♣', 4)], ['E', C('♣', 8)],
    ]);
    const followHand = [
      C('♣', 13), C('♥', 3), C('♠', 11), C('♣', 12), C('♦', 7), C('♣', 6),
      C('♠', 13), C('♣', 9), C('♦', 5), C('♥', 12), C('♦', 4), C('♣', 5),
    ];
    const followDecision = choosePlayV15(context({
      seat: 'N',
      hand: followHand,
      legalCards: [C('♣', 13), C('♣', 12), C('♣', 6), C('♣', 9), C('♣', 5)],
      currentTrick: t2Current,
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [C('♠', 9), C('♠', 10), C('♠', 8), C('♠', 14)],
      },
      playedCards: [...t1, ...t2Current],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      trickNumber: 2,
      leaderSeat: 'W',
      handCounts: { S: 11, E: 11, N: 12, W: 11 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(followDecision.card).toBe(C('♣', 9));

    const t2Played = plays([
      ['W', C('♣', 7)], ['S', C('♣', 4)],
      ['E', C('♣', 8)], ['N', C('♣', 9)],
    ]);
    const leadHand = [
      C('♥', 3), C('♠', 11), C('♣', 12), C('♦', 7), C('♣', 6), C('♠', 13),
      C('♣', 13), C('♦', 5), C('♥', 12), C('♦', 4), C('♣', 5),
    ];
    const leadDecision = choosePlayV15(context({
      seat: 'N',
      hand: leadHand,
      legalCards: leadHand,
      capturedCards: {
        S: [],
        E: [],
        N: [C('♣', 7), C('♣', 4), C('♣', 8), C('♣', 9)],
        W: [C('♠', 9), C('♠', 10), C('♠', 8), C('♠', 14)],
      },
      playedCards: [...t1, ...t2Played],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      trickNumber: 3,
      leaderSeat: 'N',
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect(cardSuit(leadDecision.card)).toBe('♣');
    expect(leadDecision.card).not.toBe(C('♥', 3));
  });

  it('forces ♠Q from the lit-pig holder on 1_1_2 T3', () => {
    const t1 = plays([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = plays([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const current = plays([['E', C('♠', 3)]]);
    const hand = [
      C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9), C('♥', 11),
      C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4), PIG,
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♠', 6), C('♠', 4), PIG],
      currentTrick: current,
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5)],
      },
      playedCards: [...t1, ...t2, ...current],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 3,
      leaderSeat: 'E',
      handCounts: { S: 10, E: 10, N: 11, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(PIG);
    expect(decision.reason).toContain('坚决打♠Q');
  });

  it('discards ♦10 rather than ♥9 on 1_1_2 T3 South, and keeps non-heart discards in the natural line', () => {
    const t1 = plays([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = plays([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const hand = [
      C('♦', 10), C('♦', 8), C('♣', 9), C('♣', 8), C('♦', 7), C('♥', 9),
      C('♦', 12), C('♣', 7), C('♥', 6), C('♣', 12), C('♣', 5),
    ];
    const makeContext = (current: readonly TrickPlay[]) => context({
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick: current,
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5)],
      },
      playedCards: [...t1, ...t2, ...current],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 3,
      leaderSeat: 'E',
      handCounts: { S: 11, E: 10, N: 10, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const recorded = makeContext(plays([
      ['E', C('♠', 3)], ['N', C('♠', 6)], ['W', C('♠', 14)],
    ]));
    const recordedDecision = choosePlayV15(recorded);
    expect(recordedDecision.card).toBe(C('♦', 10));
    expect(cardSuit(recordedDecision.card)).not.toBe('♥');
    const heartEval = evaluateCardWithTaskPlan(
      recorded,
      C('♥', 9),
      buildTaskPlan(recorded),
      false,
    );
    expect(heartEval.reasons.join(' ')).toContain('不能把红桃垫给正在收墩的W家助其全红');

    const natural = makeContext(plays([
      ['E', C('♠', 3)], ['N', PIG], ['W', C('♠', 14)],
    ]));
    const naturalDecision = choosePlayV15(natural);
    expect(cardSuit(naturalDecision.card)).not.toBe('♥');
    /*
     * P-51 最小牌纪律收紧后不再因 HELP_PARTNER_SELL 放行所有最小牌，
     * 自然线保留本门最小♦7/♣5，改垫下一档非红桃♦8；仍然不垫红桃。
     */
    expect(naturalDecision.card).toBe(C('♦', 8));
  });

  it('follows ♦6 and ♣4 on 1_1_2 T4/T5 instead of burning ♦9/♦K or ♣K', () => {
    const t1 = plays([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = plays([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const t3 = plays([
      ['E', C('♠', 3)], ['N', C('♠', 6)],
      ['W', C('♠', 14)], ['S', C('♦', 10)],
    ]);
    const t4Current = plays([
      ['W', C('♦', 4)], ['S', C('♦', 8)], ['E', C('♦', 5)],
    ]);
    const t4Hand = [
      C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9), C('♥', 11), C('♦', 13),
      C('♣', 2), C('♥', 10), C('♠', 4), PIG,
    ];
    const t4 = choosePlayV15(context({
      seat: 'N',
      hand: t4Hand,
      legalCards: [C('♦', 6), C('♦', 9), C('♦', 13)],
      currentTrick: t4Current,
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [
          C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5),
          C('♠', 3), C('♠', 6), C('♠', 14), C('♦', 10),
        ],
      },
      playedCards: [...t1, ...t2, ...t3, ...t4Current],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 4,
      leaderSeat: 'W',
      handCounts: { S: 9, E: 9, N: 10, W: 9 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(t4.card).toBe(C('♦', 6));

    const t4Played = plays([
      ['W', C('♦', 4)], ['S', C('♦', 8)],
      ['E', C('♦', 5)], ['N', C('♦', 6)],
    ]);
    const t5Current = plays([['S', C('♣', 9)], ['E', C('♣', 11)]]);
    const t5Hand = [
      C('♣', 4), C('♣', 13), C('♦', 9), C('♥', 11), C('♦', 13),
      C('♣', 2), C('♥', 10), C('♠', 4), PIG,
    ];
    const t5 = choosePlayV15(context({
      seat: 'N',
      hand: t5Hand,
      legalCards: [C('♣', 4), C('♣', 13), C('♣', 2)],
      currentTrick: t5Current,
      capturedCards: {
        S: [C('♦', 4), C('♦', 8), C('♦', 5), C('♦', 6)],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [
          C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5),
          C('♠', 3), C('♠', 6), C('♠', 14), C('♦', 10),
        ],
      },
      playedCards: [...t1, ...t2, ...t3, ...t4Played, ...t5Current],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 5,
      leaderSeat: 'S',
      handCounts: { S: 8, E: 8, N: 9, W: 9 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
    }));
    expect(t5.card).toBe(C('♣', 4));
  });

});

describe('V1.5.13 reviewed sheep/slam/full-red discipline (2026-12-19)', () => {
  it('keeps sheep capture control and bosses while partner wins (deal 1_1_4 T6/T9/T10)', () => {
    /*
     * 1_1_4：南家亮羊♦J 未落，东家持♦A 守羊控制。第6墩北家♣6、西家♣8、
     * 南家♣5，东家缺♣且同伴西家赢墩；实际东家垫♥10，随后第7墩又垫♠A、
     * 第9墩垫♠K、第10墩甚至垫掉♦A，等于把守羊控制与高顶张都送进同伴墩。
     * 正确路线：同伴赢着旁门墩且自己缺门时，保留♦A 与高顶张，先垫无分
     * 小牌♦2；无无分小牌时垫最小红桃，不能把控制张/大牌随手垫掉。
     */
    const t6Hand = [
      C('♥', 10), C('♠', 14), C('♦', 2), C('♠', 13), C('♦', 14),
      C('♥', 9), C('♥', 8), C('♥', 2),
    ];
    const t6 = choosePlayV15(context({
      seat: 'E',
      hand: t6Hand,
      legalCards: t6Hand,
      currentTrick: plays([['N', C('♣', 6)], ['W', C('♣', 8)], ['S', C('♣', 5)]]),
      capturedCards: {
        S: [C('♦', 7), C('♦', 13), C('♦', 5), C('♦', 9)],
        E: [],
        N: [C('♥', 5), C('♥', 7), C('♥', 12), C('♥', 6)],
        W: [
          C('♣', 3), C('♣', 12), C('♣', 14), C('♣', 9), C('♠', 10),
          C('♠', 4), C('♠', 7), C('♠', 8), C('♠', 9), C('♣', 13),
          C('♠', 2), C('♠', 3),
        ],
      },
      litCards: [C('♦', 11)],
      revealedLights: [{ card: C('♦', 11), seat: 'S', isAuto: false }],
      teamScores: { A: -470, B: -470 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 6,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards: plays([
        ['E', C('♣', 3)], ['N', C('♣', 12)], ['W', C('♣', 14)], ['S', C('♣', 9)],
        ['W', C('♠', 10)], ['S', C('♠', 4)], ['E', C('♠', 7)], ['N', C('♠', 8)],
        ['W', C('♠', 9)], ['S', C('♣', 13)], ['E', C('♠', 2)], ['N', C('♠', 3)],
        ['W', C('♦', 7)], ['S', C('♦', 13)], ['E', C('♦', 5)], ['N', C('♦', 9)],
        ['S', C('♥', 5)], ['E', C('♥', 7)], ['N', C('♥', 12)], ['W', C('♥', 6)],
      ]),
      handCounts: { S: 7, E: 8, N: 7, W: 7 },
      leaderSeat: 'N',
    }));
    expect(t6.card).toBe(C('♦', 2));
    expect(t6.reason).toContain('保留守羊控制张与高顶张');
    expect(t6.reason).not.toContain('把♥10');

    const t9Hand = [C('♠', 13), C('♦', 14), C('♥', 9), C('♥', 8), C('♥', 2)];
    const t9 = choosePlayV15(context({
      seat: 'E',
      hand: t9Hand,
      legalCards: t9Hand,
      currentTrick: plays([['W', C('♣', 11)], ['S', C('♥', 4)]]),
      capturedCards: {
        S: [C('♦', 7), C('♦', 13), C('♦', 5), C('♦', 9)],
        E: [],
        N: [C('♥', 5), C('♥', 7), C('♥', 12), C('♥', 6)],
        W: [
          C('♣', 3), C('♣', 12), C('♣', 14), C('♣', 9), C('♠', 10),
          C('♠', 4), C('♠', 7), C('♠', 8), C('♠', 9), C('♣', 13),
          C('♠', 2), C('♠', 3), C('♣', 6), C('♣', 8), C('♣', 5),
          C('♥', 10), C('♣', 7), C('♣', 2), C('♠', 14), C('♠', 12),
          C('♣', 4), C('♥', 11), C('♦', 2), C('♥', 14),
        ],
      },
      litCards: [C('♦', 11)],
      revealedLights: [{ card: C('♦', 11), seat: 'S', isAuto: false }],
      teamScores: { A: -470, B: -470 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards: plays([
        ['E', C('♣', 3)], ['N', C('♣', 12)], ['W', C('♣', 14)], ['S', C('♣', 9)],
        ['W', C('♠', 10)], ['S', C('♠', 4)], ['E', C('♠', 7)], ['N', C('♠', 8)],
        ['W', C('♠', 9)], ['S', C('♣', 13)], ['E', C('♠', 2)], ['N', C('♠', 3)],
        ['W', C('♦', 7)], ['S', C('♦', 13)], ['E', C('♦', 5)], ['N', C('♦', 9)],
        ['S', C('♥', 5)], ['E', C('♥', 7)], ['N', C('♥', 12)], ['W', C('♥', 6)],
        ['N', C('♣', 6)], ['W', C('♣', 8)], ['S', C('♣', 5)], ['E', C('♥', 10)],
        ['W', C('♣', 7)], ['S', C('♣', 2)], ['E', C('♠', 14)], ['N', C('♠', 12)],
        ['W', C('♣', 4)], ['S', C('♥', 11)], ['E', C('♦', 2)], ['N', C('♥', 14)],
      ]),
      handCounts: { S: 4, E: 5, N: 5, W: 4 },
      leaderSeat: 'W',
    }));
    expect(t9.card).toBe(C('♥', 2));
    expect(t9.card).not.toBe(C('♦', 14));
    expect(t9.reason).toContain('保留守羊控制张与高顶张');

    const t10Hand = [C('♦', 14), C('♥', 9), C('♥', 8), C('♥', 2)];
    const t10 = choosePlayV15(context({
      seat: 'E',
      hand: t10Hand,
      legalCards: t10Hand,
      currentTrick: plays([['W', C('♠', 11)], ['S', C('♥', 3)]]),
      capturedCards: {
        S: [C('♦', 7), C('♦', 13), C('♦', 5), C('♦', 9)],
        E: [],
        N: [C('♥', 5), C('♥', 7), C('♥', 12), C('♥', 6)],
        W: [
          C('♣', 3), C('♣', 12), C('♣', 14), C('♣', 9), C('♠', 10),
          C('♠', 4), C('♠', 7), C('♠', 8), C('♠', 9), C('♣', 13),
          C('♠', 2), C('♠', 3), C('♣', 6), C('♣', 8), C('♣', 5),
          C('♥', 10), C('♣', 7), C('♣', 2), C('♠', 14), C('♠', 12),
          C('♣', 4), C('♥', 11), C('♦', 2), C('♥', 14), C('♣', 11),
          C('♥', 4), C('♠', 13), C('♦', 3),
        ],
      },
      litCards: [C('♦', 11)],
      revealedLights: [{ card: C('♦', 11), seat: 'S', isAuto: false }],
      teamScores: { A: -470, B: -470 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 10,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards: plays([
        ['E', C('♣', 3)], ['N', C('♣', 12)], ['W', C('♣', 14)], ['S', C('♣', 9)],
        ['W', C('♠', 10)], ['S', C('♠', 4)], ['E', C('♠', 7)], ['N', C('♠', 8)],
        ['W', C('♠', 9)], ['S', C('♣', 13)], ['E', C('♠', 2)], ['N', C('♠', 3)],
        ['W', C('♦', 7)], ['S', C('♦', 13)], ['E', C('♦', 5)], ['N', C('♦', 9)],
        ['S', C('♥', 5)], ['E', C('♥', 7)], ['N', C('♥', 12)], ['W', C('♥', 6)],
        ['N', C('♣', 6)], ['W', C('♣', 8)], ['S', C('♣', 5)], ['E', C('♥', 10)],
        ['W', C('♣', 7)], ['S', C('♣', 2)], ['E', C('♠', 14)], ['N', C('♠', 12)],
        ['W', C('♣', 4)], ['S', C('♥', 11)], ['E', C('♦', 2)], ['N', C('♥', 14)],
        ['W', C('♣', 11)], ['S', C('♥', 4)], ['E', C('♠', 13)], ['N', C('♦', 3)],
      ]),
      handCounts: { S: 3, E: 4, N: 4, W: 3 },
      leaderSeat: 'W',
    }));
    expect(t10.card).toBe(C('♥', 2));
    expect(t10.card).not.toBe(C('♦', 14));
    expect(t10.reason).toContain('保留守羊控制张与高顶张');
  });

  it('does not donate an unlit transformer into an opponent full-red pile (deal 1_1_6 T4)', () => {
    /*
     * 1_1_6 第4墩：西家已收9张红桃，正领♥6 推进全红；北家末家缺♥，
     * 手里持未亮的♣10变压器。实际北家把♣10垫进西家将翻正的红桃堆。
     * 即使变压器未亮，进入全红×2堆同样会放大正分；全红未断时不送变压器。
     */
    const hand = [
      C('♣', 10), C('♠', 14), C('♠', 3), C('♦', 5), C('♣', 8),
      C('♣', 12), C('♣', 7), C('♦', 12), C('♦', 14), C('♦', 11),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: plays([['W', C('♥', 6)], ['S', C('♦', 9)], ['E', C('♥', 4)]]),
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [
          C('♥', 11), C('♠', 12), C('♥', 10), C('♥', 8), C('♥', 14),
          C('♣', 6), C('♥', 12), C('♥', 9), C('♥', 13), C('♣', 5),
          C('♥', 5), C('♥', 3),
        ],
      },
      litCards: [C('♠', 12), C('♦', 11)],
      revealedLights: [
        { card: C('♠', 12), seat: 'S', isAuto: false },
        { card: C('♦', 11), seat: 'N', isAuto: false },
      ],
      teamScores: { A: -560, B: -640 },
      roundNumber: 1,
      dealNumber: 6,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: plays([
        ['W', C('♥', 11)], ['S', C('♠', 12)], ['E', C('♥', 10)], ['N', C('♥', 8)],
        ['W', C('♥', 14)], ['S', C('♣', 6)], ['E', C('♥', 12)], ['N', C('♥', 9)],
        ['W', C('♥', 13)], ['S', C('♣', 5)], ['E', C('♥', 5)], ['N', C('♥', 3)],
      ]),
      handCounts: { S: 9, E: 9, N: 10, W: 9 },
      leaderSeat: 'W',
    }));
    expect(decision.card).not.toBe(TRANSFORMER);
    expect(decision.card).toBe(C('♠', 14));
    expect(decision.reason).toContain('避免W家收全红');
  });

  it('leads the larger connected heart on the full-red finish (deals 1_1_6 T4 / 1_2_6 T5)', () => {
    /*
     * 全红收尾持♥7/♥6/♥2（外面红桃都压不过），实际两家都领♥6。
     * P-51 相邻连张先出较大一张：先领♥7，再♥6，保留♥2 收尾；
     * 全红/满贯路线的红桃也应按连张先大后小。
     */
    const deal116Hand = [
      C('♥', 6), C('♥', 7), C('♥', 2), C('♠', 10), C('♣', 14),
      C('♣', 2), C('♠', 8), C('♦', 7), C('♦', 10), C('♠', 11),
    ];
    const deal116 = choosePlayV15(context({
      seat: 'W',
      hand: deal116Hand,
      legalCards: deal116Hand,
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [
          C('♥', 11), C('♠', 12), C('♥', 10), C('♥', 8), C('♥', 14),
          C('♣', 6), C('♥', 12), C('♥', 9), C('♥', 13), C('♣', 5),
          C('♥', 5), C('♥', 3),
        ],
      },
      litCards: [C('♠', 12), C('♦', 11)],
      revealedLights: [
        { card: C('♠', 12), seat: 'S', isAuto: false },
        { card: C('♦', 11), seat: 'N', isAuto: false },
      ],
      teamScores: { A: -560, B: -640 },
      roundNumber: 1,
      dealNumber: 6,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: plays([
        ['W', C('♥', 11)], ['S', C('♠', 12)], ['E', C('♥', 10)], ['N', C('♥', 8)],
        ['W', C('♥', 14)], ['S', C('♣', 6)], ['E', C('♥', 12)], ['N', C('♥', 9)],
        ['W', C('♥', 13)], ['S', C('♣', 5)], ['E', C('♥', 5)], ['N', C('♥', 3)],
      ]),
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'W',
    }));
    expect(deal116.card).toBe(C('♥', 7));
    expect(deal116.reason).toContain('连张先出较大一张');

    const deal126Hand = [
      C('♥', 6), C('♥', 7), C('♣', 12), C('♣', 11), C('♣', 14),
      C('♦', 3), C('♠', 11), C('♦', 9), C('♦', 13),
    ];
    const deal126 = choosePlayV15(context({
      seat: 'W',
      hand: deal126Hand,
      legalCards: deal126Hand,
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [
          C('♠', 10), C('♠', 6), C('♠', 14), C('♠', 9), C('♥', 11),
          C('♥', 10), C('♥', 8), C('♥', 5), C('♥', 14), C('♥', 9),
          C('♥', 4), C('♥', 12), C('♥', 13), C('♥', 3), C('♦', 11),
          C('♥', 2),
        ],
      },
      teamScores: { A: 120, B: -400 },
      roundNumber: 2,
      dealNumber: 6,
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: plays([
        ['E', C('♠', 10)], ['N', C('♠', 6)], ['W', C('♠', 14)], ['S', C('♠', 9)],
        ['W', C('♥', 11)], ['S', C('♥', 10)], ['E', C('♥', 8)], ['N', C('♥', 5)],
        ['W', C('♥', 14)], ['S', C('♥', 9)], ['E', C('♥', 4)], ['N', C('♥', 12)],
        ['W', C('♥', 13)], ['S', C('♥', 3)], ['E', C('♦', 11)], ['N', C('♥', 2)],
      ]),
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      leaderSeat: 'W',
    }));
    expect(deal126.card).toBe(C('♥', 7));
    expect(deal126.reason).toContain('连张先出较大一张');
  });

  it('does not lead a key transformer to an opponent slam target (deal 1_2_6 T9)', () => {
    /*
     * 1_2_6 第9墩：西家已完成收红并转向满贯，剩下还缺的关键牌包括变压器。
     * 北家领出持♣10/♦2/♠K/♣3/♦Q，实际北家把♣10领出去送给西家收满贯。
     * 破坏满贯时应先领安全小牌脱手、保留大牌控制；不能把满贯目标还缺的
     * 关键牌（猪/羊/变压器）领进其能收下的墩。
     */
    const hand = [C('♣', 10), C('♦', 2), C('♠', 13), C('♣', 3), C('♦', 12)];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: {
        S: [],
        E: [],
        N: [C('♣', 11), C('♠', 7), C('♣', 6), C('♣', 13)],
        W: [
          C('♠', 10), C('♠', 6), C('♠', 14), C('♠', 9), C('♥', 11),
          C('♥', 10), C('♥', 8), C('♥', 5), C('♥', 14), C('♥', 9),
          C('♥', 4), C('♥', 12), C('♥', 13), C('♥', 3), C('♦', 11),
          C('♥', 2), C('♥', 6), C('♣', 8), C('♦', 6), C('♠', 12),
          C('♥', 7), C('♣', 7), C('♠', 2), C('♦', 4), C('♣', 12),
          C('♣', 4), C('♣', 9), C('♣', 5),
        ],
      },
      teamScores: { A: 120, B: -400 },
      roundNumber: 2,
      dealNumber: 6,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: plays([
        ['E', C('♠', 10)], ['N', C('♠', 6)], ['W', C('♠', 14)], ['S', C('♠', 9)],
        ['W', C('♥', 11)], ['S', C('♥', 10)], ['E', C('♥', 8)], ['N', C('♥', 5)],
        ['W', C('♥', 14)], ['S', C('♥', 9)], ['E', C('♥', 4)], ['N', C('♥', 12)],
        ['W', C('♥', 13)], ['S', C('♥', 3)], ['E', C('♦', 11)], ['N', C('♥', 2)],
        ['W', C('♥', 6)], ['S', C('♣', 8)], ['E', C('♦', 6)], ['N', C('♠', 12)],
        ['W', C('♥', 7)], ['S', C('♣', 7)], ['E', C('♠', 2)], ['N', C('♦', 4)],
        ['W', C('♣', 12)], ['S', C('♣', 4)], ['E', C('♣', 9)], ['N', C('♣', 5)],
        ['W', C('♣', 11)], ['S', C('♠', 7)], ['E', C('♣', 6)], ['N', C('♣', 13)],
      ]),
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      leaderSeat: 'N',
    });
    const plan = buildTaskPlan(ctx);
    const transformerEval = evaluateCardWithTaskPlan(ctx, TRANSFORMER, plan, true);
    expect(transformerEval.reasons.join(' ')).toContain('不能把关键牌♣10领给满贯目标收走');

    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♣', 3));
    expect(decision.card).not.toBe(TRANSFORMER);
    expect(decision.reason).toContain('先领安全小牌脱手，保留大牌控制');
  });
});

describe('V1.5.14 reviewed diamond exit and spade signal (deal 1_1_6 (1), 2026-12-19)', () => {
  const t1Played = plays([
    ['N', C('♦', 14)], ['W', C('♦', 9)], ['S', C('♦', 11)], ['E', C('♦', 6)],
  ]);
  const t2Played = plays([
    ['N', C('♣', 14)], ['W', C('♣', 11)], ['S', C('♣', 12)], ['E', C('♣', 9)],
  ]);
  const openingHand = [
    C('♦', 14), C('♦', 10), C('♠', 7), C('♣', 14), C('♦', 4),
    C('♠', 3), C('♣', 4), C('♥', 6), C('♥', 2), C('♦', 3),
    C('♥', 13), C('♦', 13), C('♦', 8),
  ];

  it('keeps ♦A as the correct opening declaration', () => {
    /*
     * 1_1_6 (1) 第1墩：北家 ♦AK6张，首攻♦A 表示还有♦K 是正确的。
     * 按无猪/无猪圈原则首攻♠示无困难也可行，但不要破坏既有的♦A示控开局。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: openingHand,
      legalCards: openingHand,
      capturedCards: { S: [], E: [], N: [], W: [] },
      teamScores: { A: -230, B: -270 },
      roundNumber: 1,
      dealNumber: 6,
      trickNumber: 1,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [],
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♦', 14));
    expect(decision.reason).toContain('领♦A示控后换门');
  });

  it('switches to ♣A instead of leading a second diamond after winning the sheep', () => {
    /*
     * 第1墩北家♦A 收下南家的羊♦J；第2墩若续领♦10，六张方片长套第二轮
     * 很可能已有对手缺门，把猪/变/红桃垫进方片墩。正确打法是换门先拔♣A
     * 示无困难。旧逻辑因 P-16 + P-03 给♦10 58 分、♣A 0 分，会继续打♦。
     */
    const hand = openingHand.filter((card) => card !== C('♦', 14));
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: {
        S: [],
        E: [],
        N: [C('♦', 14), C('♦', 9), C('♦', 11), C('♦', 6)],
        W: [],
      },
      teamScores: { A: -230, B: -270 },
      roundNumber: 1,
      dealNumber: 6,
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      playedCards: t1Played,
      handCounts: { S: 12, E: 12, N: 12, W: 12 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♣', 14));
    expect(cardSuit(decision.card)).toBe('♣');
    expect(decision.reason).toContain('先拔♣A示无困难');
    expect(decision.reason).toContain('不续领第二轮♦');
  });

  it('returns to a spade lead after cashing ♣A with no pig or pig pen', () => {
    /*
     * 接上面的正确路线：第2墩北家拔♣A，南家持♥A 顺势跟♣Q，北家收墩。
     * 第3墩北家手里已无猪、也无猪圈（仅♠7/♠3），应回归基本原则领♠
     * 表明自己没有困难；按同门两张先大后小领♠7，保留♠3脱手张与控制张。
     * 不能让 P-03 再次把北家拉回方片。
     */
    const hand = openingHand.filter(
      (card) => card !== C('♦', 14) && card !== C('♣', 14),
    );
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: {
        S: [],
        E: [],
        N: [...t1Played, ...t2Played].map((play) => play.card),
        W: [],
      },
      teamScores: { A: -230, B: -270 },
      roundNumber: 1,
      dealNumber: 6,
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [...t1Played, ...t2Played],
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♠', 7));
    expect(cardSuit(decision.card)).toBe('♠');
    expect(decision.reason).toContain('回归基本原则');
    expect(decision.reason).toContain('示无困难');
    expect(decision.reason).toContain('S-01');
  });

  it('does not continue diamonds after the sheep even without ♣A', () => {
    /*
     * ♣A 不一定是固定路线：若北家首攻♦A 得羊后手里没有♣A，也不能因为
     * P-03 长套建立继续打第二轮♦，应直接换到无猪/无猪圈的黑桃示无困难。
     */
    const hand = openingHand
      .filter((card) => card !== C('♦', 14) && card !== C('♣', 14));
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: {
        S: [],
        E: [],
        N: [C('♦', 14), C('♦', 9), C('♦', 11), C('♦', 6)],
        W: [],
      },
      teamScores: { A: -230, B: -270 },
      roundNumber: 1,
      dealNumber: 6,
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      playedCards: t1Played,
      handCounts: { S: 12, E: 12, N: 11, W: 12 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♠', 7));
    expect(cardSuit(decision.card)).toBe('♠');
    expect(decision.reason).toContain('不续领第二轮♦');
  });
});

describe('V1.5.15 transformer risk, short-suit self-win, third-hand sheep pen (2026-12-19)', () => {
  it('does not overtake an unlit transformer with ♣Q while holding pig and negative hearts (deal 1_1_2 T3)', () => {
    /*
     * 1_1_2 第3墩：南家领♣9、东家♣10（未亮变压器），北家第三手持
     * ♣Q/♣7/♣5/♣2，另持♠Q 猪与♥Q/J/6/5。旧逻辑只看北家当前捕获堆为 0，
     * 给♣Q “己方独拿变压器为正”+130，结果抢收变压器，把未来猪与红桃负分
     * 一起放进 ×2 倍率堆。现在按自身未解决负分风险定价，♣Q 不再优于让过。
     */
    const playedBefore = plays([
      ['E', C('♠', 8)], ['N', C('♠', 4)], ['W', C('♠', 9)], ['S', C('♠', 11)],
      ['S', C('♣', 14)], ['E', C('♣', 13)], ['N', C('♣', 8)], ['W', C('♣', 11)],
    ]);
    const current = plays([
      ['S', C('♣', 9)], ['E', TRANSFORMER],
    ]);
    const hand = [
      C('♣', 12), C('♣', 2), C('♦', 3), PIG, C('♣', 7), C('♣', 5),
      C('♦', 14), C('♥', 6), C('♥', 5), C('♥', 12), C('♥', 11),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: [C('♣', 12), C('♣', 2), C('♣', 7), C('♣', 5)],
      currentTrick: current,
      capturedCards: {
        S: [
          C('♠', 8), C('♠', 4), C('♠', 9), C('♠', 11),
          C('♣', 14), C('♣', 13), C('♣', 8), C('♣', 11),
        ],
        E: [],
        N: [],
        W: [],
      },
      teamScores: { A: 120, B: -260 },
      roundNumber: 1,
      dealNumber: 2,
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: [...playedBefore, ...current],
      handCounts: { S: 10, E: 10, N: 11, W: 11 },
      leaderSeat: 'S',
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(C('♣', 12));
    expect(cardSuit(decision.card)).toBe('♣');
    expect(decision.card).toBe(C('♣', 7));
    expect(decision.reason).not.toContain('己方独拿变压器为正');
    const queenEval = evaluateCardWithTaskPlan(
      ctx,
      C('♣', 12),
      buildTaskPlan(ctx),
      false,
    );
    expect(queenEval.reasons.join(' ')).toContain('倍率会放大自身负分堆');
  });

  it('does not lead ♥K when the P-71 short-suit route would self-win and swallow the pig (deal 1_1_3 T7)', () => {
    /*
     * 1_1_3 第7墩：11 张红桃已出，北家独持♥K/Q，三家均缺红桃；北家手里
     * 还有♣8/♦9/8/4/5，且已在第6墩收下♣10变压器与红桃负分。P-71 旧逻辑
     * 因同伴♥短套已打光且自己无小红桃，给领♥K +150 压过 AVOID_HEART_LEAD_HIGH，
     * 实际自赢并收走东家垫出的♠Q 猪。必自赢的红桃大牌领出不能再吃 P-71。
     */
    const playedBefore = plays([
      ['N', C('♠', 5)], ['W', C('♠', 8)], ['S', C('♠', 11)], ['E', C('♠', 9)],
      ['S', C('♥', 4)], ['E', C('♥', 11)], ['N', C('♥', 7)], ['W', C('♥', 9)],
      ['E', C('♣', 6)], ['N', C('♣', 11)], ['W', C('♣', 5)], ['S', C('♣', 12)],
      ['S', C('♥', 10)], ['E', C('♥', 6)], ['N', C('♥', 8)], ['W', C('♥', 14)],
      ['W', C('♠', 7)], ['S', C('♠', 10)], ['E', C('♠', 4)], ['N', C('♠', 2)],
      ['S', C('♥', 2)], ['E', C('♥', 3)], ['N', C('♥', 5)], ['W', TRANSFORMER],
    ]);
    const hand = [
      C('♥', 13), C('♥', 12), C('♣', 8), C('♦', 9),
      C('♦', 8), C('♦', 4), C('♦', 5),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: {
        S: [
          C('♠', 5), C('♠', 8), C('♠', 11), C('♠', 9),
          C('♣', 6), C('♣', 11), C('♣', 5), C('♣', 12),
          C('♠', 7), C('♠', 10), C('♠', 4), C('♠', 2),
        ],
        E: [C('♥', 4), C('♥', 11), C('♥', 7), C('♥', 9)],
        N: [C('♥', 2), C('♥', 3), C('♥', 5), TRANSFORMER],
        W: [C('♥', 10), C('♥', 6), C('♥', 8), C('♥', 14)],
      },
      teamScores: { A: -100, B: -350 },
      roundNumber: 1,
      dealNumber: 3,
      trickNumber: 7,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: playedBefore,
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      leaderSeat: 'N',
    }));
    expect(cardSuit(decision.card)).not.toBe('♥');
    expect(decision.card).toBe(C('♣', 8));
    expect(decision.reason).not.toContain('同伴♥短套已打光');
  });

  it('forces the third hand to play a diamond pen when partner leads diamonds with sheep live (deal 1_1_4 T9)', () => {
    /*
     * 1_1_4 第9墩（未亮羊）：南家领♦10、东家♦4，北家第三手持♦9/♦K/♦Q
     * 两个羊圈却跟♦9，放跑西家♦J（羊）。原则 9.3 要求第三家有羊圈必须下
     * 最小能压过当前最大♦的羊圈，这里应出♦Q，不让第四家用♦J 落羊。
     */
    const playedBefore = plays([
      ['N', C('♥', 6)], ['W', C('♥', 7)], ['S', C('♥', 8)], ['E', C('♥', 5)],
      ['S', C('♥', 10)], ['E', C('♥', 12)], ['N', PIG], ['W', C('♥', 9)],
      ['E', C('♠', 7)], ['N', C('♠', 11)], ['W', C('♠', 14)], ['S', C('♠', 10)],
      ['W', C('♣', 8)], ['S', C('♣', 9)], ['E', C('♣', 12)], ['N', TRANSFORMER],
      ['E', C('♠', 6)], ['N', C('♠', 9)], ['W', C('♠', 3)], ['S', C('♠', 5)],
      ['N', C('♠', 8)], ['W', C('♠', 2)], ['S', C('♥', 11)], ['E', C('♠', 4)],
      ['N', C('♣', 7)], ['W', C('♣', 11)], ['S', C('♣', 14)], ['E', C('♣', 13)],
      ['S', C('♣', 6)], ['E', C('♣', 3)], ['N', C('♣', 5)], ['W', C('♥', 14)],
    ]);
    const current = plays([
      ['S', C('♦', 10)], ['E', C('♦', 4)],
    ]);
    const hand = [C('♦', 9), C('♦', 13), C('♣', 4), C('♦', 12), C('♠', 13)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: current,
      capturedCards: {
        S: [
          C('♥', 6), C('♥', 7), C('♥', 8), C('♥', 5),
          C('♣', 7), C('♣', 11), C('♣', 14), C('♣', 13),
          C('♣', 6), C('♣', 3), C('♣', 5), C('♥', 14),
        ],
        E: [
          C('♥', 10), C('♥', 12), PIG, C('♥', 9),
          C('♣', 8), C('♣', 9), C('♣', 12), TRANSFORMER,
        ],
        N: [
          C('♠', 7), C('♠', 11), C('♠', 14), C('♠', 10),
          C('♠', 6), C('♠', 9), C('♠', 3), C('♠', 5),
        ],
        W: [C('♠', 8), C('♠', 2), C('♥', 11), C('♠', 4)],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -460, B: -370 },
      roundNumber: 1,
      dealNumber: 4,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: [...playedBefore, ...current],
      handCounts: { S: 4, E: 4, N: 5, W: 5 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♦', 12));
    expect(decision.reason).toContain('9.3/P-27');
    expect(decision.reason).toContain('羊圈');
  });
});

describe('V1.5.17 partner slam unblock and +1000 threshold exception (deal 1_1_2 T12)', () => {
  function t12North(teamScores: { A: number; B: number }) {
    /*
     * Export 1_1_2 T12 North: South has captured 12 hearts and leads the
     * final ♥2; East discards the lit transformer ♣10. North is void in hearts
     * with ♠K/♠6 and must discard. South is about to complete all-red and
     * holds the pig ♠Q for the final trick; keeping ♠K would overtake ♠Q and
     * capture East's lit sheep ♦J, breaking the slam.
     */
    const hand = [C('♠', 6), C('♠', 13)];
    const currentTrick = plays([
      ['S', C('♥', 2)],
      ['E', C('♣', 10)],
    ]);
    return context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick,
      capturedCards: {
        S: [
          C('♥', 4), C('♥', 5), C('♥', 11), C('♥', 6),
          C('♣', 9), C('♣', 11), C('♣', 5), C('♣', 7),
          C('♠', 14), C('♦', 5), C('♠', 7), C('♥', 14),
          C('♥', 13), C('♣', 2), C('♥', 10), C('♥', 7),
          C('♥', 12), C('♣', 3), C('♥', 3), C('♥', 9),
          C('♥', 8), C('♦', 14), C('♦', 3), C('♦', 4),
        ],
        E: [
          C('♠', 10), C('♠', 8), C('♠', 3), C('♠', 11),
          C('♦', 10), C('♦', 7), C('♦', 9), C('♦', 13),
        ],
        N: [
          C('♠', 4), C('♠', 9), C('♠', 5), C('♠', 2),
          C('♦', 6), C('♦', 8), C('♦', 2), C('♣', 6),
        ],
        W: [C('♣', 8), C('♣', 12), C('♣', 13), C('♣', 14)],
      },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
      teamScores,
      roundNumber: 1,
      dealNumber: 2,
      trickNumber: 12,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [...currentTrick],
      handCounts: { S: 1, E: 1, N: 2, W: 2 },
      leaderSeat: 'S',
    });
  }

  it('sheds ♠K instead of ♠6 so partner South keeps the pig for the slam', () => {
    const decision = choosePlayV15(t12North({ A: -440, B: -120 }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('P-74');
    expect(decision.reason).toContain('♠K');
    expect(decision.reason).toContain('♠Q');
  });

  it('keeps ♠K only when ordinary scoring can cross +1000 for two opponent pig heads', () => {
    const below = choosePlayV15(t12North({ A: 499, B: -120 }));
    expect(below.card).toBe(C('♠', 13));
    expect(below.reason).toContain('P-74');
    expect(below.reason).not.toContain('P-74 例外');

    const threshold = choosePlayV15(t12North({ A: 500, B: -120 }));
    expect(threshold.card).toBe(C('♠', 6));
    expect(threshold.reason).toContain('P-74 例外');
    expect(threshold.reason).toContain('♠K');
    expect(threshold.reason).toContain('+1000');
  });
});
