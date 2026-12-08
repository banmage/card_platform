import { describe, expect, it } from 'vitest';
import {
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { knownTrickWinner } from '../src/v15/evaluate';
import { choosePlayV15 } from '../src/v15/play';

const C = encodeCard;

/*
 * First 43 plays of `gongzhu-round-1-deal-4.json`. West is on turn at trick
 * 11 with ♣7 ♣6 ♣2; partner East lit the sheep, is publicly void in clubs and
 * still holds ♦J. South leads ♣K and already owns the trick.
 */
const PREFIX: readonly (readonly [Seat, CardCode])[] = [
  ['W', 8],
  ['S', 11],
  ['E', 10],
  ['N', 1],
  ['S', 4],
  ['E', 7],
  ['N', 2],
  ['W', 3],
  ['E', 42],
  ['N', 48],
  ['W', 46],
  ['S', 41],
  ['N', 20],
  ['W', 18],
  ['S', 19],
  ['E', 16],
  ['N', 22],
  ['W', 15],
  ['S', 21],
  ['E', 24],
  ['E', 17],
  ['N', 13],
  ['W', 25],
  ['S', 14],
  ['W', 9],
  ['S', 26],
  ['E', 5],
  ['N', 12],
  ['N', 47],
  ['W', 45],
  ['S', 49],
  ['E', 6],
  ['S', 36],
  ['E', 37],
  ['N', 34],
  ['W', 32],
  ['E', 31],
  ['N', 33],
  ['W', 0],
  ['S', 38],
  ['S', 50],
  ['E', 27],
  ['N', 28],
];

function context(): PlayDecisionContext {
  const playedCards: TrickPlay[] = PREFIX.map(([seat, card]) => ({ seat, card }));
  const completed = playedCards.slice(0, 40);
  const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  for (let index = 0; index + 3 < completed.length; index += 4) {
    const trick = completed.slice(index, index + 4);
    capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
  }
  const hand = [C('♣', 7), C('♣', 6), C('♣', 2)];
  return {
    seat: 'W',
    hand,
    legalCards: hand,
    currentTrick: playedCards.slice(40),
    capturedCards,
    litCards: [SHEEP],
    redDoubled: false,
    teamScores: { A: -310, B: -130 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 4,
    trickNumber: 11,
    firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    playedCards,
    handCounts: { S: 2, E: 2, N: 2, W: 3 },
    leaderSeat: 'S',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 1 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
  };
}

describe('V1.5 endgame sheep capture', () => {
  it('keeps the boss club and dumps the 2 when partner still owns the lit sheep', () => {
    /*
     * South's ♣K has already won the trick. West cannot win it, so spending
     * ♣7/♣6 removes the only cards that can later beat South and let East shed
     * the lit sheep. The 2 convention must yield to the sheep-capture task.
     */
    const decision = choosePlayV15(context());
    expect(decision.card).toBe(C('♣', 2));
    expect(decision.reason).toContain('保留大牌后续擒羊');
    expect(decision.reason).toContain('S-25');
  });
});

/*
 * First eight tricks of `gongzhu-round-4-deal-1.json`. North is void in hearts
 * and on turn at trick 9 holding ♣K ♣A ♣5 ♣4 ♣3 while the lit sheep (W) and
 * the lit transformer are still live. The remaining goods pool is positive, so
 * endgame discards must keep the boss clubs and shed the small ones.
 */
const DEAL4_PREFIX: readonly (readonly [Seat, CardCode])[] = [
  ['N', 8],
  ['W', 10],
  ['S', 6],
  ['E', 2],
  ['W', 49],
  ['S', 46],
  ['E', 48],
  ['N', 45],
  ['W', 3],
  ['S', 11],
  ['E', 9],
  ['N', 7],
  ['S', 5],
  ['E', 4],
  ['N', 1],
  ['W', 0],
  ['S', 18],
  ['E', 24],
  ['N', 47],
  ['W', 16],
  ['E', 14],
  ['N', 12],
  ['W', 20],
  ['S', 19],
  ['W', 34],
  ['S', 27],
  ['E', 29],
  ['N', 28],
  ['W', 31],
  ['S', 37],
  ['E', 30],
  ['N', 33],
];

function deal4Context(
  completedPlays: readonly TrickPlay[],
  currentTrick: readonly TrickPlay[],
  hand: readonly CardCode[],
  trickNumber: number,
): PlayDecisionContext {
  const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  for (let index = 0; index + 3 < completedPlays.length; index += 4) {
    const trick = completedPlays.slice(index, index + 4);
    capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
  }
  const acted = new Set(currentTrick.map(({ seat }) => seat));
  const handCounts = Object.fromEntries(
    ['S', 'E', 'N', 'W'].map((seat) => [
      seat,
      14 - trickNumber - (acted.has(seat as Seat) ? 1 : 0),
    ]),
  ) as Record<Seat, number>;
  return {
    seat: 'N',
    hand,
    legalCards: hand,
    currentTrick,
    capturedCards,
    litCards: [TRANSFORMER, SHEEP],
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 4,
    dealNumber: 1,
    trickNumber,
    firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
    playedCards: completedPlays,
    handCounts,
    leaderSeat: currentTrick[0]?.seat ?? 'N',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 1 },
      { seat: 'W', submitted: true, count: 1 },
    ],
    revealedLights: [
      { card: TRANSFORMER, seat: 'N', isAuto: false },
      { card: SHEEP, seat: 'W', isAuto: false },
    ],
  };
}

