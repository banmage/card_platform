import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { knownTrickWinner } from '../src/v15/evaluate';
import { choosePlayV15 } from '../src/v15/play';
import { evaluateCardWithTaskPlan } from '../src/v15/planner';
import { buildTaskPlan } from '../src/v15/tasks';

const C = encodeCard;

/*
 * Typical endgame: North lit ♠Q with five spades and is on turn at trick 7
 * holding ♠Q ♠7 ♠A ♠2 plus hearts. South leads ♠10 and
 * East discards ♥J, so only West (holding ♠9) is still to act.
 *
 * The old core projected West as the winner of the ♠Q dump and treated it as
 * certain, scoring the lit pig as if it were safely sold. But West has no
 * reason to overtake a trick that would hand it the pig: it can duck with a
 * lower spade whenever it holds one. The risk that partner South is left
 * winning the trick (and self-captures the lit ♠Q, a 窝猪 -400 because North
 * started with five spades) is far higher than the naive "West can beat ♠10"
 * estimate suggested. The engine must keep the pig and play a low spade
 * instead, letting partner South win and collect the hearts.
 */
const PREFIX: readonly (readonly [Seat, CardCode])[] = [
  ['S', 48],
  ['E', 44],
  ['N', 41],
  ['W', 40],
  ['S', 50],
  ['E', 43],
  ['N', 47],
  ['W', 45],
  ['S', 2],
  ['E', 3],
  ['N', 6],
  ['W', 4],
  ['N', 32],
  ['W', 31],
  ['S', 35],
  ['E', 36],
  ['E', 49],
  ['N', 42],
  ['W', 1],
  ['S', 39],
  ['E', 34],
  ['N', 26],
  ['W', 28],
  ['S', 38],
];

function context(): PlayDecisionContext {
  const playedCards: TrickPlay[] = PREFIX.map(([seat, card]) => ({ seat, card }));
  const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  for (let index = 0; index + 3 < playedCards.length; index += 4) {
    const trick = playedCards.slice(index, index + 4);
    capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
  }
  const hand = [
    C('♠', 12), // ♠Q (lit pig)
    C('♠', 7),
    C('♥', 10),
    C('♥', 3),
    C('♥', 2),
    C('♠', 14),
    C('♠', 2),
  ];
  const legalCards = hand.filter((card) => cardSuit(card) === '♠');
  return {
    seat: 'N',
    hand,
    legalCards,
    currentTrick: [
      { seat: 'S', card: C('♠', 10) },
      { seat: 'E', card: C('♥', 11) },
    ],
    capturedCards,
    litCards: [PIG],
    redDoubled: false,
    teamScores: { A: -60, B: -920 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 4,
    trickNumber: 7,
    firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
    playedCards,
    handCounts: { S: 6, E: 6, N: 7, W: 7 },
    leaderSeat: 'S',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 1 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
  };
}

/*
 * Typical endgame with South holding the lit ♠Q. At trick 5 West leads ♥6,
 * South plays ♥10 and East ♥5, leaving North last with ♥3 ♥8 ♥A.
 * If North ducks with ♥3, it keeps ♥A and later wins trick 10 with it while
 * South sheds the lit pig; cashing ♥A now removes that endplay even though the
 * trick itself scores negative hearts.
 */
const CASH_PREFIX: readonly (readonly [Seat, CardCode])[] = [
  ['S', 29],
  ['E', 31],
  ['N', 34],
  ['W', 30],
  ['N', C('♦', 11)],
  ['W', 37],
  ['S', 38],
  ['E', 36],
  ['S', 51],
  ['E', 45],
  ['N', 46],
  ['W', 43],
  ['S', 49],
  ['E', 39],
  ['N', 41],
  ['W', 50],
];

function opponentLitPigHeartContext(): PlayDecisionContext {
  /*
   * Exact 1_1_1 trick 2: West led ♥3 after winning trick 1 with ♥K/♥Q/♥J/♥4.
   * South is temporarily winning with ♥6 and East has played ♥2. North holds
   * ♥A/8/7/5, so the full-red route is already dead, but the lit pig belongs
   * to East (opponent), not South (partner). North must duck with ♥5 and let
   * South keep the trick, not cash the doubled ♥A.
   */
  return {
    seat: 'N',
    hand: [
      C('♥', 14), C('♠', 9), C('♠', 8), C('♠', 6), C('♣', 6), C('♣', 3),
      C('♣', 5), C('♥', 5), C('♦', 14), C('♠', 4), C('♥', 7), C('♥', 8),
    ],
    legalCards: [C('♥', 14), C('♥', 5), C('♥', 7), C('♥', 8)],
    currentTrick: [
      { seat: 'W', card: C('♥', 3) },
      { seat: 'S', card: C('♥', 6) },
      { seat: 'E', card: C('♥', 2) },
    ],
    capturedCards: {
      S: [],
      E: [],
      N: [],
      W: [C('♥', 4), C('♥', 11), C('♥', 13), C('♥', 12)],
    },
    litCards: [PIG, HEART_A, TRANSFORMER, SHEEP],
    redDoubled: true,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 2,
    firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    playedCards: [
      { seat: 'E', card: C('♥', 4) },
      { seat: 'N', card: C('♥', 11) },
      { seat: 'W', card: C('♥', 13) },
      { seat: 'S', card: C('♥', 12) },
      { seat: 'W', card: C('♥', 3) },
      { seat: 'S', card: C('♥', 6) },
      { seat: 'E', card: C('♥', 2) },
    ],
    handCounts: { S: 12, E: 12, N: 12, W: 12 },
    leaderSeat: 'W',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 1 },
      { seat: 'E', submitted: true, count: 1 },
      { seat: 'N', submitted: true, count: 1 },
      { seat: 'W', submitted: true, count: 1 },
    ],
    revealedLights: [
      { card: TRANSFORMER, seat: 'S', isAuto: false },
      { card: PIG, seat: 'E', isAuto: false },
      { card: HEART_A, seat: 'N', isAuto: false },
      { card: SHEEP, seat: 'W', isAuto: true },
    ],
  };
}

