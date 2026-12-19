import { describe, expect, it } from 'vitest';
import {
  MatchController,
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
import { createStrategySession } from '../src/strategySession';
import { shouldUseLookahead } from '../src/v15/lookahead';
import { applyLookahead, buildCandidates, choosePlayV15 } from '../src/v15/play';
import { evaluateLightingPosture } from '../src/v15/posture';
import { knownTrickWinner, projectTrickWinner } from '../src/v15/evaluate';
import { buildTaskPlan } from '../src/v15/tasks';

const C = encodeCard;

function played(entries: readonly (readonly [Seat, CardCode])[]): TrickPlay[] {
  return entries.map(([seat, card]) => ({ seat, card }));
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
    ...overrides,
  };
}

describe('V1.5-lite play core', () => {
  it('projects the pending opponent as winner when partner leads a low card', () => {
    /*
     * Third seat of four. Partner South leads ♥3, East discards ♠4 (void), we
     * have no hearts, and West is still to act. The partial-trick winner is
     * South, but West owns the remaining hearts and will almost certainly beat
     * ♥3. The projection must not freeze the temporary leader as final.
     */
    const ctx = context({
      seat: 'N',
      hand: [C('♦', 11), C('♣', 2), C('♦', 14), C('♣', 8), C('♠', 2), C('♠', 3), PIG],
      legalCards: [C('♦', 11), C('♣', 2), C('♦', 14), C('♣', 8), C('♠', 2), C('♠', 3), PIG],
      currentTrick: [
        { seat: 'S', card: C('♥', 3) },
        { seat: 'E', card: C('♠', 4) },
      ],
      trickNumber: 7,
      handCounts: { S: 6, E: 6, N: 7, W: 7 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const projection = projectTrickWinner(
      ctx,
      [...ctx.currentTrick, { seat: 'N', card: C('♦', 11) }],
      new Set(ctx.currentTrick.map((play) => play.card)),
    );
    expect(projection.winner).toBe('W');
    expect(projection.probability).toBeGreaterThan(0.9);
  });

  it('makes partner the most likely winner when an opponent can duck the pig', () => {
    /*
     * Same third-seat position, but now the acting seat sheds the pig. West has
     * no reason to overtake: winning the trick would put the pig on West's own
     * side, so it can duck with a lower heart and leave partner South holding
     * the trick. The projection must not treat the pig as safely sold.
     */
    const ctx = context({
      seat: 'N',
      hand: [C('♦', 11), C('♣', 2), C('♦', 14), C('♣', 8), C('♠', 2), C('♠', 3), PIG],
      legalCards: [C('♦', 11), C('♣', 2), C('♦', 14), C('♣', 8), C('♠', 2), C('♠', 3), PIG],
      currentTrick: [
        { seat: 'S', card: C('♥', 3) },
        { seat: 'E', card: C('♠', 4) },
      ],
      trickNumber: 7,
      handCounts: { S: 6, E: 6, N: 7, W: 7 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
    });
    const projection = projectTrickWinner(
      ctx,
      [...ctx.currentTrick, { seat: 'N', card: PIG }],
      new Set(ctx.currentTrick.map((play) => play.card)),
    );
    expect(projection.winner).toBe('S');
    expect(projection.probability).toBeGreaterThan(0.5);
  });

  it('returns the only legal card without ranking', () => {
    const hand = [C('♠', 4)];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(decision.card).toBe(C('♠', 4));
    expect(decision.reason).toContain('唯一合法牌');
  });

  it('prefers a legal spade lead on the first trick when there is no pig pen', () => {
    const hand = [C('♠', 5), C('♠', 3), C('♥', 6), C('♦', 7)];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(decision.card).toBe(C('♠', 3));
    expect(decision.reason).toContain('P-01');
  });

  it('does not open spades with an under-length pig pen and no pig', () => {
    const hand = [C('♠', 13), C('♠', 3), C('♠', 2), C('♦', 4), C('♥', 5), C('♣', 8)];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(decision.card).not.toBe(C('♠', 13));
    expect(decision.card).not.toBe(C('♠', 3));
    expect(decision.card).not.toBe(C('♠', 2));
  });

  it('does not open spades while holding the pig itself', () => {
    const hand = [PIG, C('♠', 7), C('♠', 4), C('♦', 3), C('♥', 5), C('♣', 8)];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(decision.card).not.toBe(PIG);
    expect(cardSuit(decision.card)).not.toBe('♠');
  });

  it('leads the higher middle card first to keep a smaller exit (P-16/S-10)', () => {
    const hand = [C('♣', 9), C('♣', 7), C('♥', 5), C('♦', 3)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      trickNumber: 2,
    }));
    expect(decision.card).toBe(C('♣', 9));
  });

  it('leads the smaller club on the next lead after the higher one is gone', () => {
    const hand = [C('♣', 7), C('♥', 5), C('♦', 3)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      trickNumber: 2,
      playedCards: [
        { seat: 'S', card: C('♣', 9) },
        { seat: 'E', card: C('♥', 2) },
        { seat: 'N', card: C('♣', 4) },
        { seat: 'W', card: C('♦', 6) },
      ],
    }));
    expect(decision.card).toBe(C('♣', 7));
  });

  it('does not open diamonds while the sheep is unlit and unowned', () => {
    const hand = [C('♦', 9), C('♦', 7), C('♥', 6), C('♣', 8)];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(cardSuit(decision.card)).not.toBe('♦');
  });

  it('does not lead the sheep when a higher diamond is still out', () => {
    const hand = [SHEEP, C('♦', 9), C('♠', 5), C('♥', 6), C('♣', 3)];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(decision.card).not.toBe(SHEEP);
  });

  it('wins a safe trick back with a non-sheep diamond to protect the sheep', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♦', 12) },
      { seat: 'E', card: C('♦', 6) },
      { seat: 'N', card: C('♦', 4) },
    ];
    const hand = [C('♦', 13), SHEEP, C('♦', 8), C('♠', 2)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♦', 13), SHEEP, C('♦', 8)],
      currentTrick: trick,
      trickNumber: 2,
    }));
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.reason).toContain('P-55');
  });

  it('plays the big diamond as the third player instead of gifting the sheep', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♦', 12) },
      { seat: 'E', card: C('♦', 6) },
    ];
    const hand = [C('♦', 13), SHEEP, C('♦', 8), C('♠', 2)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♦', 13), SHEEP, C('♦', 8)],
      currentTrick: trick,
      trickNumber: 2,
    }));
    expect(decision.card).toBe(C('♦', 13));
  });

  it('does not lead an already lit key card when an alternative exists', () => {
    const hand = [C('♠', 14), C('♠', 3)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [C('♠', 14)],
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♠', 3));
  });

  it('wins a positive trick as the final player', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 13) },
      { seat: 'E', card: C('♠', 4) },
      { seat: 'N', card: SHEEP },
    ];
    const hand = [C('♠', 14), C('♠', 2)];
    const decision = choosePlayV15(context({ seat: 'W', hand, legalCards: hand, currentTrick: trick }));
    expect(decision.card).toBe(C('♠', 14));
    expect(decision.reason).toContain('P-25');
  });

  it('leaves a negative trick with the opponent as the final player', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 13) },
      { seat: 'E', card: C('♠', 4) },
      { seat: 'N', card: PIG },
    ];
    const hand = [C('♠', 14), C('♠', 2)];
    const decision = choosePlayV15(context({ seat: 'W', hand, legalCards: hand, currentTrick: trick }));
    expect(decision.card).toBe(C('♠', 2));
  });

  it('keeps a teammate winning when overtaking has no added value', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 8) },
      { seat: 'E', card: C('♠', 11) },
      { seat: 'N', card: C('♠', 9) },
    ];
    const hand = [C('♠', 10), C('♠', 13)];
    const decision = choosePlayV15(context({ seat: 'W', hand, legalCards: hand, currentTrick: trick }));
    expect(decision.card).toBe(C('♠', 10));
  });

  it('discards the pig to an opponent when void in the led suit', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 13) },
      { seat: 'E', card: C('♥', 2) },
      { seat: 'N', card: C('♥', 3) },
    ];
    const hand = [PIG, C('♠', 2)];
    const decision = choosePlayV15(context({ seat: 'W', hand, legalCards: hand, currentTrick: trick }));
    expect(decision.card).toBe(PIG);
    expect(decision.reason).toContain('P-24');
  });

  it('covers the first heart lead as the final player (P-59)', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 5) },
      { seat: 'E', card: C('♥', 4) },
      { seat: 'N', card: C('♥', 3) },
    ];
    const hand = [C('♥', 13), C('♥', 2)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: hand,
      currentTrick: trick,
      trickNumber: 5,
    }));
    expect(decision.card).toBe(C('♥', 13));
    expect(decision.reason).toContain('P-59');
  });

  it('leads the sheep when it is the highest remaining diamond', () => {
    const hand = [SHEEP, C('♠', 5)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      playedCards: [
        { seat: 'S', card: C('♦', 14) },
        { seat: 'E', card: C('♦', 13) },
        { seat: 'N', card: C('♦', 12) },
      ],
    }));
    expect(decision.card).toBe(SHEEP);
    expect(decision.reason).toContain('P-36');
  });

  it('keeps spade control instead of leading into its own pig pen', () => {
    const hand = [PIG, C('♠', 14), C('♠', 9), C('♠', 7), C('♠', 5), C('♥', 2)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      trickNumber: 3,
    }));
    expect(decision.card).not.toBe(C('♠', 14));
  });

  it('is deterministic for identical public input', () => {
    const hand = [C('♠', 10), C('♠', 7), C('♥', 6), C('♦', 2)];
    const input = context({ seat: 'S', hand, legalCards: hand });
    expect(choosePlayV15(input)).toEqual(choosePlayV15(input));
  });

  it('runs a multi-deal four-AI match deterministically', async () => {
    const seed = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
    const session = await createStrategySession(null, 'v15-core');
    const run = async () => {
      const match = await MatchController.create({
        mode: 'FOUR_AI',
        seed,
        dealLimit: 3,
        strategy: session,
      });
      return match.automateMatch();
    };
    const first = await run();
    const second = await run();
    expect(first.phase).toBe('MATCH_END');
    expect(first.strategyId).toBe('v15-core');
    expect(first.rounds).toEqual(second.rounds);
  }, 30_000);

  it('falls back to baseline when the public play context is incomplete', async () => {
    const session = await createStrategySession(null, 'v15-core');
    const hand = [C('♠', 10), C('♠', 7)];
    const decision = session.choosePlay({
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [],
      redDoubled: false,
    });
    expect(hand).toContain(decision.card);
    expect(decision.reason).toContain('v15-core 回退 baseline');
  });
});