describe('V1.5 positive-pool endgame discard order', () => {
  const prefixPlays: TrickPlay[] = DEAL4_PREFIX.map(([seat, card]) => ({ seat, card }));

  it('sheds ♣3 from trick 9 instead of the boss clubs', () => {
    const hand = [C('♣', 13), C('♣', 14), C('♣', 5), C('♣', 4), C('♣', 3)];
    const decision = choosePlayV15(deal4Context(
      prefixPlays,
      [{ seat: 'S', card: C('♥', 2) }, { seat: 'E', card: C('♥', 4) }],
      hand,
      9,
    ));
    expect(decision.card).toBe(C('♣', 3));
    expect(decision.reason).toContain('P-52');
    expect(decision.reason).toContain('留大牌控羊');
  });

  it('sheds ♣4 from trick 10 and still keeps ♣K/♣A', () => {
    /* North followed the P-52 choice and dumped ♣3 at trick 9. */
    const played: TrickPlay[] = [
      ...prefixPlays,
      { seat: 'S', card: C('♥', 2) },
      { seat: 'E', card: C('♥', 4) },
      { seat: 'N', card: C('♣', 3) },
      { seat: 'W', card: C('♥', 12) },
    ];
    const hand = [C('♣', 13), C('♣', 14), C('♣', 5), C('♣', 4)];
    const decision = choosePlayV15(deal4Context(
      played,
      [
        { seat: 'W', card: C('♦', 12) },
        { seat: 'S', card: C('♦', 14) },
        { seat: 'E', card: C('♦', 8) },
      ],
      hand,
      10,
    ));
    expect(decision.card).toBe(C('♣', 4));
    expect(decision.reason).toContain('P-52');
  });
});

describe('V1.5 partner transformer sheep route', () => {
  it('dumps the boss diamond when the transformer partner can safely take the sheep', () => {
    /*
     * Partner North captured the transformer without any pig/negative hearts.
     * Both opponents E/W publicly discarded on a diamond lead, so the lit sheep
     * cannot be stolen. South should throw ♦K and keep ♦3 for the partner's
     * sheep route instead of hoarding the control.
     */
    const hearts = Array.from({ length: 10 }, (_, index) => C('♥', index + 5));
    const hand = [C('♦', 13), C('♦', 3), C('♣', 4)];
    const completed: TrickPlay[] = [
      { seat: 'S', card: C('♦', 2) },
      { seat: 'E', card: C('♣', 2) },
      { seat: 'N', card: C('♦', 4) },
      { seat: 'W', card: C('♣', 3) },
    ];
    const currentTrick: TrickPlay[] = [
      { seat: 'E', card: C('♥', 2) },
      { seat: 'N', card: C('♥', 3) },
      { seat: 'W', card: C('♥', 4) },
    ];
    const context: PlayDecisionContext = {
      seat: 'S',
      hand,
      legalCards: hand,
      currentTrick,
      capturedCards: {
        S: [PIG],
        E: hearts.slice(0, 5),
        N: [TRANSFORMER, C('♦', 2), C('♣', 2), C('♦', 4), C('♣', 3)],
        W: hearts.slice(5),
      },
      litCards: [SHEEP, TRANSFORMER],
      revealedLights: [
        { card: SHEEP, seat: 'W', isAuto: false },
        { card: TRANSFORMER, seat: 'N', isAuto: false },
      ],
      redDoubled: false,
      teamScores: { A: 0, B: 0 },
      totalPigHeads: { A: 0, B: 0 },
      wins: { A: 0, B: 0 },
      roundNumber: 1,
      dealNumber: 1,
      trickNumber: 2,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards: [...completed, ...currentTrick],
      handCounts: { S: 3, E: 2, N: 2, W: 2 },
      leaderSeat: 'E',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 0 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 1 },
        { seat: 'W', submitted: true, count: 1 },
      ],
    };
    const decision = choosePlayV15(context);
    expect(decision.card).toBe(C('♦', 13));
    expect(decision.reason).toContain('同伴持变且独占方片');
  });
});

