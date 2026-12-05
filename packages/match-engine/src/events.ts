import { canonicalJson, sha256Hex, type JsonValue } from '@card-platform/strategy-runtime';
import type { RoomEvent, RoomEventType } from './room';

/**
 * Event visibility for the server-side room event log.
 *
 * - `PUBLIC`: safe to project to every room member and observer.
 * - `SEAT_PRIVATE`: only the owning seat and audit readers may see the payload.
 * - `AUDIT_ONLY`: internal bookkeeping/secret state; never in the public projection.
 */
export type EventVisibility = 'PUBLIC' | 'SEAT_PRIVATE' | 'AUDIT_ONLY';

/**
 * Default visibility per room event type. Tick bookkeeping is audit-only; the
 * resulting state is broadcast as a full view, so the tick itself is not part of
 * the public event projection.
 */
export const DEFAULT_EVENT_VISIBILITY: Readonly<Record<RoomEventType, EventVisibility>> = {
  ROOM_CREATED: 'PUBLIC',
  PLAYER_JOINED: 'PUBLIC',
  OBSERVER_JOINED: 'PUBLIC',
  PLAYER_LEFT: 'PUBLIC',
  OBSERVER_LEFT: 'PUBLIC',
  SEAT_TAKEN: 'PUBLIC',
  SEAT_LEFT: 'PUBLIC',
  SEAT_CONFIGURED: 'PUBLIC',
  READY_CHANGED: 'PUBLIC',
  MATCH_STARTED: 'PUBLIC',
  MATCH_ACTION: 'PUBLIC',
  MATCH_TICK: 'AUDIT_ONLY',
  RECOMMENDATION_ISSUED: 'AUDIT_ONLY',
  FORCED_START: 'PUBLIC',
  MATCH_ENDED: 'PUBLIC',
  RETURNED_TO_LOBBY: 'PUBLIC',
  PLAYER_DISCONNECTED: 'PUBLIC',
  PLAYER_RECONNECTED: 'PUBLIC',
  AI_TAKEOVER_STARTED: 'PUBLIC',
  AI_TAKEOVER_ENDED: 'PUBLIC',
  TIMEOUT_AUTO_PLAY: 'PUBLIC',
  CONTROL_CHANGED: 'PUBLIC',
  OWNER_CHANGED: 'PUBLIC',
  ROOM_CLOSED: 'PUBLIC',
};

export function defaultEventVisibility(type: RoomEventType): EventVisibility {
  return DEFAULT_EVENT_VISIBILITY[type];
}

/** Event content that participates in the hash chain (before `hash` is attached). */
export type RoomEventHashInput = Omit<RoomEvent, 'previousHash' | 'hash'>;

/**
 * Compute the hash for one event, chaining it to the previous event hash.
 * Canonical JSON keeps the digest stable across process restarts and key order.
 */
export function roomEventHash(event: RoomEventHashInput, previousHash: string | null): string {
  const content: JsonValue = {
    eventSeq: event.eventSeq,
    stateVersion: event.stateVersion,
    type: event.type,
    at: event.at,
    visibility: event.visibility,
    actorId: event.actorId ?? null,
    seat: event.seat ?? null,
    payload: (event.payload ?? null) as JsonValue,
    previousHash,
  };
  return sha256Hex(canonicalJson(content));
}

export interface EventChainVerification {
  readonly valid: boolean;
  /** `eventSeq` of the first broken link, or `null` when the chain is intact. */
  readonly brokenAt: number | null;
  readonly reason: 'OK' | 'PREVIOUS_HASH_MISMATCH' | 'HASH_MISMATCH' | 'NON_MONOTONIC_SEQ';
}

/**
 * Verify a room event log end to end: monotonic `eventSeq`, matching
 * `previousHash` links and recomputed hashes. Any mutation of an event payload,
 * actor, seat, visibility or ordering is detected.
 */
export function verifyRoomEventChain(events: readonly RoomEvent[]): EventChainVerification {
  let previousHash: string | null = null;
  let previousSeq = 0;
  for (const event of events) {
    if (event.eventSeq !== previousSeq + 1) {
      return { valid: false, brokenAt: event.eventSeq, reason: 'NON_MONOTONIC_SEQ' };
    }
    if (event.previousHash !== previousHash) {
      return { valid: false, brokenAt: event.eventSeq, reason: 'PREVIOUS_HASH_MISMATCH' };
    }
    const expected = roomEventHash(event, previousHash);
    if (expected !== event.hash) {
      return { valid: false, brokenAt: event.eventSeq, reason: 'HASH_MISMATCH' };
    }
    previousHash = event.hash;
    previousSeq = event.eventSeq;
  }
  return { valid: true, brokenAt: null, reason: 'OK' };
}

/** One entry in the public event projection. */
export interface PublicRoomEvent extends RoomEvent {
  /** Monotonic sequence within the public projection, independent of `eventSeq`. */
  readonly publicSeq: number;
}

/**
 * Project the room event log to public events only. The projection has its own
 * sequence so audit-only gaps never leak into client-side ordering checks.
 */
export function publicRoomEvents(events: readonly RoomEvent[]): readonly PublicRoomEvent[] {
  const projected: PublicRoomEvent[] = [];
  for (const event of events) {
    if (event.visibility !== 'PUBLIC') continue;
    projected.push({ ...event, publicSeq: projected.length + 1 });
  }
  return projected;
}
