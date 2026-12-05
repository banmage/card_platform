import { describe, expect, it } from 'vitest';
import type { StrategyRef } from '@card-platform/strategy-runtime';
import {
  RoomController,
  defaultEventVisibility,
  publicRoomEvents,
  roomEventHash,
  verifyRoomEventChain,
  type EventChainVerification,
  type RoomEvent,
} from '../src';

const SEED = '0'.repeat(63) + '1';

function ref(packageId = 'builtin.pig.mvp-bias'): StrategyRef {
  return { packageId, version: '1.0.0' };
}

function createRoom(now = 1_000): RoomController {
  return RoomController.create({
    roomId: 'room-events',
    roomCode: 'EVT123',
    owner: { principalId: 'p1', displayName: 'Owner' },
    now,
  });
}

function createPlayingRoom(): RoomController {
  const room = createRoom();
  room.join('p2', 'Player 2', { now: 1_100 });
  room.takeSeat('p2', 'E', { now: 1_200 });
  room.setReady('p1', true, { now: 1_300 });
  room.setReady('p2', true, { now: 1_400 });
  room.startMatch('p1', { seed: SEED, now: 1_500 });
  return room;
}

function tamper(events: readonly RoomEvent[], index: number, patch: Partial<RoomEvent>): RoomEvent[] {
  return events.map((event, current) => (current === index ? { ...event, ...patch } : event));
}

function expectInvalid(result: EventChainVerification, brokenAt: number, reason: string): void {
  expect(result).toEqual({ valid: false, brokenAt, reason });
}

describe('room event visibility', () => {
  it('assigns a default visibility to every room event type', () => {
    expect(defaultEventVisibility('ROOM_CREATED')).toBe('PUBLIC');
    expect(defaultEventVisibility('MATCH_ACTION')).toBe('PUBLIC');
    expect(defaultEventVisibility('PLAYER_DISCONNECTED')).toBe('PUBLIC');
    expect(defaultEventVisibility('AI_TAKEOVER_STARTED')).toBe('PUBLIC');
    expect(defaultEventVisibility('AI_TAKEOVER_ENDED')).toBe('PUBLIC');
    expect(defaultEventVisibility('TIMEOUT_AUTO_PLAY')).toBe('PUBLIC');
    expect(defaultEventVisibility('CONTROL_CHANGED')).toBe('PUBLIC');
    expect(defaultEventVisibility('MATCH_TICK')).toBe('AUDIT_ONLY');
  });

  it('records default and explicit visibility on events', () => {
    const room = createPlayingRoom();
    const action = room.recordMatchEvent('MATCH_ACTION', {
      at: 2_000,
      actorId: 'p1',
      seat: 'S',
      payload: { action: 'LIGHTING' },
    });
    const privateAction = room.recordMatchEvent('MATCH_ACTION', {
      at: 2_100,
      seat: 'S',
      visibility: 'SEAT_PRIVATE',
      payload: { action: 'LIGHTING' },
    });
    const tick = room.recordMatchEvent('MATCH_TICK', { at: 2_200 });

    expect(action.visibility).toBe('PUBLIC');
    expect(privateAction.visibility).toBe('SEAT_PRIVATE');
    expect(tick.visibility).toBe('AUDIT_ONLY');
  });
});

describe('room event hash chain', () => {
  it('anchors the first event at null and links every later event', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });

    const events = room.events;
    expect(events.length).toBeGreaterThan(1);
    expect(events[0]?.previousHash).toBeNull();
    for (let index = 1; index < events.length; index += 1) {
      expect(events[index]?.previousHash).toBe(events[index - 1]?.hash);
    }
    for (const event of events) {
      expect(event.hash).toMatch(/^[\da-f]{64}$/);
      expect(roomEventHash(event, event.previousHash)).toBe(event.hash);
    }
    expect(room.verifyEventChain()).toEqual({ valid: true, brokenAt: null, reason: 'OK' });
  });

  it('detects a tampered payload, visibility or previous link', () => {
    const room = createPlayingRoom();
    const events = room.events;

    expectInvalid(
      verifyRoomEventChain(
        tamper(events, 3, { payload: { tampered: true } }),
      ),
      4,
      'HASH_MISMATCH',
    );
    expectInvalid(
      verifyRoomEventChain(tamper(events, 2, { visibility: 'AUDIT_ONLY' })),
      3,
      'HASH_MISMATCH',
    );
    expectInvalid(
      verifyRoomEventChain(tamper(events, 4, { previousHash: 'f'.repeat(64) })),
      5,
      'PREVIOUS_HASH_MISMATCH',
    );
  });

  it('detects dropped events and non-monotonic sequences', () => {
    const room = createRoom();
    room.join('p2', 'Player 2', { now: 1_100 });
    room.takeSeat('p2', 'E', { now: 1_200 });

    const events = room.events;
    expectInvalid(
      verifyRoomEventChain([events[0]!, events[2]!]),
      3,
      'NON_MONOTONIC_SEQ',
    );
    expectInvalid(
      verifyRoomEventChain(tamper(events, 1, { eventSeq: 5 })),
      5,
      'NON_MONOTONIC_SEQ',
    );
  });

  it('keeps hashes stable for identical canonical content', () => {
    const room = createRoom();
    const event = room.events[0]!;
    expect(roomEventHash(event, null)).toBe(roomEventHash({ ...event }, null));
  });
});

describe('public event projection', () => {
  it('projects only PUBLIC events with an independent monotonic sequence', () => {
    const room = createPlayingRoom();
    room.recordMatchEvent('MATCH_TICK', { at: 2_000 });
    room.recordMatchEvent('MATCH_ACTION', {
      at: 2_100,
      seat: 'S',
      visibility: 'SEAT_PRIVATE',
      payload: { action: 'LIGHTING' },
    });
    room.recordMatchEvent('MATCH_ACTION', {
      at: 2_200,
      seat: 'S',
      payload: { action: 'LIGHTING' },
    });

    const publicEvents = room.publicEvents;
    expect(publicEvents.every((event) => event.visibility === 'PUBLIC')).toBe(true);
    expect(publicEvents.map((event) => event.publicSeq)).toEqual(
      publicEvents.map((_, index) => index + 1),
    );
    expect(publicEvents.at(-1)).toMatchObject({ type: 'MATCH_ACTION', seat: 'S' });
    expect(publicEvents.some((event) => event.type === 'MATCH_TICK')).toBe(false);

    const projected = publicRoomEvents(room.events);
    expect(projected).toEqual(publicEvents);
  });

  it('returns fresh projection objects on every read', () => {
    const room = createRoom();
    const first = room.publicEvents;
    const second = room.publicEvents;
    expect(first).toEqual(second);
    expect(first[0]).not.toBe(second[0]);
  });
});
