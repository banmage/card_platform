import { describe, expect, it } from 'vitest';
import {
  PIG,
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
 * First six tricks of `gongzhu-1_1_4.json`. North lit ♠Q with five spades and
 * is on turn at trick 7 holding ♠Q ♠7 ♠A ♠2 plus hearts. South leads ♠10 and
 * East discards ♥J, so only West (holding ♠9) is still to act.
 *
 * The old core projected West as the winner of the ♠Q dump and treated it as
 * certain, scoring the lit pig as if it were safely sold. But the public split
 * is actually N 46.2% / W 53.8%: playing ♠Q self-captures the lit pig in the
 * 46.2% branch, and because North started with five spades that capture is a
 * 窝猪 (-400), not the usual -200. The engine must keep the pig and play a low
 * spade instead, letting partner South win and collect the hearts.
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
 * First four tricks of `gongzhu-1_1_3.json` (South lit ♠Q). At trick 5 West
 * leads ♥6, South plays ♥10 and East ♥5, leaving North last with ♥3 ♥8 ♥A.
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

describe('V1.5 endgame pig avoidance', () => {
  it('keeps the lit pig instead of self-capturing a 窝猪 on a 46% projection', () => {
    const ctx = context();
    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(PIG);
    expect(cardSuit(decision.card)).toBe('♠');
    expect(cardRank(decision.card)).toBeLessThan(10);
  });

  it('prices the lit-pig self-capture as a 窝猪 risk in the task plan', () => {
    const ctx = context();
    const plan = buildTaskPlan(ctx);
    expect(plan.top?.kind).toBe('AVOID_PIG');
    expect(plan.top?.reason).toContain('窝猪');

    const pigEvaluation = evaluateCardWithTaskPlan(ctx, PIG, plan, false);
    expect(pigEvaluation.score).toBeLessThan(0);
    expect(pigEvaluation.reasons.join(' ')).toContain('窝猪');
    expect(pigEvaluation.reasons.join(' ')).toContain('46%');
  });

  it('cashes the high heart as the last player to remove the later pig endplay', () => {
    const ctx = cashHighHeartContext();
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♥', 14));
    expect(decision.reason).toContain('兑现♥A');
    expect(decision.reason).toContain('避免末家被逼收猪');
  });
});