describe('V1.5-lite first-lead and signal protocols', () => {
  it('leads an opening diamond from the upper seat when the sheep is lit by an opponent', () => {
    /*
     * Docs 7.1: when an opponent lights the sheep, the seat immediately before
     * that lighter in action order (上家) should contest the first diamond to
     * disrupt the opponents' 呆傻牵羊 signal. SEATS is S→E→N→W→S, so S is the
     * upper seat of lighter E and is allowed to lead ♦.
     */
    const hand = [C('♦', 9), C('♦', 8), C('♠', 5), C('♣', 6), C('♥', 5), C('♥', 8)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.card).toBe(C('♦', 9));
    expect(decision.reason).not.toContain('首次上手方片闸门：未满足');
  });

  it('blocks an opening diamond from the lower seat when the sheep is lit by an opponent', () => {
    /*
     * N is the lower seat (下家) of lighter E. Without the 4+ diamonds with a
     * sheep-pen honor (♦A/K/Q) exception, docs 7.1 forbids leading a diamond.
     */
    const hand = [C('♦', 9), C('♦', 8), C('♠', 5), C('♣', 6), C('♥', 5), C('♥', 8)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).not.toBe('♦');
    expect(decision.reason).toContain('首次上手方片闸门');
  });

  it('allows the lower seat to open diamonds with 4+ diamonds including a sheep pen', () => {
    const hand = [
      C('♦', 14), C('♦', 9), C('♦', 8), C('♦', 7),
      C('♠', 5), C('♣', 6),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).not.toContain('首次上手方片闸门：未满足');
  });

  it('leads a small diamond to show ♦A and keeps the ace for the sheep', () => {
    const hand = [
      C('♦', 14), C('♦', 7),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    }));
    expect(decision.card).toBe(C('♦', 7));
    expect(decision.reason).toContain('示♦A');
    expect(decision.reason).toContain('保留♦A');
  });

  it('leads ♦K first with partner lit sheep and a longer ♦KQ suit', () => {
    const hand = [
      C('♦', 13), C('♦', 12), C('♦', 7),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    }));
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.reason).toContain('否认♦A');
  });

  it('leads ♦K first with partner lit sheep and exactly ♦K+small', () => {
    const hand = [
      C('♦', 13), C('♦', 5),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    }));
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.reason).toContain('否认♦A');
  });

  it('does not open diamonds with only small diamonds when partner lit the sheep', () => {
    const hand = [
      C('♦', 10), C('♦', 9),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).not.toBe('♦');
  });

  it('closes the 呆傻牵羊 signal by cashing ♦A on the next lead (1_2_1)', () => {
    const played: readonly TrickPlay[] = [
      { seat: 'S', card: C('♦', 7) },
      { seat: 'E', card: C('♦', 4) },
      { seat: 'N', card: C('♦', 5) },
      { seat: 'W', card: C('♦', 3) },
    ];
    const hand = [
      C('♦', 14), C('♦', 2),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
      playedCards: played,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      trickNumber: 2,
    }));
    /*
     * 复盘 1_2_1：南家亮羊、北家持♦A 并用首轮小方片示A。北家（此处以南家
     * 视角的同型局面）再次上手后应立刻兑现♦A，让仍持亮羊的同伴跟♦J 垫羊，
     * 完成呆傻牵羊闭环；旧逻辑为了“保留唯一擒羊张”反而禁止兑现，错过了
     * 有领出权时的必得收羊。
     */
    expect(decision.card).toBe(C('♦', 14));
    expect(decision.reason).toContain('闭环');
  });

  it('continues ♦Q after ♦K denied ♦A', () => {
    const played: readonly TrickPlay[] = [
      { seat: 'S', card: C('♦', 13) },
      { seat: 'E', card: C('♦', 4) },
      { seat: 'N', card: C('♦', 5) },
      { seat: 'W', card: C('♦', 3) },
    ];
    const hand = [
      C('♦', 12), C('♦', 7),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
      playedCards: played,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      trickNumber: 2,
    }));
    expect(decision.card).toBe(C('♦', 12));
    expect(decision.reason).toContain('肃清羊圈');
  });

  it('continues the last small diamond after ♦K to show a short suit', () => {
    const played: readonly TrickPlay[] = [
      { seat: 'S', card: C('♦', 13) },
      { seat: 'E', card: C('♦', 4) },
      { seat: 'N', card: C('♦', 5) },
      { seat: 'W', card: C('♦', 3) },
    ];
    const hand = [
      C('♦', 5),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
      playedCards: played,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      trickNumber: 2,
    }));
    expect(decision.card).toBe(C('♦', 5));
    expect(decision.reason).toContain('D短');
  });

  it('lets the sheep holder lead ♦J after partner shows ♦A', () => {
    const played: readonly TrickPlay[] = [
      { seat: 'W', card: C('♦', 7) },
      { seat: 'N', card: C('♦', 4) },
      { seat: 'S', card: C('♦', 5) },
      { seat: 'E', card: C('♦', 3) },
    ];
    const hand = [
      C('♦', 11), C('♦', 9),
      C('♠', 6), C('♠', 5), C('♥', 6), C('♥', 5), C('♣', 7), C('♣', 6),
    ];
    const decision = choosePlayV15(context({
      seat: 'E',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
      playedCards: played,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      trickNumber: 2,
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(C('♦', 11));
    expect(decision.reason).toContain('呆傻牵羊');
  });

  it('does not treat a later diamond after another suit lead as 呆傻牵羊', () => {
    /*
     * South's first lead was ♠A, then ♠6. Only later did South lead the
     * deal's first diamond ♦9. That is not the immediate
     * first-round diamond after gaining the lead, so it is not the "I kept ♦A"
     * declaration. North must not throw the lit sheep ♦J into East's ♦A.
     */
    const prefix: readonly (readonly [Seat, CardCode])[] = [
      ['S', C('♠', 14)], ['E', C('♠', 9)], ['N', C('♠', 10)], ['W', C('♠', 8)],
      ['S', C('♠', 6)], ['E', C('♠', 7)], ['N', C('♥', 12)], ['W', C('♠', 4)],
      ['E', C('♣', 7)], ['N', C('♣', 9)], ['W', C('♣', 6)], ['S', C('♣', 12)],
      ['S', C('♦', 9)], ['E', C('♦', 13)], ['N', C('♦', 8)], ['W', C('♦', 10)],
      ['E', C('♣', 5)], ['N', C('♣', 8)], ['W', C('♣', 3)], ['S', C('♣', 2)],
    ];
    const playedCards: TrickPlay[] = prefix.map(([seat, card]) => ({ seat, card }));
    const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
    for (let index = 0; index < playedCards.length; index += 4) {
      const trick = playedCards.slice(index, index + 4);
      capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
    }
    const hand = [
      C('♦', 11), C('♦', 6), C('♥', 9), C('♥', 7),
      C('♦', 3), C('♦', 2), C('♣', 4), C('♣', 11),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      playedCards,
      capturedCards,
      litCards: [PIG, SHEEP],
      revealedLights: [
        { card: PIG, seat: 'E', isAuto: false },
        { card: SHEEP, seat: 'N', isAuto: false },
      ],
      handCounts: { S: 8, E: 8, N: 8, W: 8 },
      trickNumber: 6,
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).not.toBe(SHEEP);
    expect(decision.reason).not.toContain('呆傻牵羊');
  });


  it('keeps ♦J when following partner\'s small-diamond declaration', () => {
    const played: readonly TrickPlay[] = [
      { seat: 'S', card: C('♣', 9) },
      { seat: 'E', card: C('♣', 11) },
      { seat: 'N', card: C('♣', 8) },
      { seat: 'W', card: C('♣', 12) },
    ];
    const hand = [
      C('♦', 11), C('♦', 5), C('♦', 3), C('♦', 2),
      C('♠', 6), C('♠', 5), C('♥', 6), C('♥', 5),
    ];
    const decision = choosePlayV15(context({
      seat: 'E',
      hand,
      legalCards: [C('♦', 11), C('♦', 5), C('♦', 3), C('♦', 2)],
      currentTrick: [{ seat: 'W', card: C('♦', 7) }],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
      playedCards: played,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      trickNumber: 2,
      leaderSeat: 'W',
    }));
    expect(decision.card).not.toBe(C('♦', 11));
  });

  it('opens a short diamond after lighting the pig while the sheep is unlit', () => {
    const hand = [PIG, C('♦', 9), C('♦', 3), C('♠', 5), C('♠', 8), C('♥', 5), C('♣', 6), C('♣', 9)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'S', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).toContain('从羊门卖猪');
  });

  it('opens ♦A to announce ♦K when the sheep is unlit', () => {
    const hand = [
      C('♦', 14), C('♦', 13), C('♦', 5),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(decision.card).toBe(C('♦', 14));
    expect(decision.reason).toContain('♦A示控');
  });

  it('opens diamonds on a sheep-plus-all-big slam hand', () => {
    const hand = [
      SHEEP,
      C('♦', 14), C('♦', 13), C('♦', 12),
      C('♠', 14), C('♠', 13), C('♠', 12),
      C('♥', 14), C('♥', 13), C('♥', 12),
      C('♣', 14), C('♣', 13), C('♣', 12),
    ];
    const decision = choosePlayV15(context({ seat: 'S', hand, legalCards: hand }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).toContain('满贯');
  });

  it('leads diamonds back after partner lit the pig and opened diamonds', () => {
    const completed: readonly TrickPlay[] = [
      { seat: 'N', card: C('♦', 3) },
      { seat: 'E', card: C('♦', 7) },
      { seat: 'S', card: C('♦', 8) },
      { seat: 'W', card: C('♦', 10) },
    ];
    const hand = [C('♦', 9), C('♦', 4), C('♠', 5), C('♠', 6), C('♥', 5), C('♥', 6), C('♣', 6), C('♣', 9), C('♥', 9)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      playedCards: completed,
      capturedCards: { S: [...completed.map(({ card }) => card)], E: [], N: [], W: [] },
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'NOT_LED' },
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).toContain('帮其卖猪');
  });

  it('connects the enemy lit pig with ♠K on the first spade lead', () => {
    /*
     * P-04/P-57（V1.5.2 重写）：敌方亮了猪且我们持♠K/♠A 时，猪迟早要落进我们队。
     * 与其让它在中盘漂到带亮变（×4）的同伴堆上，不如自己用猪圈接过来（−200×1）。
     * 旧版把“先卸♠K”写成跑猪圈正分但又同时压住第一手，导致先出小♠、第二手才领♠K。
     */
    const hand = [
      C('♠', 13), C('♠', 7), C('♠', 3),
      C('♥', 5), C('♥', 9),
      C('♦', 4), C('♦', 6), C('♦', 10), C('♦', 12),
      C('♣', 4), C('♣', 7), C('♣', 9), C('♣', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [PIG, TRANSFORMER],
      revealedLights: [
        { card: PIG, seat: 'E', isAuto: false },
        { card: TRANSFORMER, seat: 'S', isAuto: false },
      ],
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('接到自家墩');
  });

  it('forces the spade pen over ♦AK when an opponent lit the pig', () => {
    /*
     * 用户要求是硬规则：敌方亮猪、己方有♠K/♠A 时，第一次黑桃机会必定用猪圈接猪，
     * 除非要收满贯。只加分不够——♦AK 示控（P-03）和首引安全短套（P-01 分支C）仍会
     * 在部分手牌上压过接猪。这里用一手同时带 ♦AK 和 ♠KA 的牌锁死规则：必须领♠K
     * （先出 K 保留 A），不能被“先♦A示控”带走。
     */
    const hand = [
      C('♠', 13), C('♣', 13), C('♠', 11), C('♦', 13), C('♥', 11), C('♥', 9), C('♥', 3),
      C('♥', 13), C('♦', 8), C('♣', 14), C('♦', 14), C('♦', 9), C('♠', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'E', isAuto: false }],
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('接到自家墩');
    expect(decision.reason).not.toContain('♦A示控');
  });

  it('does not force a spade pen that is lit and illegal on the first lead', () => {
    /*
     * 己方也可能亮♠K/♠A；该门第一次领出时亮牌不可用。硬锁必须只从 legalCards 里取，
     * 否则会返回非法候选并触发 assertDecisionIsLegal。这里只亮♠K、没有别的猪圈，
     * 敌方亮猪也不能锁♠K，应回到常规首引。
     */
    const hand = [
      C('♠', 13), C('♠', 7), C('♠', 3),
      C('♥', 5), C('♥', 9),
      C('♦', 4), C('♦', 6), C('♦', 10), C('♦', 12),
      C('♣', 4), C('♣', 7), C('♣', 9), C('♣', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand.filter((card) => card !== C('♠', 13)),
      litCards: [PIG, C('♠', 13)],
      revealedLights: [
        { card: PIG, seat: 'W', isAuto: false },
        { card: C('♠', 13), seat: 'N', isAuto: false },
      ],
      leaderSeat: 'N',
    }));
    expect(decision.card).not.toBe(C('♠', 13));
    expect(decision.reason).not.toContain('接到自家墩');
  });

  it('stops forcing the pen once the lit pig has already been played', () => {
    /*
     * 亮牌信息会保留整副，但猪一旦已经出过/被收，就不再存在“接猪”时刻。
     * 同一手牌在猪已落时回到常规首引：♦AK 示控。
     */
    const hand = [
      C('♠', 13), C('♣', 13), C('♠', 11), C('♦', 13), C('♥', 11), C('♥', 9), C('♥', 3),
      C('♥', 13), C('♦', 8), C('♣', 14), C('♦', 14), C('♦', 9), C('♠', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'E', isAuto: false }],
      capturedCards: { S: [], E: [PIG], N: [], W: [] },
      trickNumber: 5,
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♦', 14));
    expect(decision.reason).not.toContain('接到自家墩');
  });

  it('uses ♠K at the first spade chance instead of a small spade', () => {
    /*
     * 西家亮猪、南家亮变；北家第一墩跟♣7，第二墩南家领♠7、东家跟♠6，北家
     * 手里有♠K/♠10/♠4/♠2。旧线北家先跟♠4“小黑心”，到第4墩才领♠K，即
     * “第一张不用K、第二张才用♠K”。新规则在第一次黑桃机会就锁♠K接猪：不能
     * 让亮猪继续留在西家，也不能让它漂给亮变（×4）的南家。
     */
    const hand = [
      C('♠', 4), C('♥', 14), C('♠', 13), C('♦', 10), C('♥', 8), C('♣', 11),
      C('♠', 10), C('♦', 9), C('♠', 2), C('♦', 2), C('♥', 2), C('♦', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand.filter((card) => cardSuit(card) === '♠'),
      currentTrick: [
        { seat: 'S', card: C('♠', 7) },
        { seat: 'E', card: C('♠', 6) },
      ],
      capturedCards: {
        S: [C('♣', 6), C('♣', 12), C('♣', 4), C('♣', 7)],
        E: [],
        N: [],
        W: [],
      },
      litCards: [C('♣', 10), PIG],
      revealedLights: [
        { card: C('♣', 10), seat: 'S', isAuto: false },
        { card: PIG, seat: 'W', isAuto: false },
      ],
      teamScores: { A: -880, B: -200 },
      dealNumber: 3,
      trickNumber: 2,
      playedCards: [
        { seat: 'W', card: C('♣', 6) }, { seat: 'S', card: C('♣', 12) },
        { seat: 'E', card: C('♣', 4) }, { seat: 'N', card: C('♣', 7) },
        { seat: 'S', card: C('♠', 7) }, { seat: 'E', card: C('♠', 6) },
      ],
      handCounts: { S: 11, E: 11, N: 12, W: 12 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('接到自家墩');
  });

  it('connects the enemy lit pig with ♠K while following the first spade trick', () => {
    /*
     * 同一口径的跟随侧：搭档首引♠7，我们手里有♠K/♠10/♠2，亮猪在西家。
     * 第一墩黑桃就该用♠K 接（西家若垫♠Q 由我们收 −200；不垫则白赚一墩并卸掉K），
     * 不能先跟♠4 把接猪时机拖后。
     */
    const hand = [C('♠', 13), C('♠', 10), C('♠', 2), C('♥', 6), C('♣', 4), C('♥', 2)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♠', 7) },
        { seat: 'E', card: C('♠', 6) },
      ],
      litCards: [PIG, TRANSFORMER],
      revealedLights: [
        { card: PIG, seat: 'W', isAuto: false },
        { card: TRANSFORMER, seat: 'S', isAuto: false },
      ],
      trickNumber: 2,
      playedCards: [
        { seat: 'W', card: C('♣', 6) },
        { seat: 'S', card: C('♣', 12) },
        { seat: 'E', card: C('♣', 4) },
        { seat: 'N', card: C('♣', 7) },
      ],
      handCounts: { S: 12, E: 12, N: 12, W: 12 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('接到自家墩');
  });

  it('does not connect the pig when the pig belongs to partner', () => {
    const hand = [
      C('♠', 13), C('♠', 7), C('♠', 3),
      C('♥', 5), C('♥', 9),
      C('♦', 4), C('♦', 6), C('♦', 10), C('♦', 12),
      C('♣', 4), C('♣', 7), C('♣', 9), C('♣', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'S', isAuto: false }],
      leaderSeat: 'N',
    }));
    expect(decision.reason).not.toContain('接到自家墩');
  });

  it('uses ♠K at the first own lead instead of a small spade', () => {
    /*
     * 西家亮猪，北家是「收不全红」的三张红桃手牌（♥A/♥8/♥2 加已收四张红桃）。
     * 旧逻辑第 1 张跟小黑♠、第 4 墩才领♠K，既没在第一墩接猪，又让亮变的同伴
     * 后来吃 ×4。新口径：第一次上手就用♠K 接猪，且不再有全红任务。
     */
    const hand = [C('♠', 13), C('♦', 10), C('♥', 8), C('♣', 11), C('♠', 10),
      C('♦', 9), C('♠', 2), C('♦', 2), C('♥', 2), C('♦', 12)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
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
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('接到自家墩');
    expect(decision.reason).not.toContain('争取自己收全红');
  });

  it('sheds ♠K from a double pig pen on the first spade trick (1_3_2)', () => {
    /*
     * 复盘 1_3_2 第 1 墩：北家♠7 领、西家♠4、南家♠J，东家持 ♠A K 8 5 3
     * 双猪圈。东家收不了全红，黑桃 5 张只需留一个猪圈；应在♠J 上卸♠K、
     * 保留♠A 控制。旧逻辑对所有黑桃候选都给 0 分，按中间张跟了♠8，把双
     * 猪圈一直留到中盘。
     */
    const decision = choosePlayV15(context({
      seat: 'E',
      hand: [
        C('♠', 8), C('♣', 3), C('♣', 13), C('♥', 3), C('♦', 9),
        C('♥', 10), C('♥', 7), C('♠', 5), C('♠', 3), C('♥', 11),
        C('♥', 9), C('♠', 13), C('♠', 14),
      ],
      legalCards: [C('♠', 8), C('♠', 5), C('♠', 3), C('♠', 13), C('♠', 14)],
      currentTrick: [
        { seat: 'N', card: C('♠', 7) },
        { seat: 'W', card: C('♠', 4) },
        { seat: 'S', card: C('♠', 11) },
      ],
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
      teamScores: { A: -40, B: -520 },
      roundNumber: 3,
      dealNumber: 2,
      trickNumber: 1,
      handCounts: { S: 12, E: 13, N: 12, W: 12 },
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: [
        { seat: 'N', card: C('♠', 7) },
        { seat: 'W', card: C('♠', 4) },
        { seat: 'S', card: C('♠', 11) },
      ],
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('P-66');
  });

  it('sheds ♠K under partner ♠A instead of keeping the pen to take the lit pig (1_2_5)', () => {
    /*
     * 复盘 1_2_5 第 3 墩：西家亮猪，南家已用♠A 赢着本墩，北家手里还有♠K。
     * 旧逻辑只在“猪圈能压过当前赢牌”时硬接猪，♠K 压不过♠A，于是按中间张先跟
     * ♠10；下一墩南家领♠5 时，♠K 正好压过，北家就把西家的亮猪♠Q 接进自己堆
     * （−200）。正确做法是在第一次黑桃机会就把♠K 垫在同伴的♠A 下，卸掉猪圈；
     * 之后♠Q 成为剩余最大黑桃，亮猪者自己赢墩就是窝猪 −400。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♠', 10), C('♠', 13), C('♣', 9), C('♦', 6), C('♦', 7), C('♦', 13),
        C('♣', 4), C('♣', 12), C('♠', 7), C('♠', 6), C('♣', 5),
      ],
      legalCards: [C('♠', 10), C('♠', 13), C('♠', 7), C('♠', 6)],
      currentTrick: [
        { seat: 'S', card: C('♠', 14) },
        { seat: 'E', card: C('♠', 11) },
      ],
      capturedCards: {
        S: [C('♦', 4), C('♦', 10), C('♦', 9), C('♦', 8)],
        E: [],
        N: [],
        W: [C('♥', 6), C('♥', 3), C('♥', 12), C('♥', 9)],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'W', isAuto: false }],
      teamScores: { A: -100, B: -270 },
      trickNumber: 3,
      handCounts: { S: 10, E: 10, N: 11, W: 11 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'LED', '♣': 'NOT_LED' },
      leaderSeat: 'S',
      playedCards: [
        { seat: 'E', card: C('♥', 6) }, { seat: 'N', card: C('♥', 3) },
        { seat: 'W', card: C('♥', 12) }, { seat: 'S', card: C('♥', 9) },
        { seat: 'W', card: C('♦', 4) }, { seat: 'S', card: C('♦', 10) },
        { seat: 'E', card: C('♦', 9) }, { seat: 'N', card: C('♦', 8) },
        { seat: 'S', card: C('♠', 14) }, { seat: 'E', card: C('♠', 11) },
      ],
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('卸♠K猪圈');
  });

  it('does not use ♠K to take the lit pig over a partner-won spade trick (1_2_5)', () => {
    /*
     * 同一副牌第 4 墩（实际线北家第 3 墩跟了♠10、♠K 仍在手）：南家领♠5，东家
     * 垫♦5，北家若用♠K 反超就把西家的亮猪♠Q 接进自家堆。新规则在同伴已经
     * 赢着黑桃墩、且同伴没有亮变×4 风险时，不再给猪圈接猪加分，也不硬锁接猪；
     * 北家跟小♠，让西家自己用♠Q 赢墩（窝猪 −400）或继续持猪。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♠', 13), C('♣', 9), C('♦', 6), C('♦', 7), C('♦', 13), C('♣', 4),
        C('♣', 12), C('♠', 7), C('♠', 6), C('♣', 5),
      ],
      legalCards: [C('♠', 13), C('♠', 7), C('♠', 6)],
      currentTrick: [
        { seat: 'S', card: C('♠', 5) },
        { seat: 'E', card: C('♦', 5) },
      ],
      capturedCards: {
        S: [C('♦', 4), C('♦', 10), C('♦', 9), C('♦', 8),
          C('♠', 14), C('♠', 11), C('♠', 10), C('♠', 9)],
        E: [],
        N: [],
        W: [C('♥', 6), C('♥', 3), C('♥', 12), C('♥', 9)],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'W', isAuto: false }],
      teamScores: { A: -100, B: -270 },
      trickNumber: 4,
      handCounts: { S: 9, E: 9, N: 10, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'NOT_LED' },
      leaderSeat: 'S',
      playedCards: [
        { seat: 'E', card: C('♥', 6) }, { seat: 'N', card: C('♥', 3) },
        { seat: 'W', card: C('♥', 12) }, { seat: 'S', card: C('♥', 9) },
        { seat: 'W', card: C('♦', 4) }, { seat: 'S', card: C('♦', 10) },
        { seat: 'E', card: C('♦', 9) }, { seat: 'N', card: C('♦', 8) },
        { seat: 'S', card: C('♠', 14) }, { seat: 'E', card: C('♠', 11) },
        { seat: 'N', card: C('♠', 10) }, { seat: 'W', card: C('♠', 9) },
        { seat: 'S', card: C('♠', 5) }, { seat: 'E', card: C('♦', 5) },
      ],
    }));
    expect(decision.card).not.toBe(C('♠', 13));
    expect(decision.reason).not.toContain('接到自家墩');
  });

  it('projects partner as winner when the only beating card is the opponent\u2019s lit pig', () => {
    /*
     * 西家亮了猪，所以西家手里必有♠Q；南家♠9 领出、东家垫♣10，北家缺♠。旧投影把
     * 亮猪者的♠Q 当成“必胜反超牌”，判定西家 100% 收墩，于是北家把♥K 垫给南家
     * （南家刚收下♣10，−40 变 −80）。实际上西家还有♠5，用♠Q 赢墩就是自己收亮猪
     * （窝猪 −400），西家只会跟♠5 让过 —— 投影必须把亮猪者的♠Q 排除在自愿反超之外。
     */
    const ctx = context({
      seat: 'N',
      hand: [C('♥', 13), C('♥', 14), C('♦', 9), C('♥', 3), C('♥', 6), C('♣', 5),
        C('♥', 7), C('♦', 5), C('♦', 8), C('♥', 8)],
      legalCards: [C('♥', 13), C('♥', 14), C('♦', 9), C('♥', 3), C('♥', 6), C('♣', 5),
        C('♥', 7), C('♦', 5), C('♦', 8), C('♥', 8)],
      currentTrick: [
        { seat: 'S', card: C('♠', 9) },
        { seat: 'E', card: C('♣', 10) },
      ],
      capturedCards: {
        S: [C('♠', 10), C('♠', 4), C('♠', 14), C('♠', 3), C('♣', 9), C('♣', 14), C('♣', 8), C('♣', 3)],
        E: [],
        N: [],
        W: [C('♠', 11), C('♠', 8), C('♠', 2), C('♠', 13)],
      },
      litCards: [C('♦', 11), PIG],
      revealedLights: [
        { card: C('♦', 11), seat: 'S', isAuto: false },
        { card: PIG, seat: 'W', isAuto: false },
      ],
      playedCards: [
        { seat: 'N', card: C('♠', 10) }, { seat: 'W', card: C('♠', 4) },
        { seat: 'S', card: C('♠', 14) }, { seat: 'E', card: C('♠', 3) },
        { seat: 'S', card: C('♠', 11) }, { seat: 'E', card: C('♠', 8) },
        { seat: 'N', card: C('♠', 2) }, { seat: 'W', card: C('♠', 13) },
        { seat: 'W', card: C('♣', 9) }, { seat: 'S', card: C('♣', 14) },
        { seat: 'E', card: C('♣', 8) }, { seat: 'N', card: C('♣', 3) },
        { seat: 'S', card: C('♠', 9) }, { seat: 'E', card: C('♣', 10) },
      ],
      teamScores: { A: -890, B: -250 },
      dealNumber: 4,
      trickNumber: 4,
      handCounts: { S: 9, E: 9, N: 10, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    });
    const projection = projectTrickWinner(
      ctx,
      [...ctx.currentTrick, { seat: 'N', card: C('♥', 13) }],
      new Set(ctx.playedCards?.map((play) => play.card)),
    );
    expect(projection.winner).toBe('S');
    expect(projection.probabilities.S).toBeGreaterThan(0.9);
  });

  it('never adds a big heart to the trick partner just won with the transformer', () => {
    /*
     * 南家用♠9 收下东家的♣10（变压器），北家缺♠垫牌。旧逻辑误判西家会用
     * 亮猪♠Q 反超，把♥K（−40，被南家×2 → −80）垫给同伴。新逻辑：南家收墩，
     * 北家保红桃（自己还在收全红），垫方片。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [C('♥', 13), C('♥', 14), C('♦', 9), C('♥', 3), C('♥', 6), C('♣', 5),
        C('♥', 7), C('♦', 5), C('♦', 8), C('♥', 8)],
      legalCards: [C('♥', 13), C('♥', 14), C('♦', 9), C('♥', 3), C('♥', 6), C('♣', 5),
        C('♥', 7), C('♦', 5), C('♦', 8), C('♥', 8)],
      currentTrick: [
        { seat: 'S', card: C('♠', 9) },
        { seat: 'E', card: C('♣', 10) },
      ],
      capturedCards: {
        S: [C('♠', 10), C('♠', 4), C('♠', 14), C('♠', 3), C('♣', 9), C('♣', 14), C('♣', 8), C('♣', 3)],
        E: [],
        N: [],
        W: [C('♠', 11), C('♠', 8), C('♠', 2), C('♠', 13)],
      },
      litCards: [C('♦', 11), PIG],
      revealedLights: [
        { card: C('♦', 11), seat: 'S', isAuto: false },
        { card: PIG, seat: 'W', isAuto: false },
      ],
      playedCards: [
        { seat: 'N', card: C('♠', 10) }, { seat: 'W', card: C('♠', 4) },
        { seat: 'S', card: C('♠', 14) }, { seat: 'E', card: C('♠', 3) },
        { seat: 'S', card: C('♠', 11) }, { seat: 'E', card: C('♠', 8) },
        { seat: 'N', card: C('♠', 2) }, { seat: 'W', card: C('♠', 13) },
        { seat: 'W', card: C('♣', 9) }, { seat: 'S', card: C('♣', 14) },
        { seat: 'E', card: C('♣', 8) }, { seat: 'N', card: C('♣', 3) },
        { seat: 'S', card: C('♠', 9) }, { seat: 'E', card: C('♣', 10) },
      ],
      teamScores: { A: -890, B: -250 },
      dealNumber: 4,
      trickNumber: 4,
      handCounts: { S: 9, E: 9, N: 10, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(cardSuit(decision.card)).toBe('♦');
    expect(decision.reason).not.toContain('把♥K送给敌方');
  });

  it('keeps ♣10 instead of donating it to partner while partner still has hidden scoring cards', () => {
    /*
     * Deal 1_4_3 trick 2: West leads ♣8, partner South's ♣K is winning, East
     * follows ♣Q and North holds ♣10 plus nine unknown cards. South's visible
     * pile is empty, but that does not prove a solo transformer: South may
     * still hold hearts. Donating ♣10 here doubled South's later negative
     * pile. Keep the transformer and follow with a low club.
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        TRANSFORMER, C('♥', 5), C('♣', 3), C('♠', 4), C('♥', 7), C('♥', 3),
        C('♠', 5), C('♠', 2), C('♥', 8), C('♣', 9), C('♠', 3), C('♣', 7),
      ],
      legalCards: [TRANSFORMER, C('♣', 3), C('♣', 9), C('♣', 7)],
      currentTrick: [
        { seat: 'W', card: C('♣', 8) },
        { seat: 'S', card: C('♣', 13) },
        { seat: 'E', card: C('♣', 12) },
      ],
      capturedCards: {
        S: [],
        E: [],
        N: [],
        W: [C('♦', 10), C('♦', 6), C('♦', 9), C('♦', 12)],
      },
      litCards: [C('♥', 14), C('♦', 11)],
      revealedLights: [
        { card: C('♥', 14), seat: 'E', isAuto: false },
        { card: C('♦', 11), seat: 'W', isAuto: false },
      ],
      redDoubled: true,
      teamScores: { A: -190, B: -130 },
      dealNumber: 3,
      trickNumber: 2,
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      leaderSeat: 'W',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [
        { seat: 'S', card: C('♦', 10) }, { seat: 'E', card: C('♦', 6) },
        { seat: 'N', card: C('♦', 9) }, { seat: 'W', card: C('♦', 12) },
        { seat: 'W', card: C('♣', 8) }, { seat: 'S', card: C('♣', 13) },
        { seat: 'E', card: C('♣', 12) },
      ],
    }));
    expect(decision.card).not.toBe(TRANSFORMER);
    expect(decision.reason).not.toContain('己方独拿变压器为正');
  });

  it('keeps hearts when partner leads but a later opponent can still overtake', () => {
    /*
     * Deal 1_4_3 trick 3: partner South leads ♦7, East follows ♦5, North is
     * void. West still acts and holds the lit ♦J, so South's ♦7 will not
     * hold. Dumping ♥5 there gives the heart to West and removes it from any
     * partner all-red. With safe spade/club discards available, wait instead
     * of committing a heart before the trick is decided.
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♥', 5), C('♣', 3), C('♠', 4), C('♥', 7), C('♥', 3),
        C('♠', 5), C('♠', 2), C('♥', 8), C('♣', 9), C('♠', 3), C('♣', 7),
      ],
      legalCards: [
        C('♥', 5), C('♣', 3), C('♠', 4), C('♥', 7), C('♥', 3),
        C('♠', 5), C('♠', 2), C('♥', 8), C('♣', 9), C('♠', 3), C('♣', 7),
      ],
      currentTrick: [
        { seat: 'S', card: C('♦', 7) },
        { seat: 'E', card: C('♦', 5) },
      ],
      capturedCards: {
        S: [C('♣', 8), C('♣', 13), C('♣', 12), TRANSFORMER],
        E: [],
        N: [],
        W: [C('♦', 10), C('♦', 6), C('♦', 9), C('♦', 12)],
      },
      litCards: [C('♥', 14), C('♦', 11)],
      revealedLights: [
        { card: C('♥', 14), seat: 'E', isAuto: false },
        { card: C('♦', 11), seat: 'W', isAuto: false },
      ],
      redDoubled: true,
      teamScores: { A: -190, B: -130 },
      dealNumber: 3,
      trickNumber: 3,
      handCounts: { S: 10, E: 10, N: 11, W: 11 },
      leaderSeat: 'S',
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [
        { seat: 'S', card: C('♦', 10) }, { seat: 'E', card: C('♦', 6) },
        { seat: 'N', card: C('♦', 9) }, { seat: 'W', card: C('♦', 12) },
        { seat: 'W', card: C('♣', 8) }, { seat: 'S', card: C('♣', 13) },
        { seat: 'E', card: C('♣', 12) }, { seat: 'N', card: TRANSFORMER },
        { seat: 'S', card: C('♦', 7) }, { seat: 'E', card: C('♦', 5) },
      ],
    }));
    expect(cardSuit(decision.card)).not.toBe('♥');
  });

  it('sheds the boss heart when partner leads a boss into our void (P-60)', () => {
    /*
     * 同伴用♠A（已无更大黑桃）领出，我们缺♠，本墩由同伴稳收。手里♥A/6/2
     * 加两张方片，红桃已不可能收齐，且红桃已被他人收过。旧逻辑按 P-24
     * “不垫同伴负分”保留♥A，先垫♥2，下一墩红桃领出时反而被迫用♥A 收红。
     * P-60：同伴的必得张是明确的邀垫，先把♥A 卸给同伴，队内转移 −50，
     * 留下♥6/♥2 作安全垫，比以后自己吃一轮红桃更安全。
     */
    const hand = [C('♥', 14), C('♥', 6), C('♥', 2), C('♦', 12), C('♦', 5)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♠', 14) },
        { seat: 'E', card: C('♣', 4) },
        { seat: 'W', card: C('♣', 3) },
      ],
      capturedCards: { S: [C('♥', 13)], E: [], N: [], W: [] },
      trickNumber: 8,
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 14));
    expect(decision.reason).toContain('P-60');
    expect(decision.reason).not.toContain('避免把负分送给同伴');
  });

  it('applies P-60 in third seat when partner\u2019s lead is publicly boss', () => {
    /*
     * 同一规则在第三家也成立：同伴领♠10，全部更大的黑桃（J/Q/K/A）已公开
     * 打出，西家即使还有黑桃也反超不了；同伴收墩概率为 1。北家缺♠，此时
     * ♥A 不再是“等以后卖”的控制张，而是下一轮红桃会被迫打出的责任张。
     */
    const hand = [C('♥', 14), C('♥', 6), C('♥', 2), C('♦', 12), C('♦', 5), C('♦', 4)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'S', card: C('♠', 10) },
        { seat: 'E', card: C('♣', 14) },
      ],
      capturedCards: {
        S: [C('♠', 11), C('♠', 12), C('♠', 13), C('♠', 14), C('♥', 13)],
        E: [],
        N: [],
        W: [],
      },
      trickNumber: 8,
      handCounts: { S: 5, E: 5, N: 6, W: 6 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 14));
    expect(decision.reason).toContain('P-60');
  });

  it('does not apply P-60 when an opponent owns the trick', () => {
    /*
     * 同一手牌，但领出者换成东家、本墩由敌方收。P-60 只适用于“同伴领出
     * 必得张并邀我垫牌”的场景；敌方赢墩时是否垫♥A 仍由 P-24/P-55 的
     * 卖负分与保护判断决定，不能套用同伴邀垫的正分。
     */
    const hand = [C('♥', 14), C('♥', 6), C('♥', 2), C('♦', 12), C('♦', 5)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [
        { seat: 'E', card: C('♠', 14) },
        { seat: 'W', card: C('♣', 4) },
        { seat: 'S', card: C('♣', 3) },
      ],
      capturedCards: { S: [C('♥', 13)], E: [], N: [], W: [] },
      trickNumber: 8,
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'E',
    }));
    expect(decision.reason).not.toContain('P-60');
  });

  it('dumps the pig first when it is the last spade in hand', () => {
    /*
     * 无亮牌残局：东家 ♦7 领出，北家缺♦，手里只剩 ♥K/♠Q/♥9。旧逻辑认为
     * “南家有 50% 可能用♦K 收墩”，把垫猪算成 −60，于是先垫 ♥K（−40），
     * 下一墩东家领♠J 时北家被迫用♠Q 收猪（−100）。实际留着这张唯一黑桃不是
     * “等更好的时机”，而是等对手下一墩用一张小于♠Q 的黑桃把你逼上 Q —— 先垫猪
     * 严格更优。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [C('♥', 13), PIG, C('♥', 9)],
      legalCards: [C('♥', 13), PIG, C('♥', 9)],
      currentTrick: [{ seat: 'E', card: C('♦', 7) }],
      playedCards: [
        { seat: 'S', card: C('♦', 14) }, { seat: 'E', card: C('♦', 8) },
        { seat: 'N', card: C('♦', 11) }, { seat: 'W', card: C('♦', 3) },
        { seat: 'S', card: C('♦', 4) }, { seat: 'E', card: C('♦', 6) },
        { seat: 'N', card: C('♦', 12) }, { seat: 'W', card: C('♦', 10) },
        { seat: 'W', card: C('♦', 9) }, { seat: 'E', card: C('♦', 7) },
      ],
      teamScores: { A: 40, B: -180 },
      dealNumber: 3,
      trickNumber: 11,
      handCounts: { S: 3, E: 2, W: 3, N: 3 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(PIG);
    expect(decision.reason).toContain('唯一黑桃');
  });

  it('keeps the pig when it still has another spade to duck with', () => {
    /* 手里还有第二张黑桃时，猪可以留到更好时机，不走“唯一黑桃”分支。 */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [C('♥', 13), PIG, C('♠', 2), C('♥', 9)],
      legalCards: [C('♥', 13), PIG, C('♠', 2), C('♥', 9)],
      currentTrick: [{ seat: 'E', card: C('♦', 7) }],
      playedCards: [
        { seat: 'S', card: C('♦', 14) }, { seat: 'E', card: C('♦', 8) },
        { seat: 'N', card: C('♦', 11) }, { seat: 'W', card: C('♦', 3) },
        { seat: 'S', card: C('♦', 4) }, { seat: 'E', card: C('♦', 6) },
        { seat: 'N', card: C('♦', 12) }, { seat: 'W', card: C('♦', 10) },
        { seat: 'W', card: C('♦', 9) }, { seat: 'E', card: C('♦', 7) },
      ],
      teamScores: { A: 40, B: -180 },
      dealNumber: 3,
      trickNumber: 11,
      handCounts: { S: 3, E: 2, W: 3, N: 4 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'E',
    }));
    expect(decision.reason).not.toContain('唯一黑桃');
  });

  it('does not volunteer for the pig when we hold the lit transformer ourselves', () => {
    /*
     * 我们自己带亮变时，接猪会被 ×4 放大；这时把猪留给同伴反而更便宜。
     */
    const hand = [
      C('♠', 13), C('♠', 7), C('♠', 3),
      C('♥', 5), C('♥', 9),
      C('♦', 4), C('♦', 6), C('♦', 10), C('♦', 12),
      C('♣', 10), C('♣', 7), C('♣', 9), C('♣', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      litCards: [PIG, TRANSFORMER],
      revealedLights: [
        { card: PIG, seat: 'E', isAuto: false },
        { card: TRANSFORMER, seat: 'N', isAuto: false },
      ],
      leaderSeat: 'N',
    }));
    expect(decision.reason).not.toContain('接到自家墩');
  });

  it('keeps ♠K for a live slam instead of connecting the pig', () => {
    const hearts = Array.from({ length: 13 }, (_, index) => C('♥', index + 2));
    const hand = [C('♠', 13), C('♠', 7), C('♠', 3)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards: { S: [], E: [], N: hearts, W: [] },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'E', isAuto: false }],
      handCounts: { S: 3, E: 3, N: 3, W: 3 },
      trickNumber: 11,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'N',
    }));
    expect(decision.card).not.toBe(C('♠', 13));
    expect(decision.reason).not.toContain('跑猪圈');
  });

  it('reads partner 2 as a suit-void signal and leads that suit', () => {
    const completed: readonly TrickPlay[] = [
      { seat: 'E', card: C('♣', 7) },
      { seat: 'W', card: C('♣', 8) },
      { seat: 'N', card: C('♣', 2) },
    ];
    const hand = [C('♣', 9), C('♣', 4), C('♠', 5), C('♠', 6), C('♦', 5), C('♦', 6), C('♥', 9), C('♥', 10), C('♥', 11)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'N', isAuto: false }],
      playedCards: completed,
      capturedCards: { S: [], E: [], N: [], W: [...completed.map(({ card }) => card)] },
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
    }));
    expect(cardSuit(decision.card)).toBe('♣');
    expect(decision.reason).toContain('末张');
  });

  it('avoids a non-last 2 when a same-suit alternative is equal', () => {
    const currentTrick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 13) },
      { seat: 'E', card: C('♠', 4) },
      { seat: 'N', card: C('♠', 5) },
    ];
    const hand = [C('♠', 2), C('♠', 3), C('♥', 5)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♠', 2), C('♠', 3)],
      currentTrick,
      handCounts: { S: 2, E: 2, N: 2, W: 3 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♠', 3));
  });

  it('plays ♠3 before ♠2 when keeping the 2 as the last-card signal (1_3_5)', () => {
    /*
     * 1_3_5 第10墩：同伴北家♠4 已赢墩，南家持♠A/3/2 只需跟小。♠3 是剩余
     * 次顶张，动态层会因“损失次顶张控制”给它一点降权，旧逻辑因此更愿意先垫
     * ♠2；但同门仍有♠A/♠3，先出2会让同伴误读成“黑桃已到最后一张”。P-51
     * 要求连张先出较大一张，把2留到真正的末张。
     */
    const decision = choosePlayV15(context({
      seat: 'S',
      hand: [C('♠', 2), C('♦', 14), C('♠', 14), C('♠', 3)],
      legalCards: [C('♠', 2), C('♠', 14), C('♠', 3)],
      currentTrick: [
        { seat: 'N', card: C('♠', 4) },
        { seat: 'W', card: C('♦', 4) },
      ],
      capturedCards: {
        S: [],
        E: [],
        N: [
          C('♠', 13), C('♠', 12), C('♠', 11), C('♠', 10), C('♠', 9),
          C('♠', 8), C('♠', 7), C('♠', 6), C('♠', 5),
        ],
        W: [],
      },
      teamScores: { A: -370, B: 180 },
      roundNumber: 3,
      dealNumber: 5,
      trickNumber: 10,
      handCounts: { S: 4, E: 4, N: 3, W: 3 },
      leaderSeat: 'N',
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♠', 3));
    expect(decision.reason).toContain('连张先出较大一张');
  });

  it('keeps a non-last 2 when it is the only losing play', () => {
    const currentTrick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 13) },
      { seat: 'E', card: C('♠', 4) },
      { seat: 'N', card: PIG },
    ];
    const hand = [C('♠', 14), C('♠', 2)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: hand,
      currentTrick,
      trickNumber: 2,
    }));
    expect(decision.card).toBe(C('♠', 2));
    expect(decision.reason).toContain('2字约定战术例外');
  });
});

