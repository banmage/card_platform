import { describe, expect, it } from 'vitest';
import type { StrategyRef } from '@card-platform/strategy-runtime';
import { RoomController, RoomError, type RoomErrorCode } from '../src';

const SEED = '0'.repeat(63) + '1';

function ref(packageId = 'builtin.pig.mvp-bias'): StrategyRef {
  return { packageId, version: '1.0.0' };
}

function expectRoomError(fn: () => unknown, code: RoomErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RoomError);
    expect((error as RoomError).code).toBe(code);
    return;
  }
  throw new Error(`Expected RoomError ${code}`);
}

function createRoom(now = 1_000): RoomController {
  return RoomController.create({
    roomId: 'room-1',
    roomCode: 'ABC123',
    owner: { principalId: 'p1', displayName: 'Owner' },
    now,
  });
}

function seat(room: RoomController, seatId: 'S' | 'E' | 'N' | 'W') {
  return room.snapshot.seats.find((entry) => entry.seat === seatId);
}

describe('RoomController lobby and seating', () => {
  it('creates a lobby with the owner seated in the south seat', () => {
    const room = createRoom();
    const snapshot = room.snapshot;

    expect(snapshot.phase).toBe('LOBBY');
    expect(snapshot.ownerId).toBe('p1');
    expect(snapshot.seats).toHaveLength(4);
    expect(seat(room, 'S')).toMatchObject({
      kind: 'HUMAN',
      occupantId: 'p1',
      ready: false,
    });
    expect(snapshot.members).toEqual([
      expect.objectContaining({ principalId: 'p1', role: 'PLAYER', connected: true }),
    ]);
    expect(room.events.map((event) => event.type)).toEqual([
      'ROOM_CREATED',
      'PLAYER_JOINED',
      'SEAT_TAKEN',
    ]);
    expect(snapshot.stateVersion).toBe(3);
    expect(snapshot.eventSeq).toBe(3);
  });

  it('lets players join, switch seats and leave seats', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });
    expect(seat(room, 'E')).toMatchObject({ kind: 'HUMAN', occupantId: 'p2' });

    room.takeSeat('p2', 'W', { now: 1_300 });
    expect(seat(room, 'E')).toMatchObject({ kind: 'EMPTY', occupantId: null });
    expect(seat(room, 'W')).toMatchObject({ kind: 'HUMAN', occupantId: 'p2' });
    expect(room.events.filter((event) => event.type === 'SEAT_LEFT')).toHaveLength(1);
    expect(room.events.at(-1)).toMatchObject({ type: 'SEAT_TAKEN', seat: 'W' });

    room.leaveSeat('p2', { now: 1_400 });
    expect(seat(room, 'W')).toMatchObject({ kind: 'EMPTY', occupantId: null });
    expectRoomError(() => room.leaveSeat('p2', { now: 1_500 }), 'NOT_SEATED');
  });

  it('rejects taking an occupied seat and actions from non-members', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });

    expectRoomError(() => room.takeSeat('p2', 'S', { now: 1_300 }), 'SEAT_OCCUPIED');
    expectRoomError(() => room.takeSeat('p3', 'N', { now: 1_300 }), 'NOT_A_MEMBER');
    expectRoomError(() => room.join('p2', 'Player 2', { now: 1_300 }), 'ALREADY_JOINED');
  });

  it('configures AI seats and converts an AI seat back to human when taken', () => {
    const room = createRoom();
    const aiRef = ref();
    room.configureSeat('p1', 'N', { kind: 'AI', aiBinding: aiRef }, { now: 1_100 });
    expect(seat(room, 'N')).toMatchObject({ kind: 'AI', aiBinding: aiRef });

    room.join('p2', 'Player 2', { now: 1_200 });
    room.takeSeat('p2', 'N', { now: 1_300 });
    expect(seat(room, 'N')).toMatchObject({ kind: 'HUMAN', occupantId: 'p2' });
    expect(seat(room, 'N')?.aiBinding).toBeUndefined();
  });

  it('lets a seated human configure only their own fallback and recommendation bindings', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });
    const fallback = ref('fallback');
    const recommendation = ref('recommendation');

    room.configureSeat(
      'p2',
      'E',
      { fallbackAiBinding: fallback, recommendationBinding: recommendation },
      { now: 1_300 },
    );
    expect(seat(room, 'E')).toMatchObject({
      fallbackAiBinding: fallback,
      recommendationBinding: recommendation,
    });

    room.configureSeat('p2', 'E', { fallbackAiBinding: null }, { now: 1_400 });
    expect(seat(room, 'E')?.fallbackAiBinding).toBeUndefined();
    expect(seat(room, 'E')?.recommendationBinding).toEqual(recommendation);

    expectRoomError(
      () => room.configureSeat('p1', 'E', { fallbackAiBinding: fallback }, { now: 1_500 }),
      'NOT_AUTHORIZED',
    );
    expectRoomError(
      () => room.configureSeat('p1', 'E', { kind: 'AI' }, { now: 1_500 }),
      'NOT_AUTHORIZED',
    );
    expectRoomError(
      () => room.configureSeat('p1', 'W', { fallbackAiBinding: fallback }, { now: 1_500 }),
      'INVALID_SEAT_CONFIGURATION',
    );
  });
});