function cashHighHeartContext(): PlayDecisionContext {
  const playedCards: TrickPlay[] = CASH_PREFIX.map(([seat, card]) => ({ seat, card }));
  const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  for (let index = 0; index + 3 < playedCards.length; index += 4) {
    const trick = playedCards.slice(index, index + 4);
    capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
  }
  const hand = [
    C('♥', 3),
    C('♣', 5),
    C('♠', 13),
    C('♥', 8),
    C('♠', 7),
    C('♥', 14),
    C('♦', 9),
    C('♦', 8),
    C('♦', 4),
  ];
  return {
    seat: 'N',
    hand,
    legalCards: [C('♥', 3), C('♥', 8), C('♥', 14)],
    currentTrick: [
      { seat: 'W', card: C('♥', 6) },
      { seat: 'S', card: C('♥', 10) },
      { seat: 'E', card: C('♥', 5) },
    ],
    capturedCards,
    litCards: [PIG, C('♦', 11)],
    redDoubled: false,
    teamScores: { A: -390, B: 20 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 3,
    trickNumber: 5,
    firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
    playedCards,
    handCounts: { S: 9, E: 9, N: 9, W: 9 },
    leaderSeat: 'W',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 1 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 1 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    revealedLights: [
      { card: PIG, seat: 'S', isAuto: false },
      { card: C('♦', 11), seat: 'N', isAuto: false },
    ],
  };
}

/*
 * Typical endgame with South holding the lit ♠Q. West wins trick 7 and leads
 * trick 8 holding ♣10 ♠J ♠2 ♥J ♥Q ♦J. South still owns the lit pig,
 * and public counting shows ♠Q is the only spade outside West's hand: every
 * other spade is either in West's hand or already played/captured. West must
 * lead a low spade, forcing South to follow with ♠Q and win its own 窝猪
 * (-400), instead of leading ♣10 and letting South shed the pig onto our trick.
 */
const FORCE_PIG_PREFIX: readonly (readonly [Seat, CardCode])[] = [
  ['W', 7],
  ['S', 3],
  ['E', 4],
  ['N', 5],
  ['W', 6],
  ['S', 2],
  ['E', 27],
  ['N', 11],
  ['N', 45],
  ['W', 46],
  ['S', 40],
  ['E', 44],
  ['W', 1],
  ['S', 8],
  ['E', 29],
  ['N', 12],
  ['N', 34],
  ['W', 31],
  ['S', 36],
  ['E', 30],
  ['S', 20],
  ['E', 24],
  ['N', 17],
  ['W', 16],
  ['E', 15],
  ['N', 13],
  ['W', 18],
  ['S', 14],
];

function forcedPigCaptureContext(): PlayDecisionContext {
  const playedCards: TrickPlay[] = FORCE_PIG_PREFIX.map(([seat, card]) => ({ seat, card }));
  const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  for (let index = 0; index + 3 < playedCards.length; index += 4) {
    const trick = playedCards.slice(index, index + 4);
    capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
  }
  const hand = [
    C('♣', 10),
    C('♠', 11),
    C('♠', 2),
    C('♥', 11),
    C('♥', 12),
    C('♦', 11),
  ];
  return {
    seat: 'W',
    hand,
    legalCards: hand,
    currentTrick: [],
    capturedCards,
    litCards: [PIG],
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 3,
    dealNumber: 1,
    trickNumber: 8,
    firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    playedCards,
    handCounts: { S: 6, E: 6, N: 6, W: 6 },
    leaderSeat: 'W',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 1 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    revealedLights: [{ card: PIG, seat: 'S', isAuto: false }],
  };
}

describe('V1.5 endgame pig avoidance', () => {
  it('forces the lit-pig holder to self-capture when ♠Q is its last spade', () => {
    const ctx = forcedPigCaptureContext();
    const plan = buildTaskPlan(ctx);
    expect(plan.top?.kind).toBe('PUSH_PIG_TO_OPPONENT');
    expect(plan.top?.target).toBe('S');
    expect(plan.top?.reason).toContain('窝猪');

    const decision = choosePlayV15(ctx);
    expect(cardSuit(decision.card)).toBe('♠');
    expect(cardRank(decision.card)).toBeLessThan(cardRank(PIG));
    expect(decision.reason).toContain('逼S家♠Q');
  });

  it('does not assume forced self-capture while other spades are unseen', () => {
    const base = forcedPigCaptureContext();
    const ctx: PlayDecisionContext = {
      ...base,
      playedCards: [],
      capturedCards: { S: [], E: [], N: [], W: [] },
      trickNumber: 1,
      leaderSeat: 'W',
      firstLedSuitStatus: {
        '♠': 'NOT_LED',
        '♥': 'NOT_LED',
        '♦': 'NOT_LED',
        '♣': 'NOT_LED',
      },
    };
    const plan = buildTaskPlan(ctx);
    const pushTask = plan.tasks.find((task) => task.kind === 'PUSH_PIG_TO_OPPONENT');
    expect(pushTask).toBeDefined();
    expect(pushTask?.reason).not.toContain('最后一门黑桃');
    expect(pushTask?.priority).toBeLessThan(760);
  });

  it('keeps the lit pig instead of self-capturing a 窝猪 when opponents can duck', () => {
    const ctx = context();
    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(PIG);
    expect(cardSuit(decision.card)).toBe('♠');
    expect(cardRank(decision.card)).toBeLessThan(10);
  });

  it('prices the lit-pig self-capture as a 窝猪 risk in the task plan', () => {
    const ctx = context();
    const plan = buildTaskPlan(ctx);
    const avoidPig = plan.tasks.find((task) => task.kind === 'AVOID_PIG');
    expect(avoidPig?.reason).toContain('窝猪');
    // With no big heart or long heart suit, avoiding East/West full red is
    // promoted above the pig task in the priority list.
    expect(plan.top?.kind).toBe('BREAK_OPP_FULL_RED');

    const pigEvaluation = evaluateCardWithTaskPlan(ctx, PIG, plan, false);
    expect(pigEvaluation.score).toBeLessThan(0);
    expect(pigEvaluation.reasons.join(' ')).toContain('窝猪');
    expect(pigEvaluation.reasons.join(' ')).toMatch(/己方收猪风险\d+%/);
  });

  it('does not shed the lit pig onto partner when opponents can duck', () => {
    /*
     * North lit ♠Q. South leads ♣7 and East follows ♣6, so North is void and
     * must discard. West is still to act but has no reason
     * to overtake and take the pig; it ducks, leaving partner South's ♣7 as the
     * winner. The old projection assumed West would beat ♣7 and sold the pig as
     * "缺门垫猪给敌方", which in fact gifted the lit pig to partner (-400 窝猪).
     */
    const ctx: PlayDecisionContext = {
      seat: 'N',
      hand: [
        PIG, C('♠', 7), C('♠', 11), C('♠', 14),
        C('♥', 5), C('♥', 11), C('♥', 6), C('♥', 9),
        C('♠', 2), C('♦', 2), C('♦', 4), C('♦', 10), C('♦', 13),
      ],
      legalCards: [
        PIG, C('♠', 7), C('♠', 11), C('♠', 14),
        C('♥', 5), C('♥', 11), C('♥', 6), C('♥', 9),
        C('♠', 2), C('♦', 2), C('♦', 4), C('♦', 10), C('♦', 13),
      ],
      currentTrick: [
        { seat: 'S', card: C('♣', 7) },
        { seat: 'E', card: C('♣', 6) },
      ],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      redDoubled: false,
      teamScores: { A: 0, B: 0 },
      totalPigHeads: { A: 0, B: 0 },
      wins: { A: 0, B: 0 },
      roundNumber: 1,
      dealNumber: 1,
      trickNumber: 1,
      firstLedSuitStatus: {
        '♠': 'NOT_LED',
        '♥': 'NOT_LED',
        '♦': 'NOT_LED',
        '♣': 'LED',
      },
      playedCards: [
        { seat: 'S', card: C('♣', 7) },
        { seat: 'E', card: C('♣', 6) },
      ],
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      leaderSeat: 'S',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 0 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 1 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    };
    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(PIG);
    expect(decision.reason).not.toContain('把猪垫给敌方');
    expect(decision.reason).toContain('避免自己得猪');
  });

  it('cashes the high heart as the last player to remove the later pig endplay', () => {
    const ctx = cashHighHeartContext();
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♥', 14));
    expect(decision.reason).toContain('兑现♥A');
    expect(decision.reason).toContain('避免末家被逼收猪');
  });

  it('does not cash the lit ♥A when an opponent owns the unplayed pig', () => {
    /*
     * 1_1_1 trick 2: West already took four hearts, so North cannot collect
     * all red any more. East lit the pig; North does not need to remove ♥A to
     * dodge a partner pig discard. Cashing ♥A would overtake South's winning
     * ♥6 and drag a doubled ♥A plus ♥6 into North's own pile.
     *
     * South also lit an unplayed transformer, so P-20 must not default to
     * "let partner keep the trick": keeping South's pile clean for the
     * transformer matters more than ducking one small heart. North overtakes
     * with the smallest winning heart (♥7), leaves the doubled ♥A in hand,
     * and concentrates the heart negatives on the non-transformer side.
     */
    const ctx = opponentLitPigHeartContext();
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♥', 7));
    expect(decision.card).not.toBe(C('♥', 14));
    expect(decision.reason).not.toContain('避免末家被逼收猪');
    expect(decision.reason).toContain('己方不收红心负分');
  });
});