describe('V1.5.2 全红探路与破全红（P-13/P-14/P-30）', () => {
  const completedFirstThree: readonly TrickPlay[] = [
    { seat: 'E', card: C('♣', 8) }, { seat: 'N', card: C('♣', 5) },
    { seat: 'W', card: C('♣', 7) }, { seat: 'S', card: C('♣', 11) },
    { seat: 'S', card: C('♣', 9) }, { seat: 'E', card: C('♣', 4) },
    { seat: 'N', card: C('♣', 12) }, { seat: 'W', card: C('♣', 14) },
    { seat: 'W', card: C('♠', 8) }, { seat: 'S', card: C('♠', 9) },
    { seat: 'E', card: C('♠', 5) }, { seat: 'N', card: C('♠', 7) },
  ];
  const capturedAfterThree = {
    S: [
      C('♣', 11), C('♣', 8), C('♣', 5), C('♣', 7),
      C('♠', 9), C('♠', 8), C('♠', 5), C('♠', 7),
    ],
    E: [],
    N: [],
    W: [C('♣', 14), C('♣', 9), C('♣', 4), C('♣', 12)],
  };
  const heartTrick: readonly TrickPlay[] = [
    { seat: 'S', card: C('♥', 7) },
    { seat: 'E', card: C('♥', 5) },
  ];

  it('probes the lit-heart full red with ♥10 instead of cashing ♥K', () => {
    /*
     * 亮红残局：北家亮♥A，南家♥7领、东家♥5跟。北家持♥K/♥A/♥10，
     * 应先用♥10探路，而不是♥K：
     *   - 西家放行 → 北家赢下，剩♥A/♥K可拔，收全红；
     *   - 西家盖过 → 西家吃红桃负分，北家留♥A/♥K安全脱手。
     * 若先出♥K，西家可用♥4让过保留♥J，之后♥10被♥J抓走，全红断掉。
     */
    const hand = [
      C('♥', 13), C('♥', 3), C('♦', 5), C('♥', 14), C('♥', 6),
      C('♠', 10), C('♥', 2), C('♥', 10), C('♠', 11), C('♠', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: [C('♥', 13), C('♥', 14), C('♥', 10), C('♥', 6), C('♥', 3), C('♥', 2)],
      currentTrick: heartTrick,
      capturedCards: capturedAfterThree,
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'N', isAuto: false }],
      redDoubled: true,
      playedCards: [...completedFirstThree, ...heartTrick],
      handCounts: { S: 9, E: 9, N: 10, W: 10 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 10));
    expect(decision.reason).toContain('探路');
  });

  it('probes ♥A/K/8/5/4 with the third-high heart before cashing the tops', () => {
    /*
     * 1_1_3 第1墩：东家亮♥A，持♥A/K/8/5/4。旧逻辑因为“还没收到红桃”就直接
     * 拔♥K，再拔♥A，最后♥4 被对手白拿；三个顶张换两墩，全红当场断掉。
     * ♥A/K/8/5/4 不是高概率全红，正确顺序是先用第三大的♥8过关：被盖就
     * 放弃全红并保留♥A/K 安全脱手，过关再拔A/K。
     */
    const hand = [
      C('♥', 13), C('♥', 14), C('♥', 4), C('♣', 10), C('♦', 11),
      C('♠', 10), C('♠', 11), C('♦', 10), C('♦', 6), C('♥', 5),
      C('♦', 12), C('♥', 8), C('♠', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'E',
      hand,
      legalCards: hand,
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
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    }));
    expect(decision.card).toBe(C('♥', 8));
    expect(decision.reason).toContain('第三大');
    expect(decision.reason).toContain('被盖就放弃全红');
  });

  it('covers the ♥10 probe with the lowest beating heart even while holding the transformer', () => {
    /*
     * 同一墩的西家持♥Q/♥J/♥4 与♣10（亮变），亮红已让红桃×2。只按分数，
     * 西家会为躲×2负分让♥4过去，北家随即拔♥A/♥K 收全红（+400，并可能转
     * 满贯）。P-30 硬规则要求用能压过♥10 的最小♥J 盖过——吃一墩×2红桃，
     * 换掉对方全红/满贯路线，净收益更高。
     */
    const hand = [
      C('♥', 12), C('♥', 4), C('♦', 8), C('♣', 3), C('♥', 11),
      C('♠', 6), C('♦', 6), C('♣', 10), C('♦', 13), C('♦', 11),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♥', 12), C('♥', 11), C('♥', 4)],
      currentTrick: [...heartTrick, { seat: 'N', card: C('♥', 10) }],
      capturedCards: capturedAfterThree,
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'N', isAuto: false }],
      redDoubled: true,
      playedCards: [...completedFirstThree, ...heartTrick, { seat: 'N', card: C('♥', 10) }],
      handCounts: { S: 9, E: 9, N: 9, W: 10 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'S',
    }));
    expect(decision.card).toBe(C('♥', 11));
    expect(decision.reason).toContain('果断盖过');
  });

  it('cashes a top heart after winning the probe instead of leading a small heart', () => {
    /*
     * 用户描述的“西家让过”分支：北家♥10 赢下第4墩后，必须直接拔♥A/♥K
     * 把对手红桃逼出来，再收剩下的中小红桃；旧线第5墩领♥3，被东家♥8 白拿
     * 一墩，全红当场断掉。
     */
    const hand = [
      C('♥', 13), C('♥', 3), C('♦', 5), C('♥', 14), C('♥', 6),
      C('♠', 10), C('♥', 2), C('♠', 11), C('♠', 12),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: {
        ...capturedAfterThree,
        N: [C('♥', 7), C('♥', 5), C('♥', 10), C('♥', 4)],
      },
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'N', isAuto: false }],
      redDoubled: true,
      playedCards: [
        ...completedFirstThree,
        { seat: 'S', card: C('♥', 7) },
        { seat: 'E', card: C('♥', 5) },
        { seat: 'N', card: C('♥', 10) },
        { seat: 'W', card: C('♥', 4) },
      ],
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      trickNumber: 5,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      leaderSeat: 'N',
    }));
    expect([C('♥', 14), C('♥', 13)]).toContain(decision.card);
    expect(decision.reason).toContain('收全红');
  });

  it('cashes the remaining top heart after the probe instead of switching suits', () => {
    /*
     * 持♥A/K/J/4/3，先拔♥K、再用♥J 过关后，手里只剩♥A/4/3。此时不能因为
     * ♥A 是自己亮的货就改走♣/♦：旁门一交出去，低红桃会被对手的大红桃白拿。
     * 正确是继续兑现♥A，把对手剩余红桃全部逼出，再收低红桃。
     */
    const played: readonly TrickPlay[] = [
      { seat: 'E', card: C('♠', 9) },
      { seat: 'N', card: C('♠', 10) },
      { seat: 'W', card: C('♠', 14) },
      { seat: 'S', card: C('♠', 11) },
      { seat: 'W', card: C('♥', 13) },
      { seat: 'S', card: C('♥', 5) },
      { seat: 'E', card: C('♥', 7) },
      { seat: 'N', card: C('♥', 12) },
      { seat: 'W', card: C('♥', 11) },
      { seat: 'S', card: C('♥', 6) },
      { seat: 'E', card: C('♥', 10) },
      { seat: 'N', card: C('♥', 8) },
    ];
    const hand = [
      C('♠', 12), C('♥', 14), C('♥', 4), C('♥', 3), C('♦', 14),
      C('♦', 12), C('♣', 13), C('♣', 12), C('♣', 10), C('♣', 7),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: { S: [], E: [], N: [], W: [...played.map((play) => play.card)] },
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'W', isAuto: false }],
      playedCards: played,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      leaderSeat: 'W',
    }));
    expect(decision.card).toBe(C('♥', 14));
    expect(decision.reason).toContain('先兑现♥A');
  });

  it('finishes the full red with the lowest heart that no unseen heart can beat', () => {
    /*
     * 2_3_3 第4墩：北家已收10张红桃，手里只剩♥7/♥3，外面只剩♥4。
     * 先领♥3 会被西家♥4 压过，全红当场断掉；正确是领♥7，西家♥4 跟不出，
     * 北家收下这一墩，下一墩♥3 自然收齐。旧逻辑给所有“继续红桃”同分，
     * 帮助同伴卖亮猪的分支又把最低♥3 抬到 480，直接盖过全红。
     */
    const played: readonly TrickPlay[] = [
      { seat: 'N', card: C('♥', 12) }, { seat: 'W', card: C('♥', 11) },
      { seat: 'S', card: C('♥', 10) }, { seat: 'E', card: C('♥', 5) },
      { seat: 'N', card: C('♥', 14) }, { seat: 'W', card: C('♥', 6) },
      { seat: 'S', card: C('♣', 13) }, { seat: 'E', card: C('♥', 9) },
      { seat: 'N', card: C('♥', 13) }, { seat: 'W', card: C('♥', 8) },
      { seat: 'S', card: C('♣', 11) }, { seat: 'E', card: C('♥', 2) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♥', 3), C('♠', 9), C('♣', 3), C('♥', 7), C('♦', 9),
        C('♠', 13), C('♦', 8), C('♦', 2), C('♦', 13), C('♦', 11),
      ],
      legalCards: [
        C('♥', 3), C('♠', 9), C('♣', 3), C('♥', 7), C('♦', 9),
        C('♠', 13), C('♦', 8), C('♦', 2), C('♦', 13), C('♦', 11),
      ],
      capturedCards: {
        S: [],
        E: [],
        N: [
          C('♥', 12), C('♥', 11), C('♥', 10), C('♥', 5),
          C('♥', 14), C('♥', 6), C('♣', 13), C('♥', 9),
          C('♥', 13), C('♥', 8), C('♣', 11), C('♥', 2),
        ],
        W: [],
      },
      litCards: [PIG, SHEEP, C('♥', 14), TRANSFORMER],
      revealedLights: [
        { card: PIG, seat: 'S', isAuto: false },
        { card: SHEEP, seat: 'N', isAuto: false },
        { card: C('♥', 14), seat: 'N', isAuto: false },
        { card: TRANSFORMER, seat: 'W', isAuto: true },
      ],
      redDoubled: true,
      teamScores: { A: -100, B: 160 },
      roundNumber: 3,
      dealNumber: 3,
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      playedCards: played,
      handCounts: { S: 10, E: 10, N: 10, W: 10 },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♥', 7));
    expect(decision.reason).toContain('剩余未现红桃都压不过');
    expect(decision.reason).not.toContain('缺门垫猪');
  });

  it('probes with ♥J after cashing a top heart with ♥A/K/J/x/x', () => {
    /*
     * 上一墩♥K 已经赢下、对手的♥Q 也已打出：此时手里剩♥A/J/4/3，第三大的
     * 探路张变成♥J。应先领♥J 过关，而不是领♥3 把领牌权交出去；♥J 过关后
     * 再拔♥A，剩下的低红桃在对手缺门后自然收齐。
     */
    const played: readonly TrickPlay[] = [
      { seat: 'E', card: C('♠', 9) },
      { seat: 'N', card: C('♠', 10) },
      { seat: 'W', card: C('♠', 14) },
      { seat: 'S', card: C('♠', 11) },
      { seat: 'W', card: C('♥', 13) },
      { seat: 'S', card: C('♥', 6) },
      { seat: 'E', card: C('♥', 7) },
      { seat: 'N', card: C('♥', 12) },
    ];
    const hand = [
      C('♠', 12), C('♥', 14), C('♥', 11), C('♥', 4), C('♥', 3),
      C('♦', 14), C('♦', 12), C('♣', 13), C('♣', 12), C('♣', 10),
      C('♣', 7),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards: { S: [], E: [], N: [], W: [...played.map((play) => play.card)] },
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'W', isAuto: false }],
      playedCards: played,
      handCounts: { S: 11, E: 11, N: 11, W: 11 },
      trickNumber: 3,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      leaderSeat: 'W',
    }));
    expect(decision.card).toBe(C('♥', 11));
    expect(decision.reason).toContain('过关');
  });

  it('stops probing and follows small once an opponent has already beaten ♥J', () => {
    /*
     * 持♥A/K/J/4/3 等对手开红桃，但下家直接打出♥Q：♥J 已经不可能过关，
     * 再出♥J 只会把探路张一起送掉。此时立即跟最小红桃，保留♥A/♥K 安全脱手。
     */
    const hand = [
      C('♥', 14), C('♥', 13), C('♥', 11), C('♥', 4), C('♥', 3),
      C('♠', 12), C('♦', 14), C('♦', 12), C('♣', 13), C('♣', 12),
      C('♣', 7),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♥', 14), C('♥', 13), C('♥', 11), C('♥', 4), C('♥', 3)],
      currentTrick: [
        { seat: 'E', card: C('♥', 7) },
        { seat: 'N', card: C('♥', 12) },
      ],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [C('♥', 14)],
      revealedLights: [{ card: C('♥', 14), seat: 'W', isAuto: false }],
      playedCards: [
        { seat: 'E', card: C('♥', 7) },
        { seat: 'N', card: C('♥', 12) },
      ],
      handCounts: { S: 12, E: 12, N: 12, W: 11 },
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      leaderSeat: 'E',
    }));
    expect(decision.card).toBe(C('♥', 3));
    expect(decision.reason).toContain('后续跟小');
  });

  it('follows small after the full-red probe has been broken', () => {
    /*
     * 探路♥J 被对手♥Q 盖过之后，手里只剩♥A/4/3，而未现红桃里还有♥10/9 等，
     * 贪心配对已经走不完，全红计划应当消失；此时跟红桃只走小牌，不再用♥A
     * 去收一墩负分。
     */
    const played: readonly TrickPlay[] = [
      { seat: 'W', card: C('♥', 13) },
      { seat: 'S', card: C('♥', 6) },
      { seat: 'E', card: C('♥', 7) },
      { seat: 'N', card: C('♥', 10) },
      { seat: 'W', card: C('♥', 11) },
      { seat: 'S', card: C('♥', 5) },
      { seat: 'E', card: C('♥', 8) },
      { seat: 'N', card: C('♥', 12) },
    ];
    const hand = [
      C('♥', 14), C('♥', 4), C('♥', 3), C('♠', 12), C('♦', 14),
      C('♦', 12), C('♣', 13), C('♣', 12), C('♣', 7),
    ];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♥', 14), C('♥', 4), C('♥', 3)],
      currentTrick: [{ seat: 'N', card: C('♥', 2) }],
      capturedCards: {
        S: [],
        E: [],
        N: [C('♥', 11), C('♥', 5), C('♥', 8), C('♥', 12)],
        W: [C('♥', 13), C('♥', 6), C('♥', 7), C('♥', 10)],
      },
      playedCards: played,
      handCounts: { S: 9, E: 9, N: 9, W: 9 },
      trickNumber: 4,
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      leaderSeat: 'N',
    }));
    expect([C('♥', 4), C('♥', 3)]).toContain(decision.card);
    expect(decision.reason).not.toContain('争取自己收全红');
  });

  it('takes the transformer on trick 4 of the 1_2_1 clear-short-suit sheep route', () => {
    /*
     * 复盘 1_2_1 第4墩：东家♣8 领，北家持♣9/♣10，同时握亮猪♠Q 与同伴
     * 南家的亮羊♦J。北家应先落♣10（短套清空、放大后续羊分），而不是先
     * 打♣9 把变压器留到下一轮漂给敌方。旧逻辑把“自己将赢墩”误判成“把
     * ♣10 送给同伴”，给了 −120 的同伴未知风险罚分。
     */
    const completed: readonly TrickPlay[] = [
      { seat: 'E', card: C('♠', 6) }, { seat: 'N', card: C('♠', 10) },
      { seat: 'W', card: C('♠', 14) }, { seat: 'S', card: C('♠', 11) },
      { seat: 'W', card: C('♠', 8) }, { seat: 'S', card: C('♠', 7) },
      { seat: 'E', card: C('♠', 3) }, { seat: 'N', card: C('♠', 9) },
      { seat: 'N', card: C('♦', 10) }, { seat: 'W', card: C('♦', 7) },
      { seat: 'S', card: C('♦', 9) }, { seat: 'E', card: C('♦', 12) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♣', 9), C('♠', 4), C('♠', 5), C('♦', 14), C('♥', 3),
        C('♣', 10), C('♥', 2), C('♥', 14), C('♠', 13), PIG,
      ],
      legalCards: [C('♣', 9), C('♣', 10)],
      currentTrick: [{ seat: 'E', card: C('♣', 8) }],
      litCards: [SHEEP, PIG],
      revealedLights: [
        { card: SHEEP, seat: 'S', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      roundNumber: 2,
      trickNumber: 4,
      handCounts: { S: 9, E: 9, N: 10, W: 9 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'E',
      playedCards: completed,
    }));
    expect(decision.card).toBe(C('♣', 10));
    expect(decision.reason).toContain('主动落♣10');
  });

  it('clears a side-suit throw-in threat before cashing a low-heart exit (1_2_1)', () => {
    /*
     * 复盘 1_2_1 第8墩：北家仍握亮猪♠Q、♥A/3/2 和最后一张♣10。此时 ♣ 仍
     * 可被敌方低牌领出把北家投入，若先打♥3“脱手”，随后就会被草花/黑桃
     * 反复逼回领出权，最后自收猪。P-68 要求先打出最后一张♣（消除投入
     * 路线），再考虑红桃脱手；♥A 在投入风险清除前绝不能垫出。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [C('♥', 3), C('♣', 10), C('♥', 2), C('♥', 14), C('♠', 13), C('♠', 12)],
      legalCards: [C('♥', 3), C('♣', 10), C('♥', 2), C('♥', 14), C('♠', 13), C('♠', 12)],
      litCards: [SHEEP, PIG],
      revealedLights: [
        { card: SHEEP, seat: 'S', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      capturedCards: { S: [], E: [], N: [SHEEP], W: [] },
      roundNumber: 2,
      trickNumber: 8,
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♣', 10));
    expect(decision.reason).toContain('P-68');
  });

  it('uses the publicly boss spade to shed the lit sheep, not private ♠5 (1_2_1)', () => {
    /*
     * 复盘 1_2_1 第三轮清黑桃：北家同时持♠5/♠K/♠Q，外面的黑桃已全部打光。
     * 从北家自己的手牌看♠5 已是“最大剩余”，但同伴南家看不到♠K/♠Q，无法
     * 判断♠5 是否会被更大的黑桃压过，因而未必敢垫亮羊。P-67 要求目标性
     * 操作使用公开信息看来最确定的♠K。
     */
    const knownSpades = [
      C('♠', 2), C('♠', 3), C('♠', 4), C('♠', 6), C('♠', 7),
      C('♠', 8), C('♠', 9), C('♠', 10), C('♠', 11), C('♠', 14),
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [C('♠', 5), C('♠', 13), PIG, C('♦', 2), C('♥', 6), C('♣', 7)],
      legalCards: [
        C('♠', 5), C('♠', 13), PIG, C('♦', 2), C('♥', 6), C('♣', 7),
      ],
      litCards: [SHEEP, PIG],
      revealedLights: [
        { card: SHEEP, seat: 'S', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      playedCards: [
        { seat: 'S', card: C('♠', 2) }, { seat: 'E', card: C('♠', 3) },
        { seat: 'N', card: C('♠', 4) }, { seat: 'W', card: C('♠', 6) },
        { seat: 'S', card: C('♠', 7) }, { seat: 'E', card: C('♠', 8) },
        { seat: 'N', card: C('♠', 9) }, { seat: 'W', card: C('♠', 10) },
        { seat: 'S', card: C('♠', 11) }, { seat: 'E', card: C('♠', 14) },
      ],
      capturedCards: { S: [], E: [], N: [], W: knownSpades },
      roundNumber: 2,
      trickNumber: 6,
      handCounts: { S: 7, E: 7, N: 6, W: 7 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      leaderSeat: 'N',
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('公开最大张');
  });

  it('clears the live ♠2 with ♠K before shedding the last club (1_2_1 T6)', () => {
    /*
     * 复盘 1_2_1 理想线第6墩：T4 落♣10、T5 领♦A 收下南家亮羊♦J 后，北家仍握
     * 亮猪♠Q，外面的黑桃只剩西家♠2。若先打最后一张♣9 脱手，西家赢墩后可
     * 立刻领♠2 把北家投入：北家被迫用♠4 赢墩，随后还要领出，最终把♠Q
     * 猪收回自家。正确顺序是在仍持领出权时先用公开最大张♠K 清掉♠2，再
     * 打♣9 脱手。两墩推演只看得到♠K 本墩被垫入的红桃，看不到后续被投入
     * 自收猪的代价，因此这里用 P-68 硬锁定。
     */
    const playedSoFar: readonly TrickPlay[] = [
      { seat: 'E', card: C('♠', 6) }, { seat: 'N', card: C('♠', 10) },
      { seat: 'W', card: C('♠', 14) }, { seat: 'S', card: C('♠', 11) },
      { seat: 'W', card: C('♠', 8) }, { seat: 'S', card: C('♠', 7) },
      { seat: 'E', card: C('♠', 3) }, { seat: 'N', card: C('♠', 9) },
      { seat: 'N', card: C('♦', 10) }, { seat: 'W', card: C('♦', 7) },
      { seat: 'S', card: C('♦', 9) }, { seat: 'E', card: C('♦', 12) },
      { seat: 'E', card: C('♣', 8) }, { seat: 'N', card: C('♣', 10) },
      { seat: 'W', card: C('♣', 6) }, { seat: 'S', card: C('♣', 4) },
      { seat: 'N', card: C('♦', 14) }, { seat: 'W', card: C('♦', 8) },
      { seat: 'S', card: C('♦', 11) }, { seat: 'E', card: C('♦', 2) },
    ];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♠', 4), C('♠', 5), C('♠', 13), PIG, C('♥', 3),
        C('♥', 2), C('♥', 14), C('♣', 9),
      ],
      legalCards: [
        C('♠', 4), C('♠', 5), C('♠', 13), PIG, C('♥', 3),
        C('♥', 2), C('♥', 14), C('♣', 9),
      ],
      litCards: [SHEEP, PIG],
      revealedLights: [
        { card: SHEEP, seat: 'S', isAuto: false },
        { card: PIG, seat: 'N', isAuto: false },
      ],
      capturedCards: {
        S: [],
        E: [],
        N: [
          C('♠', 8), C('♠', 7), C('♠', 3), C('♠', 9),
          C('♣', 8), C('♣', 10), C('♣', 6), C('♣', 4),
          C('♦', 14), C('♦', 11),
        ],
        W: [],
      },
      roundNumber: 1,
      trickNumber: 6,
      handCounts: { S: 8, E: 8, N: 8, W: 8 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      leaderSeat: 'N',
      playedCards: playedSoFar,
    }));
    expect(decision.card).toBe(C('♠', 13));
    expect(decision.reason).toContain('清♠2');
  });
});

