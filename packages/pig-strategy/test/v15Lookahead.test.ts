import { describe, expect, it } from 'vitest';
import {
  EMPTY_FIRST_LED_STATUS,
  SEATS,
  SHEEP,
  cardSuit,
  encodeCard,
  getLegalCards,
  resolveTrickWinner,
  type CardCode,
  type FirstLedStatus,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { choosePlayV15WithTrace } from '../src/v15/play';

const C = encodeCard;
const LIT: readonly CardCode[] = [SHEEP];

/**
 * The supplied deal, in play order. E/W are team B, S/N are team A. North is
 * the acting seat; prefixes of this deal rebuild the exact public state for the
 * decisions this regression targets.
 */
const DEAL: readonly TrickPlay[] = [
  { seat: 'E', card: 45 }, { seat: 'N', card: 47 }, { seat: 'W', card: 44 }, { seat: 'S', card: 40 },
  { seat: 'N', card: 46 }, { seat: 'W', card: 41 }, { seat: 'S', card: 50 }, { seat: 'E', card: 39 },
  { seat: 'S', card: 49 }, { seat: 'E', card: 43 }, { seat: 'N', card: 48 }, { seat: 'W', card: 42 },
  { seat: 'S', card: 36 }, { seat: 'E', card: 30 }, { seat: 'N', card: 31 }, { seat: 'W', card: 34 },
  { seat: 'S', card: 11 }, { seat: 'E', card: 10 }, { seat: 'N', card: 0 }, { seat: 'W', card: 2 },
  { seat: 'S', card: 8 }, { seat: 'E', card: 4 }, { seat: 'N', card: 5 }, { seat: 'W', card: 7 },
  { seat: 'S', card: 16 }, { seat: 'E', card: 13 }, { seat: 'N', card: 19 }, { seat: 'W', card: 17 },
  { seat: 'N', card: 20 }, { seat: 'W', card: 18 }, { seat: 'S', card: 22 }, { seat: 'E', card: 21 },
  { seat: 'S', card: 23 }, { seat: 'E', card: 25 }, { seat: 'N', card: 24 }, { seat: 'W', card: 15 },
  { seat: 'E', card: 12 }, { seat: 'N', card: 9 }, { seat: 'W', card: 3 }, { seat: 'S', card: 14 },
  { seat: 'E', card: 1 }, { seat: 'N', card: 51 }, { seat: 'W', card: 6 }, { seat: 'S', card: 33 },
  { seat: 'W', card: 38 }, { seat: 'S', card: 32 }, { seat: 'E', card: 28 },
];

const N_ORIGINAL: readonly CardCode[] = [
  47, 46, 48, 31, 0, 5, 19, 20, 24, 9, 51, 37, 26,
];

function firstLedStatus(plays: readonly TrickPlay[]): FirstLedStatus {
  const status: FirstLedStatus = { ...EMPTY_FIRST_LED_STATUS };
  for (let index = 0; index + 3 < plays.length; index += 4) {
    status[cardSuit(plays[index]!.card)] = 'LED';
  }
  return status;
}

function capturedBySeat(completed: readonly (readonly TrickPlay[])[]): Record<Seat, CardCode[]> {
  const captured: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
  for (const trick of completed) {
    const winner = resolveTrickWinner(trick);
    captured[winner].push(...trick.map(({ card }) => card));
  }
  return captured;
}

/** Rebuilds North's decision context after an arbitrary public play prefix. */
function northContextFrom(prefix: readonly TrickPlay[]): PlayDecisionContext {
  const trickStart = prefix.length - (prefix.length % 4);
  const currentTrick = prefix.slice(trickStart);
  const completed: TrickPlay[][] = [];
  for (let cursor = 0; cursor < trickStart; cursor += 4) {
    completed.push(prefix.slice(cursor, cursor + 4));
  }
  const hand = N_ORIGINAL.filter(
    (card) => !prefix.some((play) => play.seat === 'N' && play.card === card),
  );
  const firstLed = firstLedStatus(prefix);
  const handCounts = Object.fromEntries(
    SEATS.map((seat) => [seat, 13 - prefix.filter((play) => play.seat === seat).length]),
  ) as Record<Seat, number>;

  return {
    seat: 'N',
    hand,
    legalCards: getLegalCards(hand, currentTrick, LIT, firstLed),
    currentTrick,
    capturedCards: capturedBySeat(completed),
    litCards: LIT,
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: Math.floor(trickStart / 4) + 1,
    firstLedSuitStatus: firstLed,
    playedCards: prefix,
    handCounts,
    leaderSeat: currentTrick[0]?.seat ?? 'N',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 1 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    revealedLights: [{ card: SHEEP, seat: 'S', isAuto: false }],
  };
}

/** Rebuilds North's exact decision context before `DEAL[index]`. */
function northContextAt(index: number): PlayDecisionContext {
  return northContextFrom(DEAL.slice(0, index));
}

describe('V1.5 fixed-depth tactical lookahead', () => {
  it('keeps the boss diamond instead of throwing it under an already-lost trick', () => {
    const context = northContextAt(47);
    expect(context.hand).toEqual([C('♦', 13), C('♦', 2)]);

    const trace = choosePlayV15WithTrace(context);
    expect(trace.decision.card).toBe(C('♦', 2));
    expect(trace.decision.reason).not.toContain('选择♦K');
  });

  it('leads the boss club so the partner can discard the high sheep', () => {
    const context = northContextAt(28);
    expect(context.hand).toContain(C('♣', 14));

    const trace = choosePlayV15WithTrace(context);
    expect(trace.decision.card).toBe(C('♣', 14));
    expect(trace.decision.reason).toContain('垫亮羊');
  });

  it('does not burn a control to overtake a partner\'s safe trick while the sheep is out', () => {
    const context = northContextAt(10);
    expect(context.hand).toContain(C('♣', 14));
    expect(context.hand).toContain(C('♣', 11));

    const trace = choosePlayV15WithTrace(context);
    expect(trace.decision.card).toBe(C('♣', 11));
    expect(trace.decision.reason).not.toContain('下一手领♣J送羊');
  });

  it('retains ♦K so the transformer can capture the lit sheep later', () => {
    /*
     * The preferred line for this deal: North plays ♣J under partner's ♣Q,
     * keeps ♣A/♦K, and lets partner absorb the pig. When partner later sheds
     * the lit ♦J onto a diamond trick, North overtakes with ♦K. Keeping the
     * transformer pile positive means that sheep capture is doubled cleanly.
     */
    const prefix: TrickPlay[] = [
      ...DEAL.slice(0, 12),
      // Trick 4: partner leads a low diamond, West wins with ♦A.
      { seat: 'S', card: 33 }, { seat: 'E', card: 30 },
      { seat: 'N', card: 31 }, { seat: 'W', card: 38 },
      // Trick 5: West leads ♦10, partner sheds the lit ♦J before North acts.
      { seat: 'W', card: 34 }, { seat: 'S', card: 35 }, { seat: 'E', card: 28 },
    ];
    const context = northContextFrom(prefix);
    expect(context.currentTrick.map(({ card }) => card)).toEqual([34, 35, 28]);
    expect(context.hand).toContain(C('♦', 13));

    const trace = choosePlayV15WithTrace(context);
    expect(trace.decision.card).toBe(C('♦', 13));
    expect(trace.decision.reason).toContain('变压器加倍');
  });
});