describe('V1.5 sure-winner heart-discard avoidance', () => {
  it('leads the heart escape instead of cashing a sure club winner', () => {
    /*
     * `gongzhu-1_2_5.json` trick 9. North already owns four hearts and holds
     * ♣7♣6♣K♣A + ♥10. Every higher club is in hand or played, and only one
     * unseen club remains, so any club lead wins while both void seats dump
     * hearts. The value line is to lead ♥10 and give West the lead instead.
     */
    const prefix: readonly (readonly [Seat, CardCode])[] = [
      ['W', 46], ['S', 48], ['E', 41], ['N', 47],
      ['S', 42], ['E', 40], ['N', 45], ['W', 49],
      ['W', 32], ['S', 37], ['E', 34], ['N', 28],
      ['S', 8], ['E', 10], ['N', 5], ['W', 11],
      ['W', 38], ['S', 36], ['E', 31], ['N', 33],
      ['W', 30], ['S', 35], ['E', 26], ['N', 13],
      ['S', 18], ['E', 20], ['N', 22], ['W', 16],
      ['N', 7], ['W', 3], ['S', 6], ['E', 4],
    ];
    const playedCards: TrickPlay[] = prefix.map(([seat, card]) => ({ seat, card }));
    const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
    for (let index = 0; index < playedCards.length; index += 4) {
      const trick = playedCards.slice(index, index + 4);
      capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
    }
    const hand = [C('♣', 7), C('♣', 6), C('♣', 13), C('♣', 14), C('♥', 10)];
    const decision = choosePlayV15({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [],
      capturedCards,
      litCards: [C('♥', 14), C('♦', 11)],
      redDoubled: true,
      teamScores: { A: -350, B: -850 },
      totalPigHeads: { A: 0, B: 0 },
      wins: { A: 0, B: 0 },
      roundNumber: 2,
      dealNumber: 5,
      trickNumber: 9,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'LED' },
      playedCards,
      handCounts: { S: 5, E: 5, N: 5, W: 5 },
      leaderSeat: 'N',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 2 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 0 },
      ],
      revealedLights: [
        { card: C('♥', 14), seat: 'S', isAuto: false },
        { card: C('♦', 11), seat: 'S', isAuto: false },
      ],
    });
    expect(decision.card).toBe(C('♥', 10));
  });
});

/*
 * First six tricks of `gongzhu-1_2_4.json`. South (the sheep lighter's
 * teammate) owns ♥A, East leads ♥10 at trick 7, and North is void in hearts
 * holding the sheep ♦J plus the pig ♠Q. No public information says South holds
 * the only higher heart ♥K, so North must not gamble the sheep onto this trick.
 */
const DEAL124_PREFIX: readonly (readonly [Seat, CardCode])[] = [
  ['S', 8], ['E', 9], ['N', 4], ['W', 1],
  ['E', 44], ['N', 46], ['W', 47], ['S', 25],
  ['W', 23], ['S', 22], ['E', 16], ['N', 18],
  ['W', 49], ['S', 33], ['E', 43], ['N', 41],
  ['W', 42], ['S', 15], ['E', 48], ['N', 45],
  ['E', 20], ['N', 19], ['W', 29], ['S', 17],
];

describe('V1.5 sheep discard under uncertain heart winner', () => {
  it('keeps ♦J when East leads the second-highest heart without showing partner ♥K', () => {
    const playedCards: TrickPlay[] = DEAL124_PREFIX.map(([seat, card]) => ({ seat, card }));
    const capturedCards: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
    for (let index = 0; index < playedCards.length; index += 4) {
      const trick = playedCards.slice(index, index + 4);
      capturedCards[knownTrickWinner(trick)].push(...trick.map(({ card }) => card));
    }
    const hand = [
      C('♦', 11), C('♦', 10), C('♦', 13), C('♦', 4),
      C('♠', 4), C('♠', 5), PIG,
    ];
    const decision = choosePlayV15({
      seat: 'N',
      hand,
      legalCards: hand,
      currentTrick: [{ seat: 'E', card: C('♥', 10) }],
      capturedCards,
      litCards: [C('♥', 14)],
      redDoubled: false,
      teamScores: { A: 450, B: 100 },
      totalPigHeads: { A: 0, B: 0 },
      wins: { A: 0, B: 0 },
      roundNumber: 2,
      dealNumber: 4,
      trickNumber: 7,
      firstLedSuitStatus: { '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED' },
      playedCards,
      handCounts: { S: 7, E: 6, N: 7, W: 7 },
      leaderSeat: 'E',
      lightingStatus: [
        { seat: 'S', submitted: true, count: 1 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 0 },
      ],
      revealedLights: [{ card: C('♥', 14), seat: 'S', isAuto: false }],
    });
    expect(decision.card).not.toBe(SHEEP);
    expect(decision.reason).toContain('P-24 缺门垫牌');
  });
});
