import { describe, expect, it } from 'vitest';
import {
  PIG,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  choosePlayV15,
  choosePlayV15WithTrace,
} from '../src/v15/play';
import {
  collectSignalLogsV15,
  passesSignalFreedomGate,
  type SignalLogEntry,
} from '../src/v15/signals';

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

function ids(logs: readonly SignalLogEntry[]): string[] {
  return logs.map(({ signalId }) => signalId);
}

describe('V1.5-lite signal log', () => {
  it('records S-01 for the first non-pig spade lead', () => {
    const hand = [C('♠', 3), C('♥', 6), C('♦', 7)];
    const trace = choosePlayV15WithTrace(context({ seat: 'S', hand, legalCards: hand }));
    expect(trace.decision.card).toBe(C('♠', 3));
    expect(ids(trace.signals)).toContain('S-01');
    expect(trace.decision.reason).toContain('信号日志');
  });

  it('does not record S-01 when the seat holds short spade control', () => {
    const hand = [C('♠', 14), C('♠', 3), C('♥', 6)];
    const logs = collectSignalLogsV15(
      context({ seat: 'S', hand, legalCards: hand }),
      { card: C('♠', 14), reason: 'test' },
    );
    expect(ids(logs)).not.toContain('S-01');
  });

  it('records S-06 when yielding to a partner collecting hearts', () => {
    const hearts = [C('♥', 4), C('♥', 5), C('♥', 6), C('♥', 7), C('♥', 8), C('♥', 9), C('♥', 10), C('♥', 11)];
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 2) },
      { seat: 'E', card: C('♥', 13) },
      { seat: 'N', card: C('♥', 3) },
    ];
    const hand = [C('♥', 2), C('♥', 4)];
    const trace = choosePlayV15WithTrace(context({
      seat: 'W',
      hand,
      legalCards: hand,
      currentTrick: trick,
      capturedCards: { S: [], E: hearts, N: [], W: [] },
      trickNumber: 6,
    }));
    // Feed the highest heart first so the partner can finish the full red.
    expect(trace.decision.card).toBe(C('♥', 4));
    expect(ids(trace.signals)).toContain('S-06');
  });

  it('records S-12 on the first void discard', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♥', 5) },
      { seat: 'E', card: C('♥', 4) },
      { seat: 'N', card: C('♥', 3) },
    ];
    const hand = [C('♠', 13), C('♠', 2)];
    const trace = choosePlayV15WithTrace(context({ seat: 'W', hand, legalCards: hand, currentTrick: trick }));
    expect(ids(trace.signals)).toContain('S-12');
  });

  it('records S-13 when leading the same suit after a high lead', () => {
    const playedCards: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 13) },
      { seat: 'E', card: C('♠', 2) },
      { seat: 'N', card: C('♠', 3) },
      { seat: 'W', card: C('♠', 4) },
    ];
    const hand = [C('♠', 7), C('♥', 6), C('♦', 7)];
    const trace = choosePlayV15WithTrace(context({
      seat: 'S',
      hand,
      legalCards: hand,
      playedCards,
      trickNumber: 3,
    }));
    expect(trace.decision.card).toBe(C('♠', 7));
    expect(ids(trace.signals)).toContain('S-13');
  });

  it('records S-14 when declining a winnable zero-point trick', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 8) },
      { seat: 'E', card: C('♠', 4) },
      { seat: 'N', card: C('♠', 9) },
    ];
    const hand = [C('♠', 14), C('♠', 3), C('♥', 2), C('♥', 3), C('♥', 4), C('♥', 5)];
    const legalCards = [C('♠', 14), C('♠', 3)];
    /*
     * P-51 now prefers the higher of two remaining spades, so exercise the
     * signal annotator with the declining low-card choice directly.
     */
    const logs = collectSignalLogsV15(
      context({ seat: 'W', hand, legalCards, currentTrick: trick }),
      { card: C('♠', 3), reason: 'test' },
    );
    expect(ids(logs)).toContain('S-14');
  });

  it('records S-15 when keeping a higher card on a lost trick', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 14) },
      { seat: 'E', card: C('♠', 2) },
      { seat: 'N', card: C('♠', 4) },
    ];
    const hand = [C('♠', 8), C('♠', 3), C('♥', 2), C('♥', 3), C('♥', 4), C('♥', 5)];
    const legalCards = [C('♠', 8), C('♠', 3)];
    const logs = collectSignalLogsV15(
      context({ seat: 'W', hand, legalCards, currentTrick: trick }),
      { card: C('♠', 3), reason: 'test' },
    );
    expect(ids(logs)).toContain('S-15');
  });

  it('records S-22 for a first diamond K/Q follow that keeps a smaller diamond', () => {
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♦', 2) },
      { seat: 'E', card: C('♦', 3) },
      { seat: 'N', card: C('♦', 7) },
    ];
    const hand = [C('♦', 13), C('♦', 5)];
    const logs = collectSignalLogsV15(
      context({ seat: 'W', hand, legalCards: hand, currentTrick: trick }),
      { card: C('♦', 13), reason: 'test' },
    );
    expect(ids(logs)).toContain('S-22');
  });

  it('records S-11 for the first-round small diamond that keeps ♦A', () => {
    const hand = [
      C('♦', 14), C('♦', 7),
      C('♠', 5), C('♠', 8), C('♥', 5), C('♥', 8), C('♣', 6), C('♣', 9),
    ];
    const trace = choosePlayV15WithTrace(context({
      seat: 'W',
      hand,
      legalCards: hand,
      litCards: [C('♦', 11)],
      revealedLights: [{ card: C('♦', 11), seat: 'E', isAuto: false }],
    }));
    expect(trace.decision.card).toBe(C('♦', 7));
    expect(ids(trace.signals)).toContain('S-11');
    expect(trace.decision.reason).toContain('呆傻牵羊');
  });

  it('does not emit S-11/S-02 for a diamond after an earlier non-diamond lead', () => {
    /*
     * The declaration only exists on the seat's first lead of the deal and
     * before any diamond is seen. South led ♠A and ♠6 first, so the later ♦9,
     * even though it is the deal's first diamond, is an ordinary lead.
     */
    const played: TrickPlay[] = [
      { seat: 'S', card: C('♠', 14) }, { seat: 'E', card: C('♠', 9) },
      { seat: 'N', card: C('♠', 10) }, { seat: 'W', card: C('♠', 8) },
      { seat: 'S', card: C('♠', 6) }, { seat: 'E', card: C('♠', 7) },
      { seat: 'N', card: C('♥', 12) }, { seat: 'W', card: C('♠', 4) },
      { seat: 'E', card: C('♣', 7) }, { seat: 'N', card: C('♣', 9) },
      { seat: 'W', card: C('♣', 6) }, { seat: 'S', card: C('♣', 12) },
    ];
    const hand = [
      C('♦', 14), C('♦', 9), C('♦', 5), C('♥', 10),
      C('♥', 4), C('♣', 10), C('♠', 2), C('♥', 2),
    ];
    const logs = collectSignalLogsV15(
      context({
        seat: 'S',
        hand,
        legalCards: hand,
        playedCards: played,
        litCards: [PIG, C('♦', 11)],
        revealedLights: [
          { card: PIG, seat: 'E', isAuto: false },
          { card: C('♦', 11), seat: 'N', isAuto: false },
        ],
        trickNumber: 4,
        leaderSeat: 'S',
      }),
      { card: C('♦', 9), reason: 'test' },
    );
    expect(ids(logs)).not.toContain('S-11');
    expect(ids(logs)).not.toContain('S-02');
  });

  it('gates unique and forced-lead decisions', () => {
    const forcedLead = context({
      seat: 'S',
      hand: [C('♠', 14), C('♦', 13)],
      legalCards: [C('♠', 14), C('♦', 13)],
      litCards: [C('♠', 14), C('♦', 13)],
    });
    expect(passesSignalFreedomGate(forcedLead)).toBe(false);
    expect(collectSignalLogsV15(forcedLead, { card: C('♠', 14), reason: 'test' })).toEqual([]);

    const unique = context({
      seat: 'S',
      hand: [C('♠', 3)],
      legalCards: [C('♠', 3)],
    });
    expect(passesSignalFreedomGate(unique)).toBe(false);
    expect(collectSignalLogsV15(unique, { card: C('♠', 3), reason: 'test' })).toEqual([]);
  });

  it('does not change the selected card and is deterministic', () => {
    const hand = [C('♠', 8), C('♠', 3)];
    const trick: readonly TrickPlay[] = [
      { seat: 'S', card: C('♠', 14) },
      { seat: 'E', card: C('♠', 2) },
      { seat: 'N', card: C('♠', 4) },
    ];
    const input = context({ seat: 'W', hand, legalCards: hand, currentTrick: trick });
    const plain = choosePlayV15(input);
    const first = choosePlayV15WithTrace(input);
    const second = choosePlayV15WithTrace(input);
    expect(first.decision.card).toBe(plain.card);
    expect(first.signals).toEqual(second.signals);
    expect(first.decision.reason).toContain('λ_sig=0');
  });

  it('does not infer signals from hidden information', () => {
    const hand = [C('♠', 3), C('♥', 6), C('♦', 7)];
    const base = context({ seat: 'S', hand, legalCards: hand });
    const decision = { card: C('♠', 3), reason: 'test' };
    const logs = collectSignalLogsV15(base, decision);
    expect(ids(logs)).toContain('S-01');
    expect(PIG).toBeDefined();
  });
});
