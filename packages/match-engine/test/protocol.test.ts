import { describe, expect, it } from 'vitest';
import { encodeCard } from '@card-platform/pig-domain';
import {
  PROTOCOL_VERSION,
  ProtocolError,
  RequestLedger,
  actionRequestScope,
  assertExpectedStateVersion,
  assertObserverMessage,
  parseClientRequest,
  serializeServerMessage,
  type ProtocolErrorCode,
} from '../src';

function expectProtocolError(fn: () => unknown, code: ProtocolErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ProtocolError ${code}`);
}

function request(type: string, payload: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId: 'req-1',
    type,
    payload,
    ...extra,
  };
}

describe('protocol envelope validation', () => {
  it('parses a valid CreateRoom request and preserves the envelope', () => {
    const parsed = parseClientRequest(
      request(
        'CreateRoom',
        { roomCode: 'ABC123', displayName: 'Owner', ownerSeat: 'S' },
        { expectedStateVersion: 3 },
      ),
    );
    expect(parsed).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 'req-1',
      expectedStateVersion: 3,
      type: 'CreateRoom',
      payload: { roomCode: 'ABC123', displayName: 'Owner', ownerSeat: 'S' },
    });
  });

  it('rejects unsupported protocol versions instead of downgrading', () => {
    expectProtocolError(
      () => parseClientRequest({ ...request('Heartbeat'), protocolVersion: 2 }),
      'PROTOCOL_VERSION_UNSUPPORTED',
    );
  });

  it('rejects oversized frames before parsing the payload', () => {
    expectProtocolError(
      () => parseClientRequest(request('Heartbeat'), { maxBytes: 10, rawSizeBytes: 11 }),
      'MESSAGE_TOO_LARGE',
    );
  });

  it('rejects missing request ids and malformed expected state versions', () => {
    expectProtocolError(
      () => parseClientRequest({ ...request('Heartbeat'), requestId: '' }),
      'INVALID_MESSAGE',
    );
    expectProtocolError(
      () => parseClientRequest(request('Heartbeat', {}, { expectedStateVersion: -1 })),
      'INVALID_STATE_VERSION',
    );
    expectProtocolError(
      () => parseClientRequest(request('Heartbeat', {}, { expectedStateVersion: 1.5 })),
      'INVALID_STATE_VERSION',
    );
  });

  it('rejects unknown message types and non-object payloads', () => {
    expectProtocolError(() => parseClientRequest(request('Unknown')), 'INVALID_MESSAGE');
    expectProtocolError(
      () => parseClientRequest({ ...request('Heartbeat'), payload: 'nope' }),
      'INVALID_MESSAGE',
    );
  });

  it('parses explicit owner transfer requests', () => {
    const parsed = parseClientRequest(
      request('TransferOwner', { roomId: 'room-1', targetPrincipalId: 'p2' }),
    );
    expect(parsed.type).toBe('TransferOwner');
    if (parsed.type === 'TransferOwner') {
      expect(parsed.payload).toEqual({ roomId: 'room-1', targetPrincipalId: 'p2' });
    }
    expectProtocolError(
      () => parseClientRequest(request('TransferOwner', { roomId: 'room-1' })),
      'INVALID_MESSAGE',
    );
  });

  it('validates seat, seed, and strategy binding fields', () => {
    const parsed = parseClientRequest(
      request('ConfigureSeat', {
        roomId: 'room-1',
        seat: 'E',
        kind: 'AI',
        aiBinding: { packageId: 'builtin.pig.mvp-bias', version: '1.0.0' },
      }),
    );
    expect(parsed.type).toBe('ConfigureSeat');
    if (parsed.type === 'ConfigureSeat') {
      expect(parsed.payload.aiBinding).toEqual({
        packageId: 'builtin.pig.mvp-bias',
        version: '1.0.0',
      });
    }

    expectProtocolError(
      () => parseClientRequest(request('ConfigureSeat', { roomId: 'room-1', seat: 'X' })),
      'INVALID_MESSAGE',
    );
    expectProtocolError(
      () => parseClientRequest(request('StartMatch', { roomId: 'room-1', seed: 'abc' })),
      'INVALID_MESSAGE',
    );
    expectProtocolError(
      () =>
        parseClientRequest(
          request('ConfigureSeat', {
            roomId: 'room-1',
            seat: 'E',
            aiBinding: { packageId: '', version: '1.0.0' },
          }),
        ),
      'INVALID_MESSAGE',
    );
  });
});

describe('protocol action payloads', () => {
  it('parses lighting and play-card actions', () => {
    const lighting = parseClientRequest(
      request('ActionRequest', {
        roomId: 'room-1',
        matchId: 'match-1',
        seat: 'S',
        decisionPoint: 'd-1',
        action: { kind: 'LIGHTING', cards: [encodeCard('♣', 10)] },
      }),
    );
    expect(lighting.type).toBe('ActionRequest');
    if (lighting.type === 'ActionRequest') {
      expect(lighting.payload.action).toEqual({
        kind: 'LIGHTING',
        cards: [encodeCard('♣', 10)],
      });
    }

    const play = parseClientRequest(
      request('ActionRequest', {
        roomId: 'room-1',
        matchId: 'match-1',
        seat: 'S',
        decisionPoint: 'd-2',
        action: { kind: 'PLAY_CARD', card: encodeCard('♠', 3) },
      }),
    );
    expect(play.type).toBe('ActionRequest');
    if (play.type === 'ActionRequest') {
      expect(play.payload.action).toEqual({
        kind: 'PLAY_CARD',
        card: encodeCard('♠', 3),
      });
    }
  });

  it('rejects invalid action shapes', () => {
    const base = {
      roomId: 'room-1',
      matchId: 'match-1',
      seat: 'S',
      decisionPoint: 'd-1',
    };
    expectProtocolError(
      () => parseClientRequest(request('ActionRequest', { ...base, action: { kind: 'OTHER' } })),
      'INVALID_ACTION',
    );
    expectProtocolError(
      () =>
        parseClientRequest(
          request('ActionRequest', { ...base, action: { kind: 'LIGHTING', cards: new Array(14).fill(0) } }),
        ),
      'INVALID_ACTION',
    );
    expectProtocolError(
      () => parseClientRequest(request('ActionRequest', { ...base, action: { kind: 'PLAY_CARD' } })),
      'INVALID_MESSAGE',
    );
  });

  it('enforces expectedStateVersion and observer message restrictions', () => {
    const parsed = parseClientRequest(request('SetReady', { roomId: 'room-1', ready: true }, { expectedStateVersion: 4 }));
    expect(() => assertExpectedStateVersion(parsed, 4)).not.toThrow();
    expectProtocolError(() => assertExpectedStateVersion(parsed, 5), 'STALE_STATE');

    const heartbeat = parseClientRequest(request('Heartbeat'));
    expect(() => assertObserverMessage(heartbeat)).not.toThrow();
    expectProtocolError(() => assertObserverMessage(parsed), 'SPECTATOR_NOT_ALLOWED');
  });

  it('serializes server messages as JSON', () => {
    const serialized = serializeServerMessage({
      type: 'ActionRejected',
      requestId: 'req-1',
      code: 'STALE_STATE',
      message: 'stale',
    });
    expect(JSON.parse(serialized)).toEqual({
      type: 'ActionRejected',
      requestId: 'req-1',
      code: 'STALE_STATE',
      message: 'stale',
    });
  });
});

describe('RequestLedger idempotency', () => {
  it('returns the cached result for a repeated request in the same scope', () => {
    const ledger = new RequestLedger<number>();
    const first = ledger.getOrRecord('room:1', 'req-1', () => 42, 1_000);
    const second = ledger.getOrRecord('room:1', 'req-1', () => 99, 2_000);
    expect(first).toEqual({ result: 42, duplicate: false });
    expect(second).toEqual({ result: 42, duplicate: true });
    expect(ledger.size).toBe(1);
  });

  it('isolates the same requestId across scopes', () => {
    const ledger = new RequestLedger<string>();
    ledger.record('room:1', 'req-1', 'first', 1_000);
    expect(() => ledger.record('room:1', 'req-1', 'again', 2_000)).toThrow(ProtocolError);
    expect(ledger.getOrRecord('room:2', 'req-1', () => 'second', 3_000)).toEqual({
      result: 'second',
      duplicate: false,
    });
  });

  it('builds action scopes from match, seat and decision point', () => {
    expect(actionRequestScope('match-1', 'S', 'd-1')).toBe('action:match-1:S:d-1');
    const ledger = new RequestLedger<string>();
    ledger.record(actionRequestScope('match-1', 'S', 'd-1'), 'req-1', 'ok', 1_000);
    expect(() =>
      ledger.record(actionRequestScope('match-1', 'S', 'd-1'), 'req-1', 'duplicate', 2_000),
    ).toThrow(ProtocolError);
    expect(() =>
      ledger.record(actionRequestScope('match-1', 'S', 'd-2'), 'req-1', 'next-decision', 3_000),
    ).not.toThrow();
  });
});