describe('RoomController readiness and match freezing', () => {
  it('requires every seated human to be ready before starting', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });

    expectRoomError(() => room.startMatch('p1', { now: 1_300 }), 'NOT_READY');
    room.setReady('p1', true, { now: 1_400 });
    expectRoomError(() => room.startMatch('p1', { now: 1_500 }), 'NOT_READY');
    room.setReady('p2', true, { now: 1_600 });

    const snapshot = room.startMatch('p1', { seed: SEED, now: 1_700 });
    expect(snapshot.phase).toBe('PLAYING');
    expect(snapshot.matchId).toBe('match-8');
    expect(snapshot.frozenSeats).toEqual([
      expect.objectContaining({ seat: 'S', kind: 'HUMAN', principalId: 'p1' }),
      expect.objectContaining({ seat: 'E', kind: 'HUMAN', principalId: 'p2' }),
      expect.objectContaining({ seat: 'N', kind: 'AI', principalId: null }),
      expect.objectContaining({ seat: 'W', kind: 'AI', principalId: null }),
    ]);
    expect(room.events.some((event) => event.type === 'MATCH_STARTED')).toBe(true);

    expectRoomError(() => room.takeSeat('p1', 'N', { now: 1_800 }), 'INVALID_PHASE');
    expectRoomError(() => room.setReady('p1', false, { now: 1_800 }), 'INVALID_PHASE');
    expectRoomError(() => room.startMatch('p1', { now: 1_800 }), 'INVALID_PHASE');
  });

  it('requires explicit confirmation for a forced start and records FORCED_START', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });

    expectRoomError(
      () => room.startMatch('p1', { force: true, now: 1_300 }),
      'FORCE_CONFIRMATION_REQUIRED',
    );
    const snapshot = room.startMatch('p1', {
      force: true,
      confirmed: true,
      now: 1_400,
    });
    expect(snapshot.phase).toBe('PLAYING');
    const types = room.events.map((event) => event.type);
    expect(types.indexOf('FORCED_START')).toBeGreaterThan(-1);
    expect(types.indexOf('FORCED_START')).toBeLessThan(types.indexOf('MATCH_STARTED'));
  });

  it('freezes AI, fallback and recommendation bindings at StartMatch', () => {
    const aiRef = ref('ai');
    const defaultAi = ref('default-ai');
    const fallback = ref('fallback');
    const recommendation = ref('recommendation');
    const room = RoomController.create({
      roomId: 'room-2',
      roomCode: 'XYZ789',
      owner: { principalId: 'p1', displayName: 'Owner' },
      config: { defaultAiBinding: defaultAi },
      now: 1_000,
    });
    room.configureSeat('p1', 'N', { kind: 'AI', aiBinding: aiRef }, { now: 1_100 });
    room.configureSeat(
      'p1',
      'S',
      { fallbackAiBinding: fallback, recommendationBinding: recommendation },
      { now: 1_200 },
    );
    room.join('p2', 'Player 2', { now: 1_300 });
    room.takeSeat('p2', 'E', { now: 1_400 });
    room.setReady('p1', true, { now: 1_500 });
    room.setReady('p2', true, { now: 1_600 });

    const snapshot = room.startMatch('p1', { seed: SEED, now: 1_700 });
    expect(snapshot.frozenSeats).toEqual([
      expect.objectContaining({
        seat: 'S',
        kind: 'HUMAN',
        fallbackAiBinding: fallback,
        recommendationBinding: recommendation,
      }),
      expect.objectContaining({ seat: 'E', kind: 'HUMAN', principalId: 'p2' }),
      expect.objectContaining({ seat: 'N', kind: 'AI', aiBinding: aiRef }),
      expect.objectContaining({ seat: 'W', kind: 'AI', aiBinding: defaultAi }),
    ]);
    expectRoomError(
      () => room.configureSeat('p1', 'N', { aiBinding: ref('later') }, { now: 1_800 }),
      'INVALID_PHASE',
    );
  });

  it('finishes a match and returns to the lobby with readiness reset and observers removed', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });
    room.setReady('p1', true, { now: 1_300 });
    room.setReady('p2', true, { now: 1_400 });
    room.startMatch('p1', { seed: SEED, now: 1_500 });
    room.join('o1', 'Observer', { now: 1_600 });

    expectRoomError(() => room.finishMatch('p2', {}, { now: 1_700 }), 'OWNER_REQUIRED');
    const ended = room.finishMatch('p1', { winner: 'A' }, { now: 1_700 });
    expect(ended.phase).toBe('ENDED');
    expect(room.events.at(-1)).toMatchObject({
      type: 'MATCH_ENDED',
      payload: expect.objectContaining({ result: { winner: 'A' } }),
    });

    const lobby = room.returnToLobby('p1', { now: 1_800 });
    expect(lobby.phase).toBe('LOBBY');
    expect(lobby.frozenSeats).toBeNull();
    expect(lobby.matchId).toBeNull();
    expect(lobby.observerCount).toBe(0);
    expect(lobby.seats.filter((entry) => entry.kind === 'HUMAN').every((entry) => !entry.ready)).toBe(
      true,
    );
    expect(room.events.at(-1)).toMatchObject({ type: 'RETURNED_TO_LOBBY' });

    room.setReady('p1', true, { now: 1_900 });
    room.setReady('p2', true, { now: 2_000 });
    expect(room.startMatch('p1', { seed: SEED, now: 2_100 }).phase).toBe('PLAYING');
  });

  it('rejects finish and return-to-lobby in the wrong phase', () => {
    const room = createRoom();
    expectRoomError(() => room.finishMatch('p1', {}, { now: 1_100 }), 'INVALID_PHASE');
    expectRoomError(() => room.returnToLobby('p1', { now: 1_100 }), 'INVALID_PHASE');
  });

  it('rejects a match with no seated humans', () => {
    const room = createRoom();
    room.leaveSeat('p1', { now: 1_100 });
    expectRoomError(() => room.startMatch('p1', { now: 1_200 }), 'NO_HUMAN_SEATS');
  });

  it('rejects start from a non-owner', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    expectRoomError(() => room.startMatch('p2', { now: 1_200 }), 'OWNER_REQUIRED');
  });
});

