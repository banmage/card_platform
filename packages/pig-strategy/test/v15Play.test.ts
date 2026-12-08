import { describe, expect, it } from 'vitest';
import {
  MatchController,
  PIG,
  SHEEP,
  cardSuit,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { createStrategySession } from '../src/strategySession';
import { choosePlayV15 } from '../src/v15/play';
import { knownTrickWinner, projectTrickWinner } from '../src/v15/evaluate';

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
      [...ctx.currentTrick, { seat: 'N', card: PIG }],
      new Set(ctx.currentTrick.map((play) => play.card)),
    );
    expect(projection.winner).toBe('W');
    expect(projection.probability).toBeGreaterThan(0.9);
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
  }, 15_000);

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
  it('blocks an opening diamond when the sheep is lit by an opponent', () => {
    const hand = [C('♦', 9), C('♦', 8), C('♠', 5), C('♣', 6), C('♥', 5), C('♥', 8)];
    const decision = choosePlayV15(context({
      seat: 'S',
      hand,
      legalCards: hand,
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
    }));
    expect(cardSuit(decision.card)).not.toBe('♦');
    expect(decision.reason).toContain('方片闸门');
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

  it('keeps ♦A after the small-diamond declaration instead of cashing it next', () => {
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
    expect(cardSuit(decision.card)).not.toBe('♦');
    expect(decision.card).not.toBe(C('♦', 14));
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
     * `gongzhu-1_1_2`: South's first lead was ♠A, then ♠6. Only later did
     * South lead the deal's first diamond ♦9. That is not the immediate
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
