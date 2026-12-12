import { describe, expect, it } from 'vitest';
import {
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
} from '@card-platform/pig-domain';
import {
  NO_SIGNAL_SYSTEM,
  V15_SIGNAL_SYSTEM,
  createStrategySession,
  type PlaySignalSystem,
} from '../src';
import type { StrategyExtensionProfile } from '../src/strategyProfile';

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

function extensionWithSignalBias(signalId: string): StrategyExtensionProfile {
  return {
    schemaVersion: 1,
    id: 'test-signal',
    name: 'test signal',
    version: '1',
    description: 'test only',
    lightingBias: {},
    playBias: { preserveKeyCards: 0, preferLowerRank: 0, dumpPenalty: 0 },
    signalBias: { [signalId]: 5 },
  };
}

function logOnlySystem(id: string): PlaySignalSystem {
  return {
    id,
    version: '1',
    description: `${id} test system`,
    hints: () => [],
    annotate: (ctx, decision) => [{
      signalId: `${id}.seen-${decision.card}`,
      sender: ctx.seat,
      trickNumber: ctx.trickNumber ?? 1,
      publicBasis: 'test public basis',
      confidence: 0.5,
      cardBias: {},
      status: 'ACTIVE',
    }],
  };
}

describe('play signal systems', () => {
  it('mounts the native V1.5 signal system by default on v15-core', async () => {
    const session = await createStrategySession(null, 'v15-core');
    expect(session.signalSystemId).toBe(V15_SIGNAL_SYSTEM.id);
    expect(session.signalSystemVersion).toBe(V15_SIGNAL_SYSTEM.version);
  });

  it('keeps baseline sessions signal-free unless one is mounted', async () => {
    const session = await createStrategySession(null, 'baseline');
    expect(session.signalSystemId).toBe(NO_SIGNAL_SYSTEM.id);
  });

  it('lets two sessions mount different signal systems independently', async () => {
    const left = await createStrategySession(null, 'v15-core', {
      signalSystem: logOnlySystem('signal.a'),
    });
    const right = await createStrategySession(null, 'v15-core', {
      signalSystem: logOnlySystem('signal.b'),
    });

    expect(left.signalSystemId).toBe('signal.a');
    expect(right.signalSystemId).toBe('signal.b');
    expect(left.configurationHash).not.toBe(right.configurationHash);

    const hand = [C('♠', 3), C('♥', 6), C('♦', 7)];
    const ctx = context({ seat: 'S', hand, legalCards: hand });
    expect(left.choosePlay(ctx).reason).toContain('signal.a');
    expect(right.choosePlay(ctx).reason).toContain('signal.b');
  });

  it('lets a mounted signal system influence baseline candidate preference', async () => {
    const signalId = 'test.prefer-spade-four';
    const extension = extensionWithSignalBias(signalId);
    const hinted: PlaySignalSystem = {
      id: 'test.hint',
      version: '1',
      description: 'prefers spade four via a public hint',
      hints: () => [{
        signalId,
        confidence: 1,
        publicBasis: 'test public basis',
        cardBias: { [C('♠', 4)]: 1 },
      }],
      annotate: () => [],
    };
    const plain = await createStrategySession(extension, 'baseline');
    const withHint = await createStrategySession(extension, 'baseline', {
      signalSystem: hinted,
    });
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 3), C('♠', 4)],
      legalCards: [C('♠', 3), C('♠', 4)],
    });

    expect(plain.choosePlay(ctx).card).toBe(C('♠', 3));
    expect(withHint.choosePlay(ctx).card).toBe(C('♠', 4));
  });

  it('never lets a signal system change the legal set', async () => {
    const session = await createStrategySession(null, 'v15-core', {
      signalSystem: logOnlySystem('signal.illegal'),
    });
    const hand = [C('♠', 3), C('♥', 6), C('♦', 7)];
    const ctx = context({ seat: 'S', hand, legalCards: [C('♥', 6)] });
    expect(session.choosePlay(ctx).card).toBe(C('♥', 6));
  });
});