describe('RoomController observers and owner lifecycle', () => {
  function playingRoom(): RoomController {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });
    room.startMatch('p1', { force: true, confirmed: true, now: 1_300 });
    return room;
  }

  it('routes post-start joins to read-only observers and enforces the observer limit', () => {
    const room = playingRoom();
    room.join('o1', 'Observer 1', { now: 1_400 });
    expect(room.snapshot.members.find((member) => member.principalId === 'o1')?.role).toBe(
      'OBSERVER',
    );
    expect(room.snapshot.observerCount).toBe(1);

    room.join('o2', 'Observer 2', { now: 1_500 });
    room.join('o3', 'Observer 3', { now: 1_600 });
    room.join('o4', 'Observer 4', { now: 1_700 });
    expect(room.snapshot.observerCount).toBe(4);
    expectRoomError(() => room.join('o5', 'Observer 5', { now: 1_800 }), 'OBSERVER_LIMIT');

    expectRoomError(() => room.takeSeat('o1', 'N', { now: 1_900 }), 'INVALID_PHASE');
    expectRoomError(() => room.setReady('o1', true, { now: 1_900 }), 'INVALID_PHASE');
    room.leave('o1', { now: 2_000 });
    expect(room.snapshot.observerCount).toBe(3);
    expect(room.events.at(-1)).toMatchObject({ type: 'OBSERVER_LEFT', actorId: 'o1' });
  });

  it('does not allow observer joins in the lobby', () => {
    const room = createRoom();
    expectRoomError(() => room.joinAsObserver('o1', 'Observer', { now: 1_100 }), 'INVALID_PHASE');
  });

  it('transfers ownership after the owner disconnect threshold and never auto-restores it', () => {
    const room = createRoom(1_000);
    room.join('p2', 'Player 2', { now: 1_100 });
    room.markDisconnected('p1', { now: 2_000 });

    room.tick({ now: 61_999 });
    expect(room.snapshot.ownerId).toBe('p1');
    room.tick({ now: 62_000 });
    expect(room.snapshot.ownerId).toBe('p2');
    expect(room.events.at(-1)).toMatchObject({
      type: 'OWNER_CHANGED',
      payload: expect.objectContaining({ reason: 'OWNER_DISCONNECTED', ownerId: 'p2' }),
    });

    room.markConnected('p1', { now: 63_000 });
    expect(room.snapshot.ownerId).toBe('p2');
    room.transferOwner('p2', 'p1', { now: 64_000 });
    expect(room.snapshot.ownerId).toBe('p1');
    expect(room.events.at(-1)).toMatchObject({
      type: 'OWNER_CHANGED',
      payload: expect.objectContaining({ reason: 'EXPLICIT', ownerId: 'p1' }),
    });
  });

  it('transfers ownership immediately when the owner leaves', () => {
    const room = createRoom(1_000);
    room.join('p2', 'Player 2', { now: 1_100 });
    room.leave('p1', { now: 1_200 });
    expect(room.snapshot.ownerId).toBe('p2');
    expect(room.snapshot.members.some((member) => member.principalId === 'p1')).toBe(false);
    expect(room.events.at(-1)).toMatchObject({
      type: 'OWNER_CHANGED',
      payload: expect.objectContaining({ reason: 'OWNER_LEFT', ownerId: 'p2' }),
    });
  });

  it('converts a leaving human seat to permanent AI during a match', () => {
    const room = playingRoom();
    room.leave('p2', { now: 1_400 });
    expect(seat(room, 'E')).toMatchObject({ kind: 'AI', occupantId: null, ready: false });
    expect(room.snapshot.members.some((member) => member.principalId === 'p2')).toBe(false);
    expect(room.events.find((event) => event.type === 'PLAYER_LEFT')).toMatchObject({
      seat: 'E',
      payload: expect.objectContaining({ permanent: true }),
    });

    room.join('p2', 'Player 2', { now: 1_500 });
    expect(room.snapshot.members.find((member) => member.principalId === 'p2')?.role).toBe(
      'OBSERVER',
    );
  });

  it('rejects stale expectedStateVersion mutations', () => {
    const room = createRoom();
    const version = room.snapshot.stateVersion;
    expectRoomError(
      () => room.setReady('p1', true, { expectedStateVersion: version + 1 }),
      'STATE_VERSION_MISMATCH',
    );
    const next = room.setReady('p1', true, { expectedStateVersion: version, now: 1_100 });
    expect(next.stateVersion).toBe(version + 1);
  });

  it('keeps eventSeq and stateVersion monotonic', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });
    room.configureSeat('p1', 'N', { kind: 'AI', aiBinding: ref() }, { now: 1_300 });
    room.markDisconnected('p2', { now: 1_400 });
    room.markConnected('p2', { now: 1_500 });

    let previous = 0;
    for (const event of room.events) {
      expect(event.eventSeq).toBe(previous + 1);
      expect(event.stateVersion).toBe(event.eventSeq);
      previous = event.eventSeq;
    }
  });

  it('closes an empty room once the room TTL expires', () => {
    const room = RoomController.create({
      roomId: 'room-1',
      roomCode: 'ABC123',
      owner: { principalId: 'p1', displayName: 'Owner' },
      config: { roomEmptyTtlSeconds: 60 },
      now: 1_000,
    });
    room.join('p2', 'Player 2', { now: 1_100 });
    room.markDisconnected('p1', { now: 1_200 });
    room.markDisconnected('p2', { now: 1_300 });

    expect(room.tick({ now: 61_299 }).phase).toBe('LOBBY');
    const closed = room.tick({ now: 61_300 });
    expect(closed.phase).toBe('CLOSED');
    expect(room.events.at(-1)).toMatchObject({
      type: 'ROOM_CLOSED',
      payload: expect.objectContaining({ reason: 'ROOM_TTL', emptySince: 1_300 }),
    });
    expectRoomError(() => room.join('p3', 'Player 3', { now: 61_400 }), 'ROOM_CLOSED');
  });

  it('resets the empty TTL when a player reconnects', () => {
    const room = RoomController.create({
      roomId: 'room-1',
      roomCode: 'ABC123',
      owner: { principalId: 'p1', displayName: 'Owner' },
      config: { roomEmptyTtlSeconds: 60 },
      now: 1_000,
    });
    room.markDisconnected('p1', { now: 1_100 });
    expect(room.tick({ now: 61_099 }).phase).toBe('LOBBY');

    room.markConnected('p1', { now: 61_100 });
    expect(room.tick({ now: 200_000 }).phase).toBe('LOBBY');

    room.markDisconnected('p1', { now: 200_001 });
    expect(room.tick({ now: 260_000 }).phase).toBe('LOBBY');
    expect(room.tick({ now: 260_001 }).phase).toBe('CLOSED');
  });

  it('rejects closed rooms and owner-only actions from non-owners', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    expectRoomError(() => room.close('p2', { now: 1_200 }), 'OWNER_REQUIRED');
    room.close('p1', { now: 1_300 });
    expect(room.snapshot.phase).toBe('CLOSED');
    expectRoomError(() => room.join('p3', 'Player 3', { now: 1_400 }), 'ROOM_CLOSED');
    expectRoomError(() => room.leave('p1', { now: 1_400 }), 'ROOM_CLOSED');
  });
});