describe('V1.5.6 同伴让墩窄口径（P-20 负分集中）', () => {
  it('overtakes a partner heart when the hand cannot dodge future hearts', () => {
    /*
     * 西家♥3 领、同伴南家♥6 暂时赢墩、东家♥2 已跟，北家末家。北家红桃
     * 4 张、非红桃只剩 2 张，后面几轮必然被红桃追着走。若继续用♥5 让南家
     * 收，两家会轮流吃红桃；此时应主动用最小的赢张♥7 接过来，把负分集中
     * 到北家，让南家保持干净去领变压器。旧 P-20 会把所有反超牌一起罚，
     * 反而逼北家跟♥5。
     */
    const decision = choosePlayV15(context({
      seat: 'N',
      hand: [
        C('♥', 9), C('♥', 8), C('♥', 7), C('♥', 5),
        C('♠', 2), C('♠', 3),
      ],
      legalCards: [C('♥', 9), C('♥', 8), C('♥', 7), C('♥', 5)],
      currentTrick: [
        { seat: 'W', card: C('♥', 3) },
        { seat: 'S', card: C('♥', 6) },
        { seat: 'E', card: C('♥', 2) },
      ],
      trickNumber: 8,
      handCounts: { S: 6, E: 6, N: 6, W: 6 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
      leaderSeat: 'W',
    }));
    expect(decision.card).toBe(C('♥', 7));
    expect(decision.reason).toContain('P-20 反向');
    expect(decision.reason).not.toContain('P-20 同伴当前赢墩，让墩');
  });
});

describe('V1.5.2-lite 牌型控牌与牌序原则', () => {
  it('follows with the higher of two remaining cards first', () => {
    /*
     * 用户原则：同门只剩最后两张时先出大牌、后出小牌；不能为了拒收
     * 无分安全墩先扔掉本门最小牌♠3。
     */
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 8) },
      { seat: 'E', card: C('♠', 4) },
      { seat: 'N', card: C('♠', 9) },
    ];
    const hand = [C('♠', 14), C('♠', 3), C('♥', 2), C('♥', 3), C('♥', 4), C('♥', 5)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♠', 14), C('♠', 3)],
      currentTrick: trick,
    }));
    expect(decision.card).toBe(C('♠', 14));
    expect(decision.reason).toContain('同门只剩两张');
  });

  it('leads the higher card of a two-card suit first', () => {
    const hand = [
      C('♠', 9), C('♠', 4), C('♥', 7), C('♥', 8),
      C('♦', 7), C('♦', 8), C('♣', 7), C('♣', 8),
    ];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      trickNumber: 3,
      handCounts: { S: 8, E: 8, N: 8, W: 8 },
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♠', 9));
    expect(decision.reason).toContain('同门只剩两张');
  });

  it('leads the biggest card first when the whole suit is big (only North has hearts)', () => {
    /*
     * 只有北家还有红桃♥9/♥4，其余红桃均已公开打出/收走，属于“全大”。
     * P-51 要求先打♥9、后打♥4。
     */
    const capturedCards = {
      S: [C('♥', 2), C('♥', 5), C('♥', 8), C('♥', 11)],
      E: [C('♥', 3), C('♥', 6), C('♥', 10), C('♥', 12)],
      N: [] as CardCode[],
      W: [C('♥', 7), C('♥', 13), C('♥', 14)],
    };
    const hand = [C('♥', 9), C('♥', 4)];
    const decision = choosePlayV15(context({
      seat: 'N',
      hand,
      legalCards: hand,
      capturedCards,
      leaderSeat: 'N',
      trickNumber: 12,
      handCounts: { S: 2, E: 2, N: 2, W: 2 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♥', 9));
    expect(decision.reason).toContain('全大先大后小');
  });

  it('allows the smallest card to shed in the endgame instead of forcing high-first', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♣', 4) },
      { seat: 'E', card: C('♣', 8) },
      { seat: 'N', card: C('♣', 7) },
    ];
    const hand = [C('♣', 5), C('♣', 9), C('♠', 3), C('♥', 3)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♣', 5), C('♣', 9)],
      currentTrick: trick,
      trickNumber: 11,
      handCounts: { S: 4, E: 4, N: 4, W: 4 },
      capturedCards: {
        S: [C('♦', 14)],
        E: [],
        N: [C('♦', 13)],
        W: [],
      },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♣', 5));
  });

  it('treats an endgame safe smallest 2 as an explicit exception to the 2 signal', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♣', 4) },
      { seat: 'E', card: C('♣', 8) },
      { seat: 'N', card: C('♣', 7) },
    ];
    const hand = [C('♣', 2), C('♣', 9), C('♠', 3), C('♥', 3)];
    const decision = choosePlayV15(context({
      seat: 'W',
      hand,
      legalCards: [C('♣', 2), C('♣', 9)],
      currentTrick: trick,
      trickNumber: 11,
      handCounts: { S: 4, E: 4, N: 4, W: 4 },
      capturedCards: {
        S: [C('♦', 14)],
        E: [],
        N: [C('♦', 13)],
        W: [],
      },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♣', 2));
    expect(decision.reason).toContain('残局最小牌安全脱手避免上手');
  });

  it('keeps the sheep instead of forcing the higher card of a two-card suit onto an opponent winner', () => {
    const decision = choosePlayV15(context({
      seat: 'E',
      hand: [
        C('♦', 11), C('♦', 3), C('♥', 8), C('♥', 5),
        C('♣', 8), C('♥', 9), C('♥', 13),
      ],
      legalCards: [C('♦', 11), C('♦', 3)],
      currentTrick: [
        { seat: 'N', card: C('♦', 13) },
        { seat: 'W', card: C('♦', 6) },
        { seat: 'S', card: C('♦', 10) },
      ],
      trickNumber: 7,
      handCounts: { S: 8, E: 7, N: 7, W: 7 },
    }));
    expect(decision.card).toBe(C('♦', 3));
    expect(decision.reason).not.toContain('同门只剩两张');
  });

  it('keeps the pig instead of forcing the higher card of a two-card suit onto the current trick', () => {
    const decision = choosePlayV15(context({
      seat: 'W',
      hand: [PIG, C('♠', 3), C('♦', 2), C('♦', 4)],
      legalCards: [PIG, C('♠', 3)],
      currentTrick: [{ seat: 'N', card: C('♠', 2) }],
      trickNumber: 10,
      handCounts: { S: 6, E: 4, N: 4, W: 4 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    }));
    expect(decision.card).toBe(C('♠', 3));
    expect(decision.reason).not.toContain('同门只剩两张');
  });
});

describe('V1.5.2-lite forced-pig projection and own-lit-pig spade lock', () => {
  it('uses only pending seats in the forced-pig projection denominator', () => {
    /*
     * South leads the pig and East follows ♠3; North is next and West is
     * last. East/South still hold 10 unknown cards each, but they already
     * played this trick and cannot act again. With only ♠K/♠A unseen above
     * the pig and no ducking spades, West (2 cards) must be forced to beat
     * the pig with probability 1; counting East/South's dead slots diluted
     * West's forced probability to ~18%.
     */
    const ctx = context({
      seat: 'N',
      hand: [C('♥', 3), C('♥', 4)],
      legalCards: [C('♥', 3), C('♥', 4)],
      currentTrick: [],
      playedCards: [],
      handCounts: { S: 10, E: 10, N: 2, W: 2 },
      leaderSeat: 'S',
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const candidateTrick: readonly TrickPlay[] = [
      { seat: 'S', card: PIG },
      { seat: 'E', card: C('♠', 3) },
    ];
    const known = new Set<CardCode>([
      C('♠', 2), C('♠', 4), C('♠', 5), C('♠', 6), C('♠', 7),
      C('♠', 8), C('♠', 9), C('♠', 10), C('♠', 11),
    ]);
    const projection = projectTrickWinner(ctx, candidateTrick, known);
    expect(projection.winner).toBe('W');
    expect(projection.probabilities.W).toBeCloseTo(1, 5);
  });

  it('hard-locks ♠Q and skips lookahead when only ♠A can beat the lit pig', () => {
    const t1 = played([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = played([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const current = played([['E', C('♠', 3)]]);
    const hand = [
      C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9), C('♥', 11),
      C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4), PIG,
    ];
    const ctx = context({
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
      litCards: [PIG, TRANSFORMER],
      revealedLights: [
        { card: PIG, seat: 'N', isAuto: false },
        { card: TRANSFORMER, seat: 'E', isAuto: false },
      ],
      teamScores: { A: -520, B: -200 },
      dealNumber: 2,
      trickNumber: 3,
      leaderSeat: 'E',
      handCounts: { S: 10, E: 10, N: 11, W: 10 },
      firstLedSuitStatus: { '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    expect(shouldUseLookahead(ctx, { firstLead: buildTaskPlan(ctx).firstLead })).toBe(true);
    const plan = buildTaskPlan(ctx);
    const posture = evaluateLightingPosture(ctx.teamScores ?? { A: 0, B: 0 }, ctx.seat, ctx.dealNumber ?? 1);
    const candidates = buildCandidates(ctx, posture, plan, false);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]!.card).toBe(PIG);
    expect(candidates[0]!.reasons.join(' ')).toContain('坚决打♠Q');
    const looked = applyLookahead(ctx, plan, candidates);
    expect(looked).toEqual(candidates);
    expect(looked[0]!.reasons.join(' ')).not.toContain('固定深度推演');
  });

  it('does not hard-lock ♠Q when partner is already winning the spade trick', () => {
    const t1 = played([
      ['E', C('♠', 8)], ['N', C('♠', 10)],
      ['W', C('♠', 13)], ['S', C('♠', 5)],
    ]);
    const t2 = played([
      ['W', C('♠', 7)], ['S', C('♠', 2)],
      ['E', C('♠', 11)], ['N', C('♠', 9)],
    ]);
    const current = played([
      ['E', C('♠', 3)], ['S', C('♠', 13)],
    ]);
    const hand = [
      C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9), C('♥', 11),
      C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4), PIG,
    ];
    const ctx = context({
      seat: 'N',
      hand,
      legalCards: [C('♠', 6), C('♠', 4), PIG],
      currentTrick: current,
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [C('♠', 8), C('♠', 10), C('♠', 14), C('♠', 5)],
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
    });
    const plan = buildTaskPlan(ctx);
    const posture = evaluateLightingPosture(ctx.teamScores ?? { A: 0, B: 0 }, ctx.seat, ctx.dealNumber ?? 1);
    const candidates = buildCandidates(ctx, posture, plan, false);
    expect(candidates.some((candidate) =>
      candidate.reasons.some((reason) => reason.includes('坚决打♠Q')),
    )).toBe(false);
  });
});
