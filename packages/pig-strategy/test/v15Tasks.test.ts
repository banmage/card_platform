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
import { choosePlayV15 } from '../src/v15/play';
import { buildTaskPlan, formatTaskPlan } from '../src/v15/tasks';

const C = encodeCard;
const HEARTS = Array.from({ length: 13 }, (_, index) => C('♥', index + 2));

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
    revealedLights: [],
    ...overrides,
  };
}

describe('V1.5 task planner', () => {
  it('ranks breaking an opponent full-red above ordinary avoidance', () => {
    const plan = buildTaskPlan(context({
      seat: 'W',
      hand: [C('♥', 14), C('♥', 2)],
      legalCards: [C('♥', 14), C('♥', 2)],
      capturedCards: { S: [], E: [], N: [C('♥', 8), C('♥', 9)], W: [] },
      handCounts: { S: 3, E: 3, N: 3, W: 2 },
      trickNumber: 4,
    }));
    const top = plan.top;
    expect(top?.kind).toBe('BREAK_OPP_FULL_RED');
    expect(top?.target).toBe('N');
    expect(plan.tasks.some((task) => task.kind === 'AVOID_PIG')).toBe(true);
    expect(top?.priority).toBeGreaterThan(
      plan.tasks.find((task) => task.kind === 'AVOID_PIG')?.priority ?? 0,
    );
  });

  it('wins a heart trick to break an opponent full-red instead of avoiding the negative', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 5) },
      { seat: 'E', card: C('♥', 3) },
      { seat: 'N', card: C('♥', 6) },
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [C('♥', 14), C('♥', 2)],
      legalCards: [C('♥', 14), C('♥', 2)],
      currentTrick: trick,
      capturedCards: { S: [], E: [], N: [C('♥', 8), C('♥', 9)], W: [] },
      handCounts: { S: 3, E: 3, N: 3, W: 2 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♥', 14));
    expect(decision.reason).toContain('破坏N家收全红');
  });

  it('drops the full-red task once another seat has captured a heart', () => {
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [C('♥', 14), C('♥', 2)],
      legalCards: [C('♥', 14), C('♥', 2)],
      currentTrick: [
        { seat: 'S', card: C('♥', 5) },
        { seat: 'E', card: C('♥', 3) },
        { seat: 'N', card: C('♥', 6) },
      ],
      capturedCards: { S: [C('♥', 10)], E: [], N: [C('♥', 8)], W: [] },
      handCounts: { S: 3, E: 3, N: 3, W: 2 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♥', 2));
    const plan = buildTaskPlan(context({
      seat: 'W',
      hand: [C('♥', 14), C('♥', 2)],
      legalCards: [C('♥', 14), C('♥', 2)],
      capturedCards: { S: [C('♥', 10)], E: [], N: [C('♥', 8)], W: [] },
      trickNumber: 4,
    }));
    expect(plan.tasks.some(
      (task) => task.kind === 'BREAK_OPP_FULL_RED' && task.target === 'N',
    )).toBe(false);
  });

  it('switches to breaking a slam after the opponent has completed full-red', () => {
    const plan = buildTaskPlan(context({
      seat: 'W',
      hand: [C('♠', 14), C('♠', 2)],
      legalCards: [C('♠', 14), C('♠', 2)],
      capturedCards: { S: [], E: [], N: [...HEARTS], W: [] },
      handCounts: { S: 3, E: 3, N: 3, W: 2 },
      trickNumber: 11,
    }));
    expect(plan.tasks.some(
      (task) => task.kind === 'BREAK_OPP_FULL_RED' && task.target === 'N',
    )).toBe(false);
    const slam = plan.tasks.find(
      (task) => task.kind === 'BREAK_OPP_SLAM' && task.target === 'N',
    );
    expect(slam).toBeDefined();
    expect(plan.top?.kind).toBe('BREAK_OPP_SLAM');
  });

  it('raises own full-red as a top task when hearts are already collected', () => {
    const plan = buildTaskPlan(context({
      seat: 'S',
      hand: [C('♥', 14), C('♥', 13), C('♠', 2)],
      legalCards: [C('♥', 14), C('♥', 13), C('♠', 2)],
      capturedCards: { S: [C('♥', 8), C('♥', 9)], E: [], N: [], W: [] },
      handCounts: { S: 3, E: 3, N: 3, W: 3 },
      trickNumber: 4,
    }));
    expect(plan.top?.kind).toBe('OWN_FULL_RED');
    expect(plan.top?.target).toBe('S');
    expect(formatTaskPlan(plan)).toContain('收全红');
  });

  it('opens a diamond to show DA when partner lit the sheep', () => {
    const hand = [C('♦', 14), C('♦', 8), C('♠', 5), C('♥', 6), C('♣', 7)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [C('♦', 8), C('♠', 5), C('♥', 6), C('♣', 7)],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).toContain('同伴亮羊');
  });

  it('plays only diamonds when partner lit the sheep and it holds exactly DKQ', () => {
    const hand = [C('♦', 13), C('♦', 12), C('♠', 5), C('♥', 6)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).toContain('♦KQ');
  });

  it('opens the longest middle suit when partner lit the pig', () => {
    const hand = [C('♠', 5), C('♥', 8), C('♥', 7), C('♥', 6), C('♦', 3), C('♣', 9), C('♣', 6)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).toBe('♥');
    expect(decision.reason).toContain('同伴亮猪');
  });

  it('continues the short selling suit after the first lead', () => {
    const decision = choosePlayV15(context({
      seat: 'S',
      hand: [PIG, C('♦', 3), C('♣', 9), C('♥', 6)],
      legalCards: [PIG, C('♦', 3), C('♣', 9), C('♥', 6)],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'S', isAuto: false }],
      trickNumber: 2,
      handCounts: { S: 4, E: 4, N: 4, W: 4 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
      playedCards: [
        { seat: 'S', card: C('♦', 2) },
        { seat: 'E', card: C('♦', 7) },
        { seat: 'N', card: C('♦', 8) },
        { seat: 'W', card: C('♦', 9) },
      ],
    }));
    expect(decision.card).toBe(C('♦', 3));
    expect(decision.reason).toContain('连续行动');
  });

  it('keeps a negative transformer with a negative opponent instead of stealing it', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: TRANSFORMER },
      { seat: 'E', card: C('♣', 5) },
      { seat: 'N', card: C('♣', 6) },
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [C('♣', 14), C('♣', 2)],
      legalCards: [C('♣', 14), C('♣', 2)],
      currentTrick: trick,
      capturedCards: {
        S: [C('♥', 13), C('♥', 12), C('♥', 11)],
        E: [],
        N: [],
        W: [],
      },
      handCounts: { S: 3, E: 3, N: 3, W: 2 },
      trickNumber: 6,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♣', 2));
    expect(decision.reason).toContain('变压器');
  });

  it('marks a resolved pig task instead of keeping it active', () => {
    const plan = buildTaskPlan(context({
      seat: 'S',
      hand: [C('♠', 5)],
      legalCards: [C('♠', 5)],
      capturedCards: { S: [], E: [PIG, HEART_A], N: [], W: [] },
      trickNumber: 5,
    }));
    expect(plan.tasks.some((task) => task.kind === 'AVOID_PIG')).toBe(false);
    expect(plan.resolved.some(
      (task) => task.kind === 'AVOID_PIG' && task.status === 'SATISFIED',
    )).toBe(true);
  });
});