describe('RoomController recovery', () => {
  it('round-trips the room aggregate and its hashed event log', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });
    room.setReady('p1', true, { now: 1_300 });
    room.setReady('p2', true, { now: 1_400 });
    room.startMatch('p1', { seed: SEED, now: 1_500 });
    room.markDisconnected('p2', { now: 1_600 });

    const snapshot = room.snapshotForRecovery();
    const restored = RoomController.restore(snapshot);

    expect(restored.snapshot).toEqual(room.snapshot);
    expect(restored.events).toEqual(room.events);
    expect(restored.verifyEventChain()).toEqual({ valid: true, brokenAt: null, reason: 'OK' });

    // The match seed is private recovery data, not part of the public snapshot.
    expect(snapshot.matchSeed).toBe(SEED);
    expect('matchSeed' in restored.snapshot).toBe(false);

    const next = restored.markConnected('p2', { now: 1_700 });
    expect(next.stateVersion).toBe(room.snapshot.stateVersion + 1);
    expect(restored.verifyEventChain().valid).toBe(true);
  });

  it('rejects a recovery snapshot with a broken event chain', () => {
    const room = createRoom();
    const tampered = structuredClone(room.snapshotForRecovery());
    (tampered.events as unknown as Array<{ hash: string }>)[0].hash = '0'.repeat(64);

    expectRoomError(() => RoomController.restore(tampered), 'INVALID_ARGUMENT');
  });
});
