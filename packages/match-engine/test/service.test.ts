import { describe, expect, it } from 'vitest';
import {
  ControlError,
  PROTOCOL_VERSION,
  ProtocolError,
  RoomError,
  RoomService,
  type ClientRequest,
  type ProtocolErrorCode,
} from '../src';

const SEED = '0'.repeat(63) + '1';

function request(
  type: ClientRequest['type'],
  payload: Record<string, unknown>,
  requestId: string,
  expectedStateVersion?: number,
): ClientRequest {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    ...(expectedStateVersion !== undefined ? { expectedStateVersion } : {}),
    type,
    payload,
  } as ClientRequest;
}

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

function snapshotOf(message: ReturnType<RoomService['handle']>) {
  if (message.type !== 'RoomSnapshot') throw new Error(`Expected RoomSnapshot, got ${message.type}`);
  return message.room;
}

function createStartedRoom(service: RoomService) {
  const created = snapshotOf(
    service.handle('p1', request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1')),
  );
  const roomId = created.roomId;
  service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
  service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'seat-p2'));
  service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
  service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));
  const started = snapshotOf(
    service.handle(
      'p1',
      request('StartMatch', { roomId, seed: SEED }, 'start-1'),
    ),
  );
  return { roomId, started };
}

describe('RoomService lobby commands', () => {
  it('runs create, join, seat, ready and start through the protocol surface', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = createStartedRoom(service);

    expect(roomId).toBe('room-1');
    expect(started.phase).toBe('PLAYING');
    expect(started.frozenSeats).toEqual([
      expect.objectContaining({ seat: 'S', kind: 'HUMAN', principalId: 'p1' }),
      expect.objectContaining({ seat: 'E', kind: 'HUMAN', principalId: 'p2' }),
      expect.objectContaining({ seat: 'N', kind: 'AI' }),
      expect.objectContaining({ seat: 'W', kind: 'AI' }),
    ]);
    expect(service.control(roomId)).toEqual([
      expect.objectContaining({ seat: 'S', kind: 'HUMAN', connected: true }),
      expect.objectContaining({ seat: 'E', kind: 'HUMAN', connected: true }),
      expect.objectContaining({ seat: 'N', kind: 'AI' }),
      expect.objectContaining({ seat: 'W', kind: 'AI' }),
    ]);
  });

  it('returns the cached response for a repeated request id without re-applying it', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const created = snapshotOf(
      service.handle('p1', request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1')),
    );
    const roomId = created.roomId;
    service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
    service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'seat-p2'));
    service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
    service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));

    const first = snapshotOf(
      service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-1')),
    );
    const eventCount = first.eventSeq;
    const second = snapshotOf(
      service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-1')),
    );
    expect(second).toEqual(first);
    expect(service.room(roomId).eventSeq).toBe(eventCount);
  });

  it('scopes idempotency per principal so equal request ids do not collide', () => {
    const service = new RoomService({ now: () => 1_000 });
    const created = snapshotOf(
      service.handle('p1', request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1')),
    );
    const roomId = created.roomId;
    service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-1'));
    service.handle('p3', request('JoinRoom', { roomId, displayName: 'Player 3' }, 'join-1'));

    const members = service.room(roomId).members.map((member) => member.principalId);
    expect(members).toEqual(expect.arrayContaining(['p1', 'p2', 'p3']));
  });

  it('rejects stale expected state versions and non-owner start', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const created = snapshotOf(
      service.handle('p1', request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1')),
    );
    const roomId = created.roomId;
    expectProtocolError(
      () =>
        service.handle(
          'p1',
          request('SetReady', { roomId, ready: true }, 'ready-stale', created.stateVersion + 10),
        ),
      'STALE_STATE',
    );
    service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
    expect(() =>
      service.handle('p2', request('StartMatch', { roomId }, 'start-p2')),
    ).toThrow(RoomError);
  });

  it('rejects observer mutations after the match starts', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = createStartedRoom(service);

    service.handle('o1', request('JoinRoom', { roomId, displayName: 'Observer' }, 'join-o1'));
    const observer = service.room(roomId).members.find((member) => member.principalId === 'o1');
    expect(observer?.role).toBe('OBSERVER');

    expectProtocolError(
      () => service.handle('o1', request('SetReady', { roomId, ready: true }, 'ready-o1')),
      'SPECTATOR_NOT_ALLOWED',
    );
    expectProtocolError(
      () => service.handle('o1', request('TakeSeat', { roomId, seat: 'N' }, 'seat-o1')),
      'SPECTATOR_NOT_ALLOWED',
    );
    expect(() =>
      service.handle('o1', request('Heartbeat', { roomId }, 'heartbeat-o1')),
    ).not.toThrow();
  });
});

describe('RoomService control and lifecycle', () => {
  it('composes disconnect, AI takeover and reconnect through the service', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = createStartedRoom(service);

    clock = 5_000;
    service.disconnect('p2');
    expect(service.room(roomId).members.find((member) => member.principalId === 'p2')?.connected).toBe(
      false,
    );
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')).toMatchObject({
      kind: 'HUMAN',
      connected: false,
    });

    clock = 8_000;
    service.tick(roomId);
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')?.kind).toBe('HOSTED_AI');

    clock = 9_000;
    service.handle('p2', request('Reconnect', { roomId }, 'reconnect-p2'));
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')).toMatchObject({
      kind: 'HUMAN',
      connected: true,
    });
  });

  it('rejects reconnect after the window expires and keeps the seat on permanent AI', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = createStartedRoom(service);

    clock = 5_000;
    service.disconnect('p2');
    clock = 65_000;
    service.tick(roomId);
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')?.kind).toBe('PERMANENT_AI');

    try {
      service.handle('p2', request('Reconnect', { roomId }, 'reconnect-p2'));
      throw new Error('Expected reconnect to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(ControlError);
      expect((error as ControlError).code).toBe('CONTROL_PERMANENT_AI');
    }
  });

  it('finishes a match and returns to the lobby with control state cleared', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = createStartedRoom(service);

    const ended = snapshotOf(
      service.handle('p1', request('FinishMatch', { roomId, result: { winner: 'A' } }, 'finish-1')),
    );
    expect(ended.phase).toBe('ENDED');

    const lobby = snapshotOf(
      service.handle('p1', request('ReturnToLobby', { roomId }, 'return-1')),
    );
    expect(lobby.phase).toBe('LOBBY');
    expect(lobby.frozenSeats).toBeNull();
    expect(service.control(roomId)).toBeNull();
  });

  it('rejects unsupported match actions until a match runtime is attached', () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = createStartedRoom(service);

    expectProtocolError(
      () =>
        service.handle(
          'p1',
          request(
            'ActionRequest',
            {
              roomId,
              matchId: 'match-1',
              seat: 'S',
              decisionPoint: 'd-1',
              action: { kind: 'PLAY_CARD', card: '♠3' },
            },
            'action-1',
          ),
        ),
      'INVALID_ACTION',
    );
  });

  it('rejects disconnect notifications from principals outside any room', () => {
    const service = new RoomService({ now: () => 1_000 });
    expectProtocolError(() => service.disconnect('ghost'), 'FORBIDDEN');
  });
});
