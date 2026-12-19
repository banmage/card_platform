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
import { partnerShortSuitProfile } from '../src/v15/evaluate';
import { evaluateCardWithTaskPlan, ownLitPigExitRoute } from '../src/v15/planner';
import { applyLookahead, buildCandidates, choosePlayV15 } from '../src/v15/play';
import { evaluateLightingPosture } from '../src/v15/posture';
import { buildTaskPlan, formatTaskPlan, isOwnSellTaskKind } from '../src/v15/tasks';

const C = encodeCard;
const HEARTS = Array.from({ length: 13 }, (_, index) => C('♥', index + 2));

function played(cards: readonly (readonly [Seat, CardCode])[]): TrickPlay[] {
  return cards.map(([seat, card]) => ({ seat, card }));
}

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
  it('lists each lit own good as its own concrete ordered sell task', () => {
    const goods = [PIG, HEART_A, SHEEP, TRANSFORMER];
    const hand = [...goods, C('♣', 2), C('♣', 3), C('♣', 4)];
    const plan = buildTaskPlan(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: goods,
      revealedLights: goods.map((card) => ({ card, seat: 'S' as const, isAuto: false })),
      handCounts: { S: 7, E: 15, N: 15, W: 15 },
    }));
    const sellTasks = plan.tasks.filter((task) => isOwnSellTaskKind(task.kind));
    expect(sellTasks.map((task) => task.reason).sort()).toEqual([
      '卖出高红：♥A',
      '卖出高变：♣10',
      '卖出高羊：♦J',
    ].sort());
    expect(new Set(sellTasks.map((task) => task.id)).size).toBe(3);
    // The lit pig is covered by AVOID_PIG (avoid the high pig / 窝猪), not a
    // duplicate sell task.
    expect(plan.tasks.filter((task) => task.kind === 'AVOID_PIG')).toHaveLength(1);
    expect(plan.tasks.find((task) => task.kind === 'AVOID_PIG')?.reason).toContain('高猪');
    expect(sellTasks.some((task) => task.reason.includes('♠Q'))).toBe(false);
    for (let index = 1; index < plan.tasks.length; index += 1) {
      expect(plan.tasks[index - 1]!.priority).toBeGreaterThanOrEqual(
        plan.tasks[index]!.priority,
      );
    }
  });

  it('downgrades AVOID_PIG and promotes the lit sheep when sheep value dominates an unlit pig', () => {
    const hand = [PIG, C('♠', 5), C('♠', 2), C('♥', 7), C('♣', 4)];
    const base = buildTaskPlan(context({
      seat: 'S',
      hand,
      legalCards: hand,
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      trickNumber: 4,
    }));
    expect(base.keyCards.sheepDominatesUnlitPig).toBe(false);
    const baseAvoid = base.tasks.find((task) => task.kind === 'AVOID_PIG');
    expect(baseAvoid?.dynamicReason).toBeUndefined();
    expect(baseAvoid?.priority).toBeGreaterThan(0);

    const sheepLit = buildTaskPlan(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      trickNumber: 4,
    }));
    expect(sheepLit.keyCards.sheepDominatesUnlitPig).toBe(true);
    expect(sheepLit.keyCards.sheepPigJointNetValue).toBe(100);
    const avoidPig = sheepLit.tasks.find((task) => task.kind === 'AVOID_PIG');
    expect(avoidPig?.priority).toBe(Math.round((baseAvoid?.priority ?? 0) * 0.55));
    expect(avoidPig?.dynamicReason).toContain('亮羊价值高于未亮猪');
    expect(avoidPig?.priority).toBeLessThan(baseAvoid?.priority ?? 0);
    const captureSheep = sheepLit.tasks.find((task) => task.kind === 'CAPTURE_OPP_SHEEP');
    expect(captureSheep?.reason).toContain('亮羊价值高于未亮猪');
    expect(captureSheep?.priority).toBeGreaterThan(avoidPig?.priority ?? 0);
  });

  it('prices a lit sheep and unlit pig in the same trick as net +100 and allows leading the pig for the sheep', () => {
    const shared = {
      seat: 'S' as const,
      hand: [PIG, C('♥', 4), C('♣', 3)],
      legalCards: [PIG, C('♥', 4), C('♣', 3)],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E' as const, isAuto: false }],
      handCounts: { S: 3, E: 3, N: 3, W: 3 },
      trickNumber: 4,
      firstLedSuitStatus: {
        '♠': 'LED' as const,
        '♥': 'LED' as const,
        '♦': 'LED' as const,
        '♣': 'LED' as const,
      },
    };
    const leadingPlan = buildTaskPlan(context(shared));
    const leadingPig = evaluateCardWithTaskPlan(
      context(shared),
      PIG,
      leadingPlan,
      true,
    );
    expect(leadingPig.score).toBe(30);
    expect(leadingPig.reasons.join(' ')).toContain('可用猪领羊');
    expect(leadingPig.reasons.join(' ')).toContain('净价值+100');

    const trickContext = context({
      ...shared,
      currentTrick: [
        { seat: 'E', card: SHEEP },
        { seat: 'N', card: C('♦', 14) },
        { seat: 'W', card: C('♦', 4) },
      ],
      legalCards: [PIG, C('♥', 4)],
    });
    const trickPlan = buildTaskPlan(trickContext);
    const jointPig = evaluateCardWithTaskPlan(trickContext, PIG, trickPlan, false);
    expect(jointPig.score).toBeGreaterThan(0);
    expect(jointPig.reasons.join(' ')).toContain('亮羊与未亮猪同墩按净价值计分');
    expect(jointPig.reasons.join(' ')).toContain('净+100');
  });

  it('makes avoiding East/West full red the top task when we have no big heart or long heart suit', () => {
    const hand = [C('♠', 14), C('♦', 3), C('♣', 5), C('♥', 8), C('♥', 3)];
    const plan = buildTaskPlan(context({
      seat: 'S',
      hand,
      legalCards: hand,
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
    }));
    const fullRedTasks = plan.tasks.filter((task) => task.kind === 'BREAK_OPP_FULL_RED');
    expect(fullRedTasks.map((task) => task.target).sort()).toEqual(['E', 'W']);
    expect(fullRedTasks.every((task) => task.reason.includes('避免') && task.reason.includes('收全红'))).toBe(true);
    expect(plan.top?.kind).toBe('BREAK_OPP_FULL_RED');
    expect(plan.top?.priority).toBeGreaterThan(
      plan.tasks.find((task) => task.kind === 'AVOID_PIG')?.priority ?? 0,
    );
  });

  it('downgrades opponent full-red tasks when our hand has a big heart or 4 hearts with ♥J', () => {
    const capturedCards = {
      S: [],
      E: [],
      N: [C('♥', 8), C('♥', 9)],
      W: [],
    };
    const build = (hand: readonly CardCode[]) => buildTaskPlan(context({
      seat: 'W',
      hand,
      legalCards: hand,
      capturedCards,
      handCounts: { S: 4, E: 4, N: 4, W: hand.length },
      trickNumber: 4,
    })).tasks.find((task) => task.kind === 'BREAK_OPP_FULL_RED' && task.target === 'N');

    const noStopper = build([C('♥', 10), C('♥', 7), C('♥', 2), C('♠', 5)]);
    const bigHeart = build([C('♥', 13), C('♥', 2), C('♠', 5)]);
    const longSuit = build([C('♥', 11), C('♥', 10), C('♥', 7), C('♥', 2)]);
    expect(noStopper).toBeDefined();
    expect(bigHeart).toBeDefined();
    expect(longSuit).toBeDefined();
    expect(noStopper!.reason).toContain('无大♥/长套阻挡');
    expect(bigHeart!.reason).not.toContain('无大♥/长套阻挡');
    expect(longSuit!.reason).not.toContain('无大♥/长套阻挡');
    expect(noStopper!.priority).toBeGreaterThan(bigHeart!.priority);
    expect(noStopper!.priority).toBeGreaterThan(longSuit!.priority);
  });

  it('ranks breaking an opponent full-red above ordinary avoidance', () => {
    const plan = buildTaskPlan(context({
      seat: 'W',
      hand: [C('♥', 13), C('♥', 2)],
      legalCards: [C('♥', 13), C('♥', 2)],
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

  it('keeps an opponent full-red live when our high hearts are the cover, not a blocker', () => {
    /*
     * 北家亮♥A、西家持♥Q/♥J 时：旧逻辑把“我方有高红桃”当成对方全红
     * “不可信”的证明，直接不生成 BREAK_OPP_FULL_RED，西家于是用♥4 让过
     * ♥10，北家连拔♥A/♥K 收全红。对敌方全红来说，高红桃是唯一的盖牌
     * 资源，不能用来否定威胁。
     */
    const plan = buildTaskPlan(context({
      seat: 'W',
      hand: [C('♥', 12), C('♥', 11), C('♥', 4), C('♠', 6)],
      legalCards: [C('♥', 12), C('♥', 11), C('♥', 4)],
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'N', isAuto: false }],
      handCounts: { S: 10, E: 10, N: 10, W: 4 },
      trickNumber: 4,
    }));
    const breakTask = plan.tasks.find(
      (task) => task.kind === 'BREAK_OPP_FULL_RED' && task.target === 'N',
    );
    expect(breakTask).toBeDefined();
    expect(plan.top?.kind).toBe('BREAK_OPP_FULL_RED');
  });

  it('wins a heart trick to break an opponent full-red instead of avoiding the negative', () => {
    /*
     * West does not hold ♥A (that card is already in North's pile), so this is
     * a genuine "win now or North keeps collecting" spot. North has eight
     * hearts; ducking lets the ♥10 trick become eleven.
     */
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 5) },
      { seat: 'E', card: C('♥', 3) },
      { seat: 'N', card: C('♥', 10) },
    ];
    const northHearts = [
      C('♥', 14), C('♥', 12), C('♥', 11), C('♥', 9),
      C('♥', 8), C('♥', 7), C('♥', 6), C('♥', 4),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [C('♥', 13), C('♥', 2)],
      legalCards: [C('♥', 13), C('♥', 2)],
      currentTrick: trick,
      capturedCards: { S: [], E: [], N: northHearts, W: [] },
      handCounts: { S: 3, E: 3, N: 3, W: 2 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♥', 13));
    expect(decision.reason).toContain('破坏N家收全红');
  });

  it('treats our own ♥A as a hard block instead of cashing it to break a distant full red', () => {
    /*
     * The acting seat lit ♥A and still holds it; the target has captured four
     * hearts. Cashing ♥A would eat -180 while ♥A already makes the target's
     * full red impossible. Duck with ♥8 and keep the blocker.
     */
    const trick: readonly TrickPlay[] = [
      { seat: 'W', card: C('♥', 4) },
      { seat: 'S', card: C('♥', 9) },
    ];
    const hand = [
      HEART_A, C('♥', 3), C('♦', 4), C('♥', 8), C('♦', 11), C('♠', 2), C('♥', 2),
    ];
    const base = context({
      seat: 'E',
      hand,
      legalCards: [HEART_A, C('♥', 3), C('♥', 8), C('♥', 2)],
      currentTrick: trick,
      capturedCards: {
        S: [],
        E: [],
        N: [C('♥', 7), C('♥', 10), C('♥', 11), C('♥', 6)],
        W: [],
      },
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'E', isAuto: false }],
      trickNumber: 7,
      handCounts: { S: 7, E: 7, N: 7, W: 7 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'W',
    });
    const plan = buildTaskPlan(base);
    expect(plan.tasks.some(
      (task) => task.kind === 'BREAK_OPP_FULL_RED' && task.target === 'N',
    )).toBe(false);
    const resolved = plan.resolved.find(
      (task) => task.kind === 'BREAK_OPP_FULL_RED' && task.target === 'N',
    );
    expect(resolved?.status).toBe('IMPOSSIBLE');
    expect(resolved?.reason).toContain('♥A');
    const decision = choosePlayV15(base);
    expect(decision.card).not.toBe(HEART_A);
    expect(decision.card).toBe(C('♥', 8));
  });

  it('prefers a small spade waiting lead over cashing the opponents last club', () => {
    /*
     * Clubs have gone around once, so East and West each hold one club. Cashing
     * ♣J would void both opponents; East later used that void to dump ♥8 onto
     * South's ♣A. North holds the pig plus four spades, so a low spade is a
     * safe waiting move.
     */
    const firstTrick: readonly TrickPlay[] = [
      { seat: 'N', card: C('♣', 9) },
      { seat: 'W', card: C('♣', 7) },
      { seat: 'S', card: C('♣', 12) },
      { seat: 'E', card: C('♣', 4) },
    ];
    const secondTrick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 7) },
      { seat: 'E', card: C('♥', 10) },
      { seat: 'N', card: C('♥', 11) },
      { seat: 'W', card: C('♥', 6) },
    ];
    const hand = [
      C('♣', 11), C('♦', 7), C('♠', 12), C('♠', 4), C('♥', 12),
      C('♠', 3), C('♦', 3), C('♣', 2), C('♦', 13), C('♠', 9), C('♣', 13),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: {
        S: firstTrick.map(({ card }) => card),
        E: [],
        N: secondTrick.map(({ card }) => card),
        W: [],
      },
      playedCards: [...firstTrick, ...secondTrick],
      litCards: [TRANSFORMER, HEART_A],
      revealedLights: [
        { card: TRANSFORMER, seat: 'S', isAuto: false },
        { card: HEART_A, seat: 'E', isAuto: false },
      ],
      trickNumber: 3,
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'N',
    }));
    expect([C('♠', 4), C('♠', 3)]).toContain(decision.card);
    expect(decision.reason).toContain('等待');
  });

  it('prefers a small spade wait over a low diamond while the sheep is unresolved', () => {
    /*
     * North still holds ♦7/♦K and an unresolved sheep. The old lead score
     * picked ♦7 into South's ♦A; the new waiting small spade keeps the diamond
     * control and avoids spending partner's sheep-capture cards.
     */
    const firstTrick: readonly TrickPlay[] = [
      { seat: 'N', card: C('♣', 9) },
      { seat: 'W', card: C('♣', 7) },
      { seat: 'S', card: C('♣', 12) },
      { seat: 'E', card: C('♣', 4) },
    ];
    const secondTrick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 7) },
      { seat: 'E', card: C('♥', 10) },
      { seat: 'N', card: C('♥', 11) },
      { seat: 'W', card: C('♥', 6) },
    ];
    const thirdTrick: readonly TrickPlay[] = [
      { seat: 'N', card: C('♣', 11) },
      { seat: 'W', card: C('♣', 8) },
      { seat: 'S', card: C('♣', 5) },
      { seat: 'E', card: C('♣', 6) },
    ];
    const hand = [
      C('♦', 7), C('♠', 12), C('♠', 4), C('♥', 12), C('♠', 3),
      C('♦', 3), C('♣', 2), C('♦', 13), C('♠', 9), C('♣', 13),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: {
        S: firstTrick.map(({ card }) => card),
        E: [],
        N: [...secondTrick, ...thirdTrick].map(({ card }) => card),
        W: [],
      },
      playedCards: [...firstTrick, ...secondTrick, ...thirdTrick],
      litCards: [TRANSFORMER, HEART_A],
      revealedLights: [
        { card: TRANSFORMER, seat: 'S', isAuto: false },
        { card: HEART_A, seat: 'E', isAuto: false },
      ],
      trickNumber: 4,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'N',
    }));
    expect([C('♠', 4), C('♠', 3)]).toContain(decision.card);
    expect(decision.reason).toContain('等待');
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

  it('feeds the highest heart to a partner who is collecting all red', () => {
    /*
     * South already holds four hearts and overtakes West's ♥K with the lit
     * ♥A, making the full-red plan
     * public. North still holds ♥8 and ♥Q. Feeding ♥8 strands ♥Q and slows the
     * plan down, so North must hand over the highest heart immediately.
     */
    const trick: readonly TrickPlay[] = [
      { seat: 'W', card: C('♥', 13) },
      { seat: 'S', card: C('♥', 14) },
      { seat: 'E', card: C('♥', 7) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [C('♥', 8), C('♥', 12), C('♠', 8), C('♦', 5)],
      legalCards: [C('♥', 8), C('♥', 12)],
      currentTrick: trick,
      capturedCards: {
        S: [C('♥', 2), C('♥', 3), C('♥', 5), C('♥', 9)],
        E: [],
        N: [],
        W: [],
      },
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♥', 12));
    expect(decision.reason).toContain('最高红桃');
  });

  it('suppresses a partner full-red when our own high hearts block it', () => {
    /*
     * Partner South has captured only ♥J and low hearts, while North still
     * holds ♥Q/♥10. South cannot beat those, so "help partner collect all red"
     * must not become a top task just because South happens to hold four
     * hearts.
     */
    const plan = buildTaskPlan(context({
      seat: 'N',
      hand: [C('♥', 12), C('♥', 10), C('♠', 8), C('♦', 5)],
      legalCards: [C('♥', 12), C('♥', 10), C('♠', 8), C('♦', 5)],
      capturedCards: {
        S: [C('♥', 11), C('♥', 9), C('♥', 5), C('♥', 3), C('♥', 2)],
        E: [],
        N: [],
        W: [],
      },
      handCounts: { S: 8, E: 9, N: 4, W: 9 },
      trickNumber: 6,
    }));
    expect(plan.tasks.some(
      (task) => task.kind === 'HELP_PARTNER_FULL_RED',
    )).toBe(false);
    const resolved = plan.resolved.find(
      (task) => task.kind === 'HELP_PARTNER_FULL_RED',
    );
    expect(resolved?.status).toBe('IMPOSSIBLE');
    expect(resolved?.reason).toContain('概率极低');
  });

  it('keeps hearts when a partner has already captured most of the suit', () => {
    /*
     * South has won two heart tricks and captured seven hearts; North holds
     * the other five. The old
     * `blockedByOwnHearts` guard treated North's ♥A/♥J/♥10 as proof that the
     * partner full-red was impossible, so North sold its lit ♥A to East and
     * destroyed the all-red. With most remaining hearts in our own hand they
     * are feedable: discard ♠A now, then shed every heart onto South's spade
     * tricks.
     */
    const completed: readonly TrickPlay[] = [
      { seat: 'S', card: C('♣', 6) },
      { seat: 'E', card: C('♣', 9) },
      { seat: 'N', card: C('♣', 5) },
      { seat: 'W', card: C('♣', 7) },
      { seat: 'E', card: C('♥', 2) },
      { seat: 'N', card: C('♥', 7) },
      { seat: 'W', card: C('♥', 6) },
      { seat: 'S', card: C('♥', 9) },
      { seat: 'S', card: C('♠', 7) },
      { seat: 'E', card: C('♠', 5) },
      { seat: 'N', card: C('♠', 8) },
      { seat: 'W', card: C('♠', 6) },
      { seat: 'N', card: C('♥', 8) },
      { seat: 'W', card: C('♥', 4) },
      { seat: 'S', card: C('♥', 12) },
      { seat: 'E', card: TRANSFORMER },
      { seat: 'S', card: C('♠', 9) },
      { seat: 'E', card: C('♦', 3) },
      { seat: 'N', card: C('♠', 2) },
      { seat: 'W', card: C('♠', 13) },
    ];
    const currentTrick: readonly TrickPlay[] = [
      { seat: 'W', card: C('♣', 4) },
      { seat: 'S', card: C('♣', 3) },
      { seat: 'E', card: C('♣', 8) },
    ];
    const base = {
      seat: 'N' as const,
      hand: [
        HEART_A, C('♦', 4), C('♦', 12), C('♥', 3),
        C('♠', 14), C('♥', 5), C('♥', 10), C('♥', 11),
      ],
      legalCards: [
        HEART_A, C('♦', 4), C('♦', 12), C('♥', 3),
        C('♠', 14), C('♥', 5), C('♥', 10), C('♥', 11),
      ],
      currentTrick,
      capturedCards: {
        S: [C('♥', 2), C('♥', 7), C('♥', 6), C('♥', 9),
          C('♥', 8), C('♥', 4), C('♥', 12), TRANSFORMER],
        E: [C('♣', 6), C('♣', 9), C('♣', 5), C('♣', 7)],
        N: [C('♠', 7), C('♠', 5), C('♠', 8), C('♠', 6)],
        W: [C('♠', 9), C('♦', 3), C('♠', 2), C('♠', 13)],
      },
      litCards: [PIG, TRANSFORMER, HEART_A, SHEEP],
      redDoubled: true,
      teamScores: { A: -680, B: -290 },
      dealNumber: 5,
      trickNumber: 6,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards: completed,
      handCounts: { S: 7, E: 7, N: 8, W: 7 },
      leaderSeat: 'W' as const,
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: TRANSFORMER, seat: 'E', isAuto: false },
        { card: HEART_A, seat: 'N', isAuto: false },
        { card: SHEEP, seat: 'S', isAuto: true },
      ],
    } satisfies Partial<PlayDecisionContext> & {
      seat: Seat;
      hand: readonly CardCode[];
      legalCards: readonly CardCode[];
    };
    const plan = buildTaskPlan(context(base));
    expect(plan.top?.kind).toBe('HELP_PARTNER_FULL_RED');
    expect(plan.top?.reason).toContain('已收7张红桃');

    const decision = choosePlayV15(context(base));
    expect(decision.card).toBe(C('♠', 14));
    expect(decision.reason).toContain('配合同伴S收全红');
  });

  it('cashes short-suit controls before switching to the pig exit', () => {
    /*
     * North holds the pig in six spades, plus ♣AK and ♦A8 in two-card suits.
     * After South leads a club, North must keep cashing the short-suit control
     * (♣K/♣A) rather than switching to ♦8, so both minors are emptied and the
     * pig can be discarded later.
     */
    const hand = [
      C('♣', 13), C('♣', 14),
      C('♦', 14), C('♦', 8),
      C('♠', 13), PIG, C('♠', 9), C('♠', 8), C('♠', 6), C('♠', 3),
      C('♥', 12), C('♥', 10), C('♥', 2),
    ];
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♣', 7) },
      { seat: 'E', card: C('♣', 9) },
    ];
    const plan = buildTaskPlan(context({
      seat: 'N',
      hand,
      legalCards: [C('♣', 13), C('♣', 14)],
      currentTrick: trick,
      trickNumber: 1,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect(plan.top?.kind).toBe('CLEAR_PIG_EXIT');
    expect(plan.top?.reason).toContain('先清短套');

    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♣', 13), C('♣', 14)],
      currentTrick: trick,
      trickNumber: 1,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect([C('♣', 13), C('♣', 14)]).toContain(decision.card);
    expect(decision.reason).toContain('先清短套');
  });

  it('dumps the pig onto an opponent once both short minors are void', () => {
    const hand = [
      PIG, C('♠', 13), C('♠', 9), C('♠', 8), C('♠', 6), C('♠', 3),
      C('♥', 12), C('♥', 10), C('♥', 2),
    ];
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♣', 7) },
      { seat: 'E', card: C('♣', 9) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: trick,
      trickNumber: 9,
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(PIG);
    expect(decision.reason).toContain('直接把猪垫给敌方');
  });

  it('leads the lowest card into a partner void so the lit pig can be sold', () => {
    /*
     * Partner North lit the pig and has publicly shown a club void. South must
     * lead the lowest club, not the middle club, so an opponent wins the trick
     * and North can shed the pig onto it.
     */
    const hand = [C('♣', 2), C('♣', 9), C('♦', 3), C('♠', 4), C('♥', 5)];
    const completed: readonly TrickPlay[] = [
      { seat: 'E', card: C('♣', 7) },
      { seat: 'N', card: C('♥', 2) },
      { seat: 'W', card: C('♣', 8) },
      { seat: 'S', card: C('♣', 3) },
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      playedCards: completed,
      capturedCards: { S: [...completed.map(({ card }) => card)], E: [], N: [], W: [] },
      trickNumber: 2,
      handCounts: { S: 5, E: 9, N: 9, W: 9 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♣', 2));
    expect(decision.reason).toContain('缺门垫猪');
  });

  it('sells the pig when partner leads the lowest heart into our void', () => {
    /*
     * South leads ♥3 (the smallest remaining heart) into North's heart void.
     * West is still to act
     * and holds four of the five unseen hearts (North is void, East discarded
     * ♠4). The old core treated South as the final winner because it only
     * looked at the partial trick, so it scored ♠Q as "our side captures the
     * pig" and discarded ♠J (the sheep) instead. The projected winner must be
     * West, making ♠Q the clear dump.
     */
    const hand = [C('♦', 11), C('♣', 2), C('♦', 14), C('♣', 8), C('♠', 2), C('♠', 3), PIG];
    const completed: readonly TrickPlay[] = [
      { seat: 'E', card: C('♠', 9) }, { seat: 'N', card: C('♠', 10) },
      { seat: 'W', card: C('♠', 8) }, { seat: 'S', card: C('♠', 13) },
      { seat: 'S', card: C('♠', 6) }, { seat: 'E', card: C('♠', 7) },
      { seat: 'N', card: C('♠', 5) }, { seat: 'W', card: C('♠', 11) },
      { seat: 'W', card: C('♥', 2) }, { seat: 'S', card: C('♥', 6) },
      { seat: 'E', card: C('♥', 4) }, { seat: 'N', card: C('♥', 7) },
      { seat: 'N', card: C('♥', 13) }, { seat: 'W', card: C('♥', 12) },
      { seat: 'S', card: C('♥', 10) }, { seat: 'E', card: C('♥', 14) },
      { seat: 'E', card: C('♣', 12) }, { seat: 'N', card: C('♣', 14) },
      { seat: 'W', card: C('♣', 6) }, { seat: 'S', card: C('♣', 7) },
      { seat: 'N', card: C('♣', 9) }, { seat: 'W', card: C('♣', 4) },
      { seat: 'S', card: C('♣', 10) }, { seat: 'E', card: C('♣', 5) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♥', 3) },
        { seat: 'E', card: C('♠', 4) },
      ],
      playedCards: completed,
      capturedCards: {
        N: [C('♥', 2), C('♥', 6), C('♥', 4), C('♥', 7),
          C('♣', 12), C('♣', 14), C('♣', 6), C('♣', 7)],
        S: [C('♠', 9), C('♠', 10), C('♠', 8), C('♠', 13),
          C('♣', 9), C('♣', 4), C('♣', 10), C('♣', 5)],
        E: [C('♥', 13), C('♥', 12), C('♥', 10), C('♥', 14)],
        W: [C('♠', 6), C('♠', 7), C('♠', 5), C('♠', 11)],
      },
      trickNumber: 7,
      handCounts: { S: 6, E: 6, N: 7, W: 7 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      roundNumber: 2,
      dealNumber: 2,
      teamScores: { A: -20, B: -210 },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(PIG);
    expect(decision.reason).toContain('把猪垫给敌方');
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

  it('raises own full-red as a top task when the hand can still sweep the hearts', () => {
    const plan = buildTaskPlan(context({
      seat: 'S',
      hand: [C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♥', 10), C('♠', 2)],
      legalCards: [C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♥', 10), C('♠', 2)],
      capturedCards: { S: [C('♥', 8), C('♥', 9)], E: [], N: [], W: [] },
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
      trickNumber: 4,
    }));
    expect(plan.top?.kind).toBe('OWN_FULL_RED');
    expect(plan.top?.target).toBe('S');
    expect(formatTaskPlan(plan)).toContain('收全红');
  });

  it('does not rank ♥A/K/8/5/4 as a high-probability own full-red', () => {
    /*
     * 1_1_3 第1墩：东家亮♥A，持♥A/K/8/5/4。A/K 之外的三张都是 8 以下，
     * 对手可以把 Q/J/T/9 留到后面抓 8/5/4。旧概率只数 A/K 控制张和亮红，
     * 给了 25%，把“先试探”变成“立即拔A/K”。这里仍保留全红任务供探路，
     * 但不能压过卖出亮货等更实在的任务。
     */
    const plan = buildTaskPlan(context({
      seat: 'E',
      hand: [
        C('♥', 13), C('♥', 14), C('♥', 4), C('♣', 10), C('♦', 11),
        C('♠', 10), C('♠', 11), C('♦', 10), C('♦', 6), C('♥', 5),
        C('♦', 12), C('♥', 8), C('♠', 14),
      ],
      legalCards: [
        C('♥', 13), C('♥', 14), C('♥', 4), C('♣', 10), C('♦', 11),
        C('♠', 10), C('♠', 11), C('♦', 10), C('♦', 6), C('♥', 5),
        C('♦', 12), C('♥', 8), C('♠', 14),
      ],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [C('♥', 14), TRANSFORMER],
      revealedLights: [
        { card: C('♥', 14), seat: 'E', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      redDoubled: true,
      teamScores: { A: -180, B: -560 },
      dealNumber: 3,
      trickNumber: 1,
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      leaderSeat: 'E',
    }));
    const ownFullRed = plan.tasks.find(
      (task) => task.kind === 'OWN_FULL_RED',
    );
    expect(ownFullRed).toBeDefined();
    expect(plan.top?.kind).not.toBe('OWN_FULL_RED');
    expect(plan.top?.priority ?? 0).toBeGreaterThan(ownFullRed?.priority ?? 0);
  });

  it('drops own full-red once the hand can no longer win the remaining hearts', () => {
    /*
     * 北家已收 ♥A/♥7/♥6/♥4，手里只剩 ♥8/♥2，未现红桃还有
     * ♥K/♥Q/♥J/♥10/♥9/♥5/♥3。♥8 压不住任何一张，全红永远收不齐；旧逻辑只看
     * “已收 4 张红桃”就把它当成活计划，于是北家留着大牌、最后用 ♠K 收下亮猪。
     */
    const plan = buildTaskPlan(context({
      seat: 'N',
      hand: [C('♠', 13), C('♦', 10), C('♥', 8), C('♣', 11), C('♠', 10),
        C('♦', 9), C('♠', 2), C('♦', 2), C('♥', 2), C('♦', 12)],
      legalCards: [C('♠', 13), C('♦', 10), C('♥', 8), C('♣', 11), C('♠', 10),
        C('♦', 9), C('♠', 2), C('♦', 2), C('♥', 2), C('♦', 12)],
      capturedCards: {
        S: [C('♣', 12), C('♣', 6), C('♣', 4), C('♣', 7)],
        E: [],
        N: [C('♥', 14), C('♥', 7), C('♥', 6), C('♥', 4)],
        W: [C('♠', 7), C('♠', 6), C('♠', 4), C('♠', 11)],
      },
      playedCards: [
        { seat: 'W', card: C('♣', 6) }, { seat: 'S', card: C('♣', 12) },
        { seat: 'E', card: C('♣', 4) }, { seat: 'N', card: C('♣', 7) },
        { seat: 'S', card: C('♠', 7) }, { seat: 'E', card: C('♠', 6) },
        { seat: 'N', card: C('♠', 4) }, { seat: 'W', card: C('♠', 11) },
        { seat: 'W', card: C('♥', 4) }, { seat: 'S', card: C('♥', 7) },
        { seat: 'E', card: C('♥', 6) }, { seat: 'N', card: C('♥', 14) },
      ],
      litCards: [C('♣', 10), PIG],
      revealedLights: [
        { card: C('♣', 10), seat: 'S', isAuto: false },
        { card: PIG, seat: 'W', isAuto: false },
      ],
      teamScores: { A: -880, B: -200 },
      dealNumber: 3,
      trickNumber: 4,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'N',
    }));
    expect(plan.tasks.some((task) => task.kind === 'OWN_FULL_RED')).toBe(false);
    expect(plan.tasks.some((task) => task.kind === 'OWN_SLAM')).toBe(false);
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

  it('does not snatch a transformer from a negative opponent while a later opponent may win it', () => {
    /*
     * 1_1_3 第4墩：南家♣8 领出，东家♣10（变压器）已赢。东家此前收下
     * ♥K/A/Q/J/10/9/2 和亮猪♠Q，预计 −520；北家若用♣A 抢回，变压器就从
     * 负分敌方的×2 堆搬回自家零分堆，等于放弃一次巨大的放大。
     *
     * 公开投影里西家仍有 75% 可能用更大的梅花接过变压器（西家是零分），
     * 东家保住变压器的概率只有约 25%。旧逻辑只按“最可能的赢家是零分敌方”
     * 给出 −150，同时给♣A “己方独拿变压器为正”+130，完全忽略 25% 的负分
     * 分支。现在用概率加权后的期望值比较，北家应当跟小、让东家继续拿着。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♣', 14), C('♣', 9), C('♠', 7), C('♠', 4), C('♦', 8),
        C('♦', 2), C('♣', 3), C('♠', 2), C('♣', 4), C('♣', 2),
      ],
      legalCards: [
        C('♣', 14), C('♣', 9), C('♣', 3), C('♣', 4), C('♣', 2),
      ],
      currentTrick: [
        { seat: 'S', card: C('♣', 8) },
        { seat: 'E', card: TRANSFORMER },
      ],
      capturedCards: {
        S: [C('♥', 4), C('♠', 3), C('♠', 6), C('♥', 6)],
        E: [
          C('♥', 13), C('♥', 10), C('♥', 2), C('♥', 9),
          C('♥', 14), PIG, C('♥', 12), C('♥', 11),
        ],
        N: [],
        W: [],
      },
      litCards: [HEART_A, PIG],
      revealedLights: [
        { card: HEART_A, seat: 'E', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      redDoubled: true,
      teamScores: { A: -180, B: -560 },
      dealNumber: 3,
      trickNumber: 4,
      handCounts: { S: 9, E: 9, N: 10, W: 10 },
      leaderSeat: 'S',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [
        { seat: 'E', card: C('♥', 13) }, { seat: 'N', card: C('♥', 10) },
        { seat: 'W', card: C('♥', 2) }, { seat: 'S', card: C('♥', 9) },
        { seat: 'E', card: C('♥', 14) }, { seat: 'N', card: PIG },
        { seat: 'W', card: C('♥', 12) }, { seat: 'S', card: C('♥', 11) },
        { seat: 'E', card: C('♥', 4) }, { seat: 'N', card: C('♠', 3) },
        { seat: 'W', card: C('♠', 6) }, { seat: 'S', card: C('♥', 6) },
        { seat: 'S', card: C('♣', 8) }, { seat: 'E', card: TRANSFORMER },
      ],
    }));
    expect(decision.card).not.toBe(C('♣', 14));
    expect(cardSuit(decision.card)).toBe('♣');
    expect(decision.card).toBeLessThan(TRANSFORMER);
    expect(decision.reason).not.toContain('己方独拿变压器为正');
  });

  it('does not snatch a transformer from a negative opponent onto our positive pile', () => {
    /*
     * Mirror of the 1_1_3 solo case with one change: North has already
     * captured the sheep, so its pile is +100 instead of empty. The transformer
     * is still projected to double East's −520 pile about 25% of the time,
     * while stealing it with ♣A only doubles North's +100. The old
     * `before > 0` branch ignored that alternative and added
     * `TRANSFORMER_TEAM_POSITIVE` ("己方正分可收下变压器放大"), overriding the
     * base expectation that already preferred letting East keep it. The capture
     * bonus must not be applied when a negative opponent currently holds the
     * transformer; the expected values decide instead.
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♣', 14), C('♣', 9), C('♠', 7), C('♠', 4), C('♦', 8),
        C('♦', 2), C('♣', 3), C('♠', 2), C('♣', 4), C('♣', 2),
      ],
      legalCards: [
        C('♣', 14), C('♣', 9), C('♣', 3), C('♣', 4), C('♣', 2),
      ],
      currentTrick: [
        { seat: 'S', card: C('♣', 8) },
        { seat: 'E', card: TRANSFORMER },
      ],
      capturedCards: {
        S: [C('♥', 4), C('♠', 3), C('♠', 6), C('♥', 6)],
        E: [
          C('♥', 13), C('♥', 10), C('♥', 2), C('♥', 9),
          C('♥', 14), PIG, C('♥', 12), C('♥', 11),
        ],
        N: [SHEEP],
        W: [],
      },
      litCards: [HEART_A, PIG],
      revealedLights: [
        { card: HEART_A, seat: 'E', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      redDoubled: true,
      teamScores: { A: -180, B: -560 },
      dealNumber: 3,
      trickNumber: 4,
      handCounts: { S: 9, E: 9, N: 10, W: 10 },
      leaderSeat: 'S',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [
        { seat: 'E', card: C('♥', 13) }, { seat: 'N', card: C('♥', 10) },
        { seat: 'W', card: C('♥', 2) }, { seat: 'S', card: C('♥', 9) },
        { seat: 'E', card: C('♥', 14) }, { seat: 'N', card: PIG },
        { seat: 'W', card: C('♥', 12) }, { seat: 'S', card: C('♥', 11) },
        { seat: 'E', card: C('♥', 4) }, { seat: 'N', card: C('♠', 3) },
        { seat: 'W', card: C('♠', 6) }, { seat: 'S', card: C('♥', 6) },
        { seat: 'S', card: C('♣', 8) }, { seat: 'E', card: TRANSFORMER },
      ],
    }));
    expect(decision.card).not.toBe(C('♣', 14));
    expect(cardSuit(decision.card)).toBe('♣');
    expect(decision.card).toBeLessThan(TRANSFORMER);
    expect(decision.reason).not.toContain('己方正分可收下变压器放大');
  });

  it('leads a lit transformer into a negative opponent pile instead of treating it as a self-drop', () => {
    /*
     * Replays 1_3_9 trick 10: South lit ♣10 and has already played one club,
     * so the original suit is longer than three. The old hard self-drop gate
     * saw "leading" as "currently winning" and scored ♣10 at −500, even
     * though West still held ♣K/♣Q and both opponents' piles were negative.
     * Leading the lit transformer there is a donation: West wins and the ×4
     * multiplies its negative pile. The guard must only fire when the
     * transformer cannot be overtaken.
     */
    const ctx = context({
      seat: 'S',
      hand: [TRANSFORMER, C('♣', 6), C('♣', 4), C('♠', 13)],
      legalCards: [TRANSFORMER, C('♣', 6), C('♣', 4), C('♠', 13)],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      capturedCards: {
        S: [C('♥', 3), C('♥', 4)],
        E: [],
        N: [],
        W: [C('♥', 12), C('♥', 11), C('♥', 10)],
      },
      playedCards: [{ seat: 'S', card: C('♣', 7) }],
      handCounts: { S: 4, E: 4, N: 4, W: 4 },
      trickNumber: 10,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    const evaluation = evaluateCardWithTaskPlan(ctx, TRANSFORMER, plan, true);
    expect(evaluation.score).toBeGreaterThan(0);
    expect(evaluation.reasons.join('\n')).toContain('负分敌方收下');
    expect(choosePlayV15(ctx).card).toBe(TRANSFORMER);
  });

  it('keeps a partner full-red task when our own full-red is not credible', () => {
    /*
     * Replays 1_3_7 trick 1: West holds ♥K/♥4, cannot sweep the remaining
     * hearts, and East lit ♥A. `ownFullRed` is still status ACTIVE with
     * relevant=false, so the old `status !== 'ACTIVE'` gate dropped
     * HELP_PARTNER_FULL_RED entirely. West then cashed ♥K over East's ♥10.
     */
    const ctx = context({
      seat: 'W',
      hand: [
        C('♥', 13), C('♠', 10), C('♠', 7), C('♠', 9), C('♠', 11),
        C('♠', 14), C('♦', 10), C('♦', 8), C('♦', 14), C('♥', 4),
        C('♣', 4), C('♣', 6), TRANSFORMER,
      ],
      legalCards: [C('♥', 13), C('♥', 4)],
      currentTrick: [
        { seat: 'S', card: C('♥', 3) },
        { seat: 'E', card: C('♥', 10) },
        { seat: 'N', card: C('♥', 6) },
      ],
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'E', isAuto: false }],
      handCounts: { S: 12, E: 12, N: 12, W: 13 },
      trickNumber: 1,
    });
    const plan = buildTaskPlan(ctx);
    const help = plan.tasks.find((task) => task.kind === 'HELP_PARTNER_FULL_RED');
    expect(help?.status).toBe('ACTIVE');
    expect(help?.reason).toContain('促成/配合同伴E收全红');
    expect(choosePlayV15(ctx).card).toBe(C('♥', 4));
  });

  it('turns a dead partner full-red into an ordinary negative dump', () => {
    /*
     * Replays 1_2_4 trick 6: partner North captured four hearts, but West led
     * ♥K and North (last) cannot beat it because South holds ♥A. The old
     * planner kept HELP_PARTNER_FULL_RED alive and scored dumping ♥4 at −700
     * while overtaking with ♥A scored only −260, so the AI took the trick and
     * gave the hearts to our own side. Once a heart trick is projected with
     * zero chance for partner, the full-red task must be impossible and the
     * low heart is simply a negative dump to the opponent.
     */
    const ctx = context({
      seat: 'S',
      hand: [
        C('♥', 4), C('♦', 4), C('♠', 9), C('♦', 14),
        C('♦', 3), C('♠', 13), C('♥', 3), C('♥', 14),
      ],
      legalCards: [C('♥', 4), C('♥', 3), C('♥', 14)],
      currentTrick: [{ seat: 'W', card: C('♥', 13) }],
      capturedCards: {
        S: [
          C('♣', 6), C('♣', 11), C('♣', 3), C('♣', 9),
          C('♣', 8), C('♣', 12), C('♣', 14), C('♣', 7),
        ],
        E: [],
        N: [C('♥', 6), C('♥', 5), C('♥', 12), C('♥', 11)],
        W: [
          C('♠', 8), C('♠', 14), C('♠', 12), C('♠', 3),
          C('♣', 4), C('♠', 5), C('♣', 2), C('♣', 5),
        ],
      },
      teamScores: { A: -480, B: -120 },
      handCounts: { S: 8, E: 8, N: 8, W: 8 },
      trickNumber: 6,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    expect(plan.tasks.some((task) => task.kind === 'HELP_PARTNER_FULL_RED')).toBe(false);
    const lowHeart = evaluateCardWithTaskPlan(ctx, C('♥', 4), plan, false);
    const heartAce = evaluateCardWithTaskPlan(ctx, C('♥', 14), plan, false);
    expect(lowHeart.score).toBeGreaterThan(heartAce.score);
    expect([C('♥', 4), C('♥', 3)]).toContain(choosePlayV15(ctx).card);
  });

  it('does not cover a partner winning heart while their full red is live', () => {
    /*
     * Replays 2_1_5 trick 6: South already collected ♥5/♥Q and led ♥10 for
     * the second heart round. North holds ♥K/♥6/♥4/♥2 and West still has to
     * play. The public projection gives West a 60.6% chance to overtake ♥10
     * with one of the unseen hearts, so the old "heart to the other two
     * seats" penalty scored a low follow at −720 while covering with ♥K only
     * cost −220. North therefore cashed ♥K over partner's ♥10 and killed the
     * live full red. A low heart cannot change West's chance of overtaking;
     * only a heart that actually outranks partner's current winning card is
     * an overtake, and it must never look cheaper than following.
     */
    const ctx = context({
      seat: 'N',
      hand: [
        C('♥', 13), C('♦', 12), C('♦', 8), C('♥', 6),
        C('♥', 4), C('♥', 2), C('♠', 2), C('♠', 11),
      ],
      legalCards: [C('♥', 13), C('♥', 6), C('♥', 4), C('♥', 2)],
      currentTrick: [
        { seat: 'S', card: C('♥', 10) },
        { seat: 'E', card: C('♥', 3) },
      ],
      capturedCards: {
        S: [C('♠', 6), C('♥', 5), C('♠', 9), C('♥', 12)],
        E: [C('♠', 5), C('♠', 7), C('♠', 13), C('♠', 12)],
        N: [C('♣', 5), C('♦', 6), C('♣', 12), C('♣', 11)],
        W: [
          C('♣', 6), C('♣', 9), C('♣', 13), C('♣', 4),
          C('♣', 8), C('♣', 2), C('♣', 3), C('♣', 7),
        ],
      },
      litCards: [C('♦', 11)],
      revealedLights: [{ card: C('♦', 11), seat: 'W', isAuto: false }],
      teamScores: { A: -10, B: 230 },
      handCounts: { S: 7, E: 7, N: 8, W: 8 },
      trickNumber: 6,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    expect(plan.tasks.some((task) => task.kind === 'HELP_PARTNER_FULL_RED')).toBe(true);
    const lowHeart = evaluateCardWithTaskPlan(ctx, C('♥', 6), plan, false);
    const king = evaluateCardWithTaskPlan(ctx, C('♥', 13), plan, false);
    expect(lowHeart.score).toBeGreaterThan(king.score);
    expect(lowHeart.reasons.join('\n')).not.toContain('不能把红桃送给其他两家');
    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(C('♥', 13));
    expect(decision.card).toBe(C('♥', 6));
  });

  it('forbids a lit-transformer self-drop while pig or negative hearts remain', () => {
    /*
     * The hand from the report (♠Q86 ♥A95 ♣KJ1074 ♦82) lit the transformer
     * and then played it on the second club trick. With the pig and ♥A still
     * unresolved, cashing the ×4 transformer turns one negative pile into
     * four. The hard self-drop condition requires no difficulties.
     */
    const hand = [TRANSFORMER, C('♣', 13), C('♣', 7), HEART_A, PIG];
    const ctx = context({
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'E', card: C('♣', 6) },
        { seat: 'N', card: C('♣', 5) },
        { seat: 'W', card: C('♣', 4) },
      ],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 5, E: 3, N: 3, W: 3 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    const evaluation = evaluateCardWithTaskPlan(ctx, TRANSFORMER, plan, false);
    expect(evaluation.score).toBeLessThanOrEqual(-400);
    expect(evaluation.reasons.join('\n')).toContain('×4风险过高');
  });

  it('forbids a second-seat lit-transformer self-drop even when an opponent is projected to beat it', () => {
    /*
     * ♠Q86 ♥A95 ♣KJ1074 ♦82: after East sheds ♣4 on the first trick, South
     * leads ♣2 and East is second to play. East still holds ♣KJ107 and both
     * difficulties (pig and negative hearts). The projection expects N/W to
     * beat ♣10, but it is currently winning and can be captured if they
     * cannot. The hard self-drop condition must reject it anyway.
     */
    const hand = [
      C('♠', 12), C('♠', 8), C('♠', 6),
      C('♥', 14), C('♥', 9), C('♥', 5),
      C('♣', 13), C('♣', 11), C('♣', 10), C('♣', 7),
      C('♦', 8), C('♦', 2),
    ];
    const ctx = context({
      seat: 'E',
      hand,
      legalCards: [C('♣', 13), C('♣', 11), C('♣', 10), C('♣', 7)],
      currentTrick: [{ seat: 'S', card: C('♣', 2) }],
      playedCards: [
        { seat: 'N', card: C('♣', 3) },
        { seat: 'W', card: C('♣', 6) },
        { seat: 'S', card: C('♣', 9) },
        { seat: 'E', card: C('♣', 4) },
      ],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'E', isAuto: false }],
      handCounts: { S: 11, E: 12, N: 11, W: 11 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    const evaluation = evaluateCardWithTaskPlan(ctx, TRANSFORMER, plan, false);
    expect(evaluation.score).toBeLessThanOrEqual(-400);
    expect(evaluation.reasons.join('\n')).toContain('×4风险过高');
  });

  it('forbids a lit-transformer self-drop when the original club suit is longer than three', () => {
    const hand = [
      TRANSFORMER,
      C('♣', 13),
      C('♣', 11),
      C('♣', 7),
      C('♠', 2),
      C('♠', 3),
    ];
    const ctx = context({
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'E', card: C('♣', 6) },
        { seat: 'N', card: C('♣', 5) },
        { seat: 'W', card: C('♣', 4) },
      ],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 6, E: 3, N: 3, W: 3 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    const evaluation = evaluateCardWithTaskPlan(ctx, TRANSFORMER, plan, false);
    expect(evaluation.score).toBeLessThanOrEqual(-400);
    expect(evaluation.reasons.join('\n')).toContain('♣>3');
  });

  it('allows a lit-transformer self-drop on a clean short club suit', () => {
    const hand = [TRANSFORMER, C('♣', 13), C('♣', 7), C('♠', 2), C('♠', 3)];
    const ctx = context({
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'E', card: C('♣', 6) },
        { seat: 'N', card: C('♣', 5) },
        { seat: 'W', card: C('♣', 4) },
      ],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 5, E: 3, N: 3, W: 3 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    const evaluation = evaluateCardWithTaskPlan(ctx, TRANSFORMER, plan, false);
    expect(evaluation.reasons.join('\n')).not.toContain('×4风险过高');
    expect(evaluation.reasons.join('\n')).not.toContain('♣>3');
  });

  it('does not choose the lit transformer when a clean club follow is available', () => {
    const hand = [TRANSFORMER, C('♣', 13), C('♣', 7), HEART_A, PIG];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: [TRANSFORMER, C('♣', 13), C('♣', 7)],
      currentTrick: [
        { seat: 'E', card: C('♣', 6) },
        { seat: 'N', card: C('♣', 5) },
        { seat: 'W', card: C('♣', 4) },
      ],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 5, E: 3, N: 3, W: 3 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect(decision.card).not.toBe(TRANSFORMER);
  });

  it('does not overtake a partner loose lit transformer with a winning high club', () => {
    /*
     * Partner lit ♣10, an opponent leads ♣J, and we are second with
     * ♣Q ♣4 ♣5 ♣2. ♣Q currently wins, but partner still holds the lit
     * transformer and will dump it behind; the multiplier would move onto
     * North's negative hearts. North must duck with a small club instead.
     */
    const hand = [
      C('♣', 12), C('♣', 4), C('♣', 5), C('♣', 2),
      C('♥', 9), C('♥', 4), C('♠', 13), C('♠', 14), C('♦', 9),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: [C('♣', 12), C('♣', 4), C('♣', 5), C('♣', 2)],
      currentTrick: [{ seat: 'E', card: C('♣', 11) }],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    const queen = evaluateCardWithTaskPlan(ctx, C('♣', 12), plan, false);
    expect(queen.score).toBeLessThanOrEqual(-400);
    expect(queen.reasons.join('\n')).toContain('抢收高变');

    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(C('♣', 12));
    expect(cardSuit(decision.card)).toBe('♣');
    expect(decision.card).toBeLessThan(C('♣', 10));
  });

  it('leads ♣Q before partner dumps the loose lit transformer', () => {
    const hand = [
      C('♣', 7), C('♠', 8), C('♣', 12), C('♣', 4), C('♦', 9),
      C('♥', 9), C('♥', 4), C('♠', 5), C('♠', 13), C('♠', 14),
      C('♣', 5), C('♣', 14), C('♣', 2),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      trickNumber: 1,
      leaderSeat: 'N',
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♣', 12));
    expect(decision.reason).toContain('先领♣Q脱手');
    expect(decision.reason).toContain('之后梅花走小牌');
  });

  it('keeps later clubs small instead of leading K/A into a loose lit transformer', () => {
    const hand = [
      C('♣', 7), C('♠', 8), C('♣', 4), C('♦', 9), C('♥', 9),
      C('♥', 4), C('♠', 5), C('♠', 13), C('♠', 14),
      C('♣', 5), C('♣', 14), C('♣', 2),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      playedCards: [
        { seat: 'N', card: C('♣', 12) },
        { seat: 'W', card: C('♣', 9) },
        { seat: 'S', card: C('♣', 8) },
        { seat: 'E', card: C('♣', 3) },
      ],
      litCards: [TRANSFORMER],
      revealedLights: [{ card: TRANSFORMER, seat: 'S', isAuto: false }],
      handCounts: { S: 12, E: 12, N: 12, W: 12 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const plan = buildTaskPlan(ctx);
    for (const ace of [C('♣', 13), C('♣', 14)]) {
      const evaluation = evaluateCardWithTaskPlan(ctx, ace, plan, true);
      expect(evaluation.score).toBeLessThanOrEqual(-200);
      expect(evaluation.reasons.join('\n')).toContain('不领♣K/♣A');
    }
    const decision = choosePlayV15(ctx);
    expect(decision.card).not.toBe(C('♣', 13));
    expect(decision.card).not.toBe(C('♣', 14));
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

  it('reads partner first non-spade short lead parity and public emptying', () => {
    const evenPlayed = played([
      ['S', C('♣', 6)], ['E', C('♣', 8)], ['N', C('♣', 3)], ['W', C('♣', 2)],
      ['E', C('♣', 9)], ['N', C('♣', 5)], ['W', C('♣', 10)], ['S', C('♣', 4)],
    ]);
    const evenCtx = context({
      seat: 'N',
      hand: [C('♣', 7), C('♣', 13), C('♠', 4), C('♥', 3), C('♦', 5)],
      legalCards: [C('♣', 7), C('♣', 13), C('♠', 4), C('♥', 3), C('♦', 5)],
      playedCards: evenPlayed,
      trickNumber: 3,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 11, E: 11, N: 5, W: 11 },
    });
    const even = partnerShortSuitProfile(evenCtx, 'S');
    expect(even).not.toBeNull();
    expect(even).toMatchObject({
      suit: '♣',
      firstLead: C('♣', 6),
      parity: 'EVEN',
      inferredLength: 2,
      emptied: true,
      secondShortSuit: '♠',
      secondShortEmptied: false,
    });

    const oddPlayed = played([
      ['S', C('♣', 4)], ['E', C('♣', 9)], ['N', C('♣', 2)], ['W', C('♣', 13)],
      ['E', C('♣', 6)], ['N', C('♣', 3)], ['W', C('♣', 14)], ['S', C('♣', 8)],
    ]);
    const odd = partnerShortSuitProfile(context({
      seat: 'N',
      hand: [C('♣', 7), C('♣', 12), C('♠', 4), C('♥', 3), C('♦', 5)],
      legalCards: [C('♣', 7), C('♣', 12), C('♠', 4), C('♥', 3), C('♦', 5)],
      playedCards: oddPlayed,
      trickNumber: 3,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 11, E: 11, N: 5, W: 11 },
    }), 'S');
    expect(odd).not.toBeNull();
    expect(odd).toMatchObject({
      suit: '♣',
      parity: 'ODD',
      inferredLength: 3,
      emptied: false,
    });
  });

  it('leads the lowest club to let partner shed goods after short clubs empty', () => {
    const evenPlayed = played([
      ['S', C('♣', 6)], ['E', C('♣', 8)], ['N', C('♣', 3)], ['W', C('♣', 2)],
      ['E', C('♣', 9)], ['N', C('♣', 5)], ['W', C('♣', 10)], ['S', C('♣', 4)],
    ]);
    const ctx = context({
      seat: 'N',
      hand: [C('♣', 7), C('♣', 13), C('♠', 4), C('♥', 3), C('♦', 5)],
      legalCards: [C('♣', 7), C('♣', 13), C('♠', 4), C('♥', 3), C('♦', 5)],
      playedCards: evenPlayed,
      trickNumber: 3,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 11, E: 11, N: 5, W: 11 },
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♣', 7));
    expect(decision.reason).toContain('同伴♣短套已打光（偶数张信号）：领最小♣给其垫货');
  });

  it('leads the big club to expose partner second shortest suit when no small club remains', () => {
    const evenPlayed = played([
      ['S', C('♣', 6)], ['E', C('♣', 8)], ['N', C('♣', 3)], ['W', C('♣', 2)],
      ['E', C('♣', 9)], ['N', C('♣', 5)], ['W', C('♣', 10)], ['S', C('♣', 4)],
    ]);
    const ctx = context({
      seat: 'N',
      hand: [C('♣', 14), C('♣', 13), C('♠', 4), C('♥', 3), C('♦', 5)],
      legalCards: [C('♣', 14), C('♣', 13), C('♠', 4), C('♥', 3), C('♦', 5)],
      playedCards: evenPlayed,
      trickNumber: 3,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 11, E: 11, N: 5, W: 11 },
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♣', 14));
    expect(decision.reason).toContain(
      '同伴♣短套已打光且己方无小♣：领大牌♣A让同伴垫出次短花色♠',
    );
  });

  it('leads the lowest second-short heart to sell goods after that suit empties', () => {
    const secondPlayed = played([
      ['S', C('♣', 6)], ['E', C('♣', 8)], ['N', C('♣', 3)], ['W', C('♣', 2)],
      ['E', C('♣', 9)], ['N', C('♣', 5)], ['W', C('♣', 10)], ['S', C('♣', 4)],
      ['W', C('♠', 10)], ['N', C('♠', 2)], ['E', C('♠', 3)], ['S', C('♥', 6)],
      ['E', C('♥', 3)], ['N', C('♥', 4)], ['W', C('♥', 5)], ['S', C('♥', 2)],
    ]);
    const ctx = context({
      seat: 'N',
      hand: [C('♥', 7), C('♥', 8), C('♠', 4), C('♦', 5)],
      legalCards: [C('♥', 7), C('♥', 8), C('♠', 4), C('♦', 5)],
      playedCards: secondPlayed,
      trickNumber: 5,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 9, E: 9, N: 4, W: 9 },
    });
    const profile = partnerShortSuitProfile(ctx, 'S');
    expect(profile).toMatchObject({
      suit: '♣',
      secondShortSuit: '♥',
      secondShortEmptied: true,
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♥', 7));
    expect(decision.reason).toContain('同伴次短♥已打光：领最小♥给同伴卖货');
  });

  it('leads the public highest club when partner lit sheep and emptied short clubs', () => {
    const evenPlayed = played([
      ['S', C('♣', 6)], ['E', C('♣', 8)], ['N', C('♣', 3)], ['W', C('♣', 2)],
      ['E', C('♣', 9)], ['N', C('♣', 5)], ['W', C('♣', 10)], ['S', C('♣', 4)],
    ]);
    const ctx = context({
      seat: 'N',
      hand: [C('♣', 14), C('♣', 13), C('♣', 7), C('♠', 4), C('♥', 3), C('♦', 5)],
      legalCards: [C('♣', 14), C('♣', 13), C('♣', 7), C('♠', 4), C('♥', 3), C('♦', 5)],
      playedCards: evenPlayed,
      trickNumber: 3,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      handCounts: { S: 11, E: 11, N: 6, W: 11 },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♣', 14));
    expect(decision.reason).toContain(
      '同伴亮羊且♣短套打光：用公开最大张领♣让同伴垫羊',
    );
  });

  it('avoids leading spades into a partner lit pig unless own lit sheep has at most two spades', () => {
    const pigCtx = context({
      seat: 'S',
      hand: [C('♠', 7), C('♣', 8), C('♥', 8), C('♦', 8), C('♥', 4)],
      legalCards: [C('♠', 7), C('♣', 8), C('♥', 8), C('♦', 8), C('♥', 4)],
      trickNumber: 3,
      leaderSeat: 'S',
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
    });
    const pigPlan = buildTaskPlan(pigCtx);
    const spade = evaluateCardWithTaskPlan(pigCtx, C('♠', 7), pigPlan, true);
    expect(spade.reasons.join(' ')).toContain('同伴亮猪：不主动领黑桃，避免替同伴收猪');
    const decision = choosePlayV15(pigCtx);
    expect(cardSuit(decision.card)).not.toBe('♠');
    expect(decision.reason).toContain('同伴亮猪');

    const exceptionCtx = context({
      seat: 'S',
      hand: [C('♠', 14), C('♠', 7), C('♣', 8), C('♥', 8), C('♦', 8)],
      legalCards: [C('♠', 14), C('♠', 7), C('♣', 8), C('♥', 8), C('♦', 8)],
      trickNumber: 3,
      leaderSeat: 'S',
      litCards: [PIG, SHEEP],
      revealedLights: [
        { card: PIG, seat: 'N', isAuto: false },
        { card: SHEEP, seat: 'S', isAuto: false },
      ],
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
    });
    const exceptionPlan = buildTaskPlan(exceptionCtx);
    const exceptionSpade = evaluateCardWithTaskPlan(
      exceptionCtx,
      C('♠', 14),
      exceptionPlan,
      true,
    );
    expect(exceptionSpade.reasons.join(' ')).not.toContain('同伴亮猪：不主动领黑桃');

    const blockedCtx = context({
      seat: 'S',
      hand: [C('♠', 14), C('♠', 7), C('♠', 3), C('♣', 8), C('♥', 8), C('♦', 8)],
      legalCards: [C('♠', 14), C('♠', 7), C('♠', 3), C('♣', 8), C('♥', 8), C('♦', 8)],
      trickNumber: 3,
      leaderSeat: 'S',
      litCards: [PIG, SHEEP],
      revealedLights: [
        { card: PIG, seat: 'N', isAuto: false },
        { card: SHEEP, seat: 'S', isAuto: false },
      ],
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
    });
    const blockedPlan = buildTaskPlan(blockedCtx);
    const blockedSpade = evaluateCardWithTaskPlan(
      blockedCtx,
      C('♠', 14),
      blockedPlan,
      true,
    );
    expect(blockedSpade.reasons.join(' ')).toContain(
      '同伴亮猪：不主动领黑桃，避免替同伴收猪',
    );
  });

  it('does not treat a partner’s lit ♥A alone as a live full-red plan', () => {
    const hand = [C('♥', 13), C('♥', 12), C('♣', 4), C('♦', 5), C('♣', 7)];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♠', 14) },
        { seat: 'E', card: C('♠', 4) },
      ],
      trickNumber: 2,
      leaderSeat: 'S',
      litCards: [HEART_A, SHEEP],
      revealedLights: [
        { card: HEART_A, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'S', isAuto: false },
      ],
      handCounts: { S: 12, E: 12, N: 5, W: 12 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const plan = buildTaskPlan(ctx);
    expect(plan.partnerFullRed).toMatchObject({
      status: 'ACTIVE',
      relevant: false,
      notCredible: true,
    });
    expect(plan.tasks.some((task) => task.kind === 'HELP_PARTNER_FULL_RED')).toBe(false);
  });

  it('lets own ♥K/Q feed partner full red once partner has real heart control', () => {
    const hand = [C('♥', 13), C('♥', 12), C('♣', 4), C('♦', 5), C('♣', 7)];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♠', 14) },
        { seat: 'E', card: C('♠', 4) },
      ],
      capturedCards: {
        S: [
          C('♥', 2), C('♥', 3), C('♥', 4),
          C('♥', 5), C('♥', 6), C('♥', 7),
        ],
        E: [],
        N: [],
        W: [],
      },
      trickNumber: 2,
      leaderSeat: 'S',
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      handCounts: { S: 12, E: 12, N: 5, W: 12 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const plan = buildTaskPlan(ctx);
    expect(plan.partnerFullRed).toMatchObject({
      status: 'ACTIVE',
      relevant: true,
      blockedByOwnHearts: false,
      notCredible: false,
    });
    const kingEval = evaluateCardWithTaskPlan(ctx, C('♥', 13), plan, false);
    expect(kingEval.reasons.join(' ')).toContain('同伴仍可能收全红，把红桃垫给同伴');
    const queenEval = evaluateCardWithTaskPlan(ctx, C('♥', 12), plan, false);
    expect(queenEval.reasons.join(' ')).toContain('同伴仍可能收全红，把红桃垫给同伴');
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♥', 13));
    expect(decision.reason).toContain('同伴仍可能收全红，把红桃垫给同伴');

    const capturedAcePlan = buildTaskPlan(context({
      ...ctx,
      litCards: [],
      revealedLights: [],
      capturedCards: { S: [HEART_A], E: [], N: [], W: [] },
    }));
    expect(capturedAcePlan.partnerFullRed.blockedByOwnHearts).toBe(false);

    const noAcePlan = buildTaskPlan(context({
      ...ctx,
      litCards: [],
      revealedLights: [],
      capturedCards: { S: [C('♥', 9)], E: [], N: [], W: [] },
    }));
    expect(noAcePlan.partnerFullRed.blockedByOwnHearts).toBe(true);
  });

  it('keeps own hearts when holding more than three and partner full red is still live', () => {
    const hand = [
      C('♥', 13), C('♥', 12), C('♥', 9), C('♥', 5), C('♣', 4), C('♦', 5),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [{ seat: 'E', card: C('♠', 14) }],
      capturedCards: {
        S: [C('♥', 2), C('♥', 3), C('♥', 4), C('♥', 6)],
        E: [],
        N: [],
        W: [],
      },
      trickNumber: 2,
      leaderSeat: 'E',
      litCards: [HEART_A],
      revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
      handCounts: { S: 12, E: 12, N: 6, W: 12 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const plan = buildTaskPlan(ctx);
    expect(plan.partnerFullRed).toMatchObject({
      status: 'ACTIVE',
      relevant: true,
      notCredible: false,
    });
    const heartEval = evaluateCardWithTaskPlan(ctx, C('♥', 13), plan, false);
    expect(heartEval.reasons.join(' ')).toContain(
      '己方红桃超过3张且同伴仍可能收全红，保留红桃',
    );
    const decision = choosePlayV15(ctx);
    expect(cardSuit(decision.card)).not.toBe('♥');

    const impossibleCtx = context({
      ...ctx,
      litCards: [],
      revealedLights: [],
      capturedCards: { S: [], E: [], N: [], W: [] },
    });
    const impossiblePlan = buildTaskPlan(impossibleCtx);
    expect(impossiblePlan.partnerFullRed.notCredible).toBe(true);
    const unprotectedEval = evaluateCardWithTaskPlan(
      impossibleCtx,
      C('♥', 13),
      impossiblePlan,
      false,
    );
    expect(unprotectedEval.reasons.join(' ')).not.toContain('同伴仍可能收全红');
    expect(unprotectedEval.reasons.join(' ')).not.toContain(
      '己方红桃超过3张且同伴仍可能收全红',
    );
  });
  it('classifies own lit-pig hands without full-red or slam plans as the exit route', () => {
    const exitCtx = context({
      seat: 'N',
      hand: [PIG, C('♥', 10), C('♣', 4), C('♦', 6), C('♠', 4)],
      legalCards: [PIG, C('♥', 10), C('♣', 4), C('♦', 6), C('♠', 4)],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
    });
    const exitPlan = buildTaskPlan(exitCtx);
    expect(exitPlan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM'
    )).toBe(false);
    expect(ownLitPigExitRoute(exitCtx, exitPlan)).toBe(true);

    const fullRedCtx = context({
      seat: 'N',
      hand: [
        C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♣', 4), PIG,
      ],
      legalCards: [
        C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♣', 4), PIG,
      ],
      litCards: [PIG, HEART_A],
      revealedLights: [
        { card: PIG, seat: 'N', isAuto: false },
        { card: HEART_A, seat: 'N', isAuto: false },
      ],
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
    });
    const fullRedPlan = buildTaskPlan(fullRedCtx);
    expect(fullRedPlan.tasks.some((task) => task.kind === 'OWN_FULL_RED')).toBe(true);
    expect(ownLitPigExitRoute(fullRedCtx, fullRedPlan)).toBe(false);
  });

  it('follows short hearts high-first on the own-lit-pig exit route (1_1_2 T4)', () => {
    const t1 = played([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = played([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const t3 = played([
      ['E', C('♠', 3)], ['N', PIG],
      ['W', C('♠', 14)], ['S', C('♦', 7)],
    ]);
    const currentTrick = played([
      ['W', C('♥', 7)], ['S', C('♥', 9)], ['E', C('♥', 5)],
    ]);
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9),
        C('♥', 11), C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4),
      ],
      legalCards: [C('♥', 11), C('♥', 10)],
      currentTrick,
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [
          C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5),
          C('♠', 3), PIG, C('♠', 14), C('♦', 7),
        ],
      },
      playedCards: [...t1, ...t2, ...t3, ...currentTrick],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 4,
      leaderSeat: 'W',
      handCounts: { S: 9, E: 9, N: 10, W: 9 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♥', 11));
    expect(decision.reason).toContain('自己亮猪走脱手牌路线');
  });

  it('leads the short heart exit on the own-lit-pig route (1_1_2 T5)', () => {
    const t1 = played([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = played([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const t3 = played([
      ['E', C('♠', 3)], ['N', PIG],
      ['W', C('♠', 14)], ['S', C('♦', 7)],
    ]);
    const t4 = played([
      ['W', C('♥', 7)], ['S', C('♥', 9)],
      ['E', C('♥', 5)], ['N', C('♥', 11)],
    ]);
    const hand = [
      C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9),
      C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [C('♥', 7), C('♥', 9), C('♥', 5), C('♥', 11)],
        W: [
          C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5),
          C('♠', 3), PIG, C('♠', 14), C('♦', 7),
        ],
      },
      playedCards: [...t1, ...t2, ...t3, ...t4],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 5,
      leaderSeat: 'N',
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♥', 10));
    expect(decision.reason).toContain('自己亮猪走脱手牌路线');
  });

  it('preserves the static club continuation lead against lookahead noise (1_1_1 T3)', () => {
    const t1 = played([
      ['S', C('♠', 9)], ['E', C('♠', 10)],
      ['N', C('♠', 11)], ['W', C('♠', 7)],
    ]);
    const t2 = played([
      ['N', C('♣', 9)], ['W', C('♣', 7)],
      ['S', C('♣', 4)], ['E', C('♣', 8)],
    ]);
    const hand = [
      C('♠', 8), C('♣', 13), C('♥', 3), C('♣', 12), C('♦', 7), C('♣', 6),
      C('♠', 13), C('♦', 5), C('♥', 12), C('♦', 4), C('♣', 5),
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: {
        S: [],
        E: [],
        N: [...t1.map((play) => play.card), ...t2.map((play) => play.card)],
        W: [],
      },
      playedCards: [...t1, ...t2],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      trickNumber: 3,
      leaderSeat: 'N',
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const decision = choosePlayV15(ctx);
    expect(decision.card).toBe(C('♣', 6));
    expect(decision.card).not.toBe(C('♥', 3));
    expect(decision.reason).toContain('连续行动');

    const plan = buildTaskPlan(ctx);
    const posture = evaluateLightingPosture(ctx.teamScores ?? { A: 0, B: 0 }, ctx.seat, ctx.dealNumber ?? 1);
    const candidates = buildCandidates(ctx, posture, plan, true);
    const staticTop = [...candidates].sort(
      (left, right) =>
        (right.staticScore ?? right.score) - (left.staticScore ?? left.score) ||
        left.card - right.card,
    )[0]!;
    expect(staticTop.card).toBe(C('♣', 6));
    expect(staticTop.reasons.join(' ')).toContain('连续行动');
    const looked = applyLookahead(ctx, plan, candidates);
    const lookedTop = [...looked].sort(
      (left, right) => right.score - left.score || left.card - right.card,
    )[0]!;
    expect(lookedTop.card).toBe(C('♣', 6));
  });

});
