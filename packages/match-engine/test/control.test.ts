import { describe, expect, it } from 'vitest';
import { ControlError, ControlTracker, type ControlErrorCode } from '../src';

function expectControlError(fn: () => unknown, code: ControlErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ControlError);
    expect((error as ControlError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ControlError ${code}`);
}

function createTracker() {
  return ControlTracker.create([
    { seat: 'S', kind: 'HUMAN', principalId: 'p-s' },
    { seat: 'E', kind: 'HUMAN', principalId: 'p-e' },
    { seat: 'N', kind: 'AI', principalId: null },
    { seat: 'W', kind: 'AI', principalId: null },
  ]);
}

describe('ControlTracker disconnect and AI takeover', () => {
  it('starts with human seats connected and AI seats controlled by AI', () => {
    const tracker = createTracker();
    expect(tracker.normalizedConfig).toEqual({
      takeoverAiDelayMs: 3_000,
      reconnectWindowMs: 60_000,
    });
    expect(tracker.stateOf('S')).toMatchObject({
      kind: 'HUMAN',
      connected: true,
      principalId: 'p-s',
    });
    expect(tracker.stateOf('N')).toMatchObject({ kind: 'AI', connected: false, principalId: null });
    expect(tracker.aiSchedulingPaused).toBe(false);
    expect(tracker.events).toEqual([]);
  });

  it('takes over with AI only after the configured delay', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    expect(tracker.stateOf('S')).toMatchObject({
      kind: 'HUMAN',
      connected: false,
      disconnectedAt: 1_000,
      takeoverAt: 4_000,
      reconnectDeadline: 61_000,
    });

    tracker.tick(3_999);
    expect(tracker.stateOf('S').kind).toBe('HUMAN');
    tracker.tick(4_000);
    expect(tracker.stateOf('S').kind).toBe('HOSTED_AI');
    expect(tracker.events.map((event) => event.type)).toEqual([
      'PLAYER_DISCONNECTED',
      'AI_TAKEOVER_STARTED',
      'CONTROL_CHANGED',
    ]);
    expect(tracker.events[1]).toMatchObject({
      seat: 'S',
      payload: expect.objectContaining({ permanent: false }),
    });
  });

  it('pauses AI scheduling only when every seated human is offline', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    expect(tracker.aiSchedulingPaused).toBe(false);
    tracker.markDisconnected('E', 1_100);
    expect(tracker.aiSchedulingPaused).toBe(true);
    tracker.markConnected('S', 1_200);
    expect(tracker.aiSchedulingPaused).toBe(false);
  });

  it('cancels a pending takeover when the human reconnects before the delay', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    tracker.markConnected('S', 2_000);
    tracker.tick(10_000);

    expect(tracker.stateOf('S')).toMatchObject({
      kind: 'HUMAN',
      connected: true,
      disconnectedAt: null,
      takeoverAt: null,
      reconnectDeadline: null,
    });
    expect(tracker.events.some((event) => event.type === 'AI_TAKEOVER_STARTED')).toBe(false);
    expect(tracker.events.map((event) => event.type)).toEqual([
      'PLAYER_DISCONNECTED',
      'PLAYER_RECONNECTED',
    ]);
  });

  it('returns control to the human and ends hosting when reconnecting after takeover', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    tracker.tick(4_000);
    tracker.markConnected('S', 5_000);

    expect(tracker.stateOf('S')).toMatchObject({ kind: 'HUMAN', connected: true });
    expect(tracker.events.map((event) => event.type)).toEqual([
      'PLAYER_DISCONNECTED',
      'AI_TAKEOVER_STARTED',
      'CONTROL_CHANGED',
      'PLAYER_RECONNECTED',
      'AI_TAKEOVER_ENDED',
      'CONTROL_CHANGED',
    ]);
    expect(tracker.events.at(-1)).toMatchObject({
      payload: expect.objectContaining({ from: 'HOSTED_AI', to: 'HUMAN' }),
    });
  });

  it('makes the seat permanent AI once the reconnect window expires', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    tracker.tick(60_999);
    expect(tracker.stateOf('S').kind).toBe('HOSTED_AI');

    tracker.tick(61_000);
    expect(tracker.stateOf('S')).toMatchObject({
      kind: 'PERMANENT_AI',
      takeoverAt: null,
      reconnectDeadline: null,
    });
    expect(tracker.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'AI_TAKEOVER_STARTED',
          seat: 'S',
          payload: expect.objectContaining({ permanent: true }),
        }),
        expect.objectContaining({
          type: 'PLAYER_LEFT',
          seat: 'S',
          payload: expect.objectContaining({ permanent: true }),
        }),
      ]),
    );
    expectControlError(() => tracker.markConnected('S', 62_000), 'CONTROL_PERMANENT_AI');
  });

  it('goes straight to permanent AI when the window expires before the delay tick', () => {
    const tracker = ControlTracker.create(
      [{ seat: 'S', kind: 'HUMAN', principalId: 'p-s' }],
      { takeoverAiDelayMs: 1_000, reconnectWindowMs: 2_000 },
    );
    tracker.markDisconnected('S', 1_000);
    tracker.tick(3_000);
    expect(tracker.stateOf('S').kind).toBe('PERMANENT_AI');
    expect(tracker.events.filter((event) => event.type === 'AI_TAKEOVER_STARTED')).toHaveLength(1);
  });

  it('rejects reconnect and control changes on AI seats', () => {
    const tracker = createTracker();
    expectControlError(() => tracker.markDisconnected('N', 1_000), 'CONTROL_SEAT_NOT_HUMAN');
    expectControlError(() => tracker.markConnected('N', 1_000), 'CONTROL_SEAT_NOT_HUMAN');
    expectControlError(() => tracker.leave('N', 1_000), 'CONTROL_SEAT_NOT_HUMAN');
  });
});

describe('ControlTracker decision arbitration', () => {
  it('allows exactly one formal action per decision', () => {
    const tracker = createTracker();
    tracker.openDecision('S', 'd-1', 1_000, 11_000);
    tracker.claim('S', 'd-1', 'HUMAN', 2_000);
    expect(tracker.settle('S', 'd-1', 'HUMAN', 3_000)).toBe(true);
    expectControlError(() => tracker.settle('S', 'd-1', 'HUMAN', 4_000), 'CONTROL_DECISION_SETTLED');
    expectControlError(() => tracker.claim('S', 'd-1', 'AI', 4_000), 'CONTROL_DECISION_SETTLED');
  });

  it('cancels an unapplied AI claim on reconnect but keeps the original deadline', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    tracker.tick(4_000);
    tracker.openDecision('S', 'd-1', 4_500, 14_500);
    tracker.claim('S', 'd-1', 'AI', 5_000);

    tracker.markConnected('S', 6_000);
    const decision = tracker.stateOf('S').currentDecision;
    expect(decision).toMatchObject({
      decisionId: 'd-1',
      actionDeadline: 14_500,
      claimedBy: null,
      settledBy: null,
    });
    expect(tracker.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'DECISION_CANCELLED',
          payload: expect.objectContaining({ actor: 'AI', reason: 'PLAYER_RECONNECTED' }),
        }),
      ]),
    );

    tracker.claim('S', 'd-1', 'HUMAN', 7_000);
    expect(tracker.settle('S', 'd-1', 'HUMAN', 8_000)).toBe(true);
  });

  it('does not roll back an AI action that was already applied', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    tracker.tick(4_000);
    tracker.openDecision('S', 'd-1', 4_500, 14_500);
    tracker.claim('S', 'd-1', 'AI', 5_000);
    tracker.settle('S', 'd-1', 'AI', 5_100);

    tracker.markConnected('S', 6_000);
    expect(tracker.stateOf('S').currentDecision).toMatchObject({
      claimedBy: 'AI',
      settledBy: 'AI',
    });
    expect(tracker.events.some((event) => event.type === 'DECISION_CANCELLED')).toBe(false);
    expectControlError(() => tracker.settle('S', 'd-1', 'HUMAN', 7_000), 'CONTROL_DECISION_SETTLED');
  });

  it('rejects human claims while AI controls the seat and AI claims while human controls it', () => {
    const tracker = createTracker();
    tracker.openDecision('S', 'd-1', 1_000, 11_000);
    expectControlError(() => tracker.claim('S', 'd-1', 'AI', 2_000), 'CONTROL_SEAT_NOT_HUMAN');
    tracker.claim('S', 'd-1', 'HUMAN', 2_500);
    tracker.settle('S', 'd-1', 'HUMAN', 3_000);

    tracker.markDisconnected('S', 3_500);
    tracker.tick(6_500);
    tracker.openDecision('S', 'd-2', 6_500, 16_500);
    expectControlError(() => tracker.claim('S', 'd-2', 'HUMAN', 7_000), 'CONTROL_SEAT_NOT_HUMAN');
  });

  it('rejects claims and settlements after the action deadline', () => {
    const tracker = createTracker();
    tracker.openDecision('S', 'd-1', 1_000, 2_000);
    expectControlError(() => tracker.claim('S', 'd-1', 'HUMAN', 2_001), 'CONTROL_ACTION_EXPIRED');
    tracker.claim('S', 'd-1', 'HUMAN', 1_500);
    expectControlError(() => tracker.settle('S', 'd-1', 'HUMAN', 2_001), 'CONTROL_ACTION_EXPIRED');
  });

  it('rejects duplicate open decisions and mismatched decision ids', () => {
    const tracker = createTracker();
    tracker.openDecision('S', 'd-1', 1_000, 11_000);
    expectControlError(
      () => tracker.openDecision('S', 'd-2', 2_000, 12_000),
      'CONTROL_DECISION_NOT_OPEN',
    );
    expectControlError(() => tracker.claim('S', 'other', 'HUMAN', 2_000), 'CONTROL_DECISION_NOT_OPEN');
  });

  it('rejects settling a decision claimed by the other actor', () => {
    const tracker = createTracker();
    tracker.openDecision('S', 'd-1', 1_000, 11_000);
    tracker.claim('S', 'd-1', 'HUMAN', 2_000);
    expectControlError(() => tracker.settle('S', 'd-1', 'AI', 3_000), 'CONTROL_DECISION_ACTOR_MISMATCH');
  });

  it('lets an AI seat claim and settle its own decisions', () => {
    const tracker = createTracker();
    tracker.openDecision('N', 'd-1', 1_000, 11_000);
    tracker.claim('N', 'd-1', 'AI', 2_000);
    expect(tracker.settle('N', 'd-1', 'AI', 3_000)).toBe(true);
  });

  it('settles an expired decision by system action and emits a timeout event', () => {
    const tracker = createTracker();
    tracker.markDisconnected('S', 1_000);
    tracker.tick(4_000);
    tracker.openDecision('S', 'd-1', 4_500, 14_500);
    tracker.claim('S', 'd-1', 'AI', 5_000);

    const settled = tracker.timeoutDecision('S', 'd-1', 15_000, { card: 7 });
    expect(settled).toMatchObject({
      decisionId: 'd-1',
      actionDeadline: 14_500,
      claimedBy: 'SYSTEM',
      settledBy: 'SYSTEM',
    });
    expect(tracker.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'TIMEOUT_AUTO_PLAY',
          seat: 'S',
          at: 15_000,
          payload: expect.objectContaining({ decisionId: 'd-1', card: 7 }),
        }),
      ]),
    );
    expectControlError(
      () => tracker.timeoutDecision('S', 'd-1', 16_000),
      'CONTROL_DECISION_SETTLED',
    );
  });

  it('converts an explicit departure to permanent AI and cancels an open decision', () => {
    const tracker = createTracker();
    tracker.openDecision('S', 'd-1', 1_000, 11_000);
    tracker.claim('S', 'd-1', 'HUMAN', 2_000);
    tracker.leave('S', 3_000);

    expect(tracker.stateOf('S')).toMatchObject({
      kind: 'PERMANENT_AI',
      connected: false,
    });
    expect(tracker.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'DECISION_CANCELLED',
          payload: expect.objectContaining({ reason: 'PLAYER_LEFT' }),
        }),
        expect.objectContaining({
          type: 'PLAYER_LEFT',
          payload: expect.objectContaining({ permanent: true, reason: 'PLAYER_LEFT' }),
        }),
      ]),
    );
    expectControlError(() => tracker.markConnected('S', 4_000), 'CONTROL_PERMANENT_AI');
  });
});
