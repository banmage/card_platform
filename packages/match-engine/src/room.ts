import { SEATS, type Seat } from '@card-platform/pig-domain';
import type { StrategyRef } from '@card-platform/strategy-runtime';
import { failRoom } from './errors';
import {
  defaultEventVisibility,
  publicRoomEvents,
  roomEventHash,
  verifyRoomEventChain,
  type EventChainVerification,
  type EventVisibility,
  type PublicRoomEvent,
  type RoomEventHashInput,
} from './events';

export type RoomPhase = 'LOBBY' | 'PLAYING' | 'ENDED' | 'CLOSED';
export type MemberRole = 'PLAYER' | 'OBSERVER';
export type SeatKind = 'EMPTY' | 'HUMAN' | 'AI';
export type FrozenSeatKind = 'HUMAN' | 'AI';

export type RoomEventType =
  | 'ROOM_CREATED'
  | 'PLAYER_JOINED'
  | 'OBSERVER_JOINED'
  | 'PLAYER_LEFT'
  | 'OBSERVER_LEFT'
  | 'SEAT_TAKEN'
  | 'SEAT_LEFT'
  | 'SEAT_CONFIGURED'
  | 'READY_CHANGED'
  | 'MATCH_STARTED'
  | 'MATCH_ACTION'
  | 'MATCH_TICK'
  | 'RECOMMENDATION_ISSUED'
  | 'FORCED_START'
  | 'MATCH_ENDED'
  | 'RETURNED_TO_LOBBY'
  | 'PLAYER_DISCONNECTED'
  | 'PLAYER_RECONNECTED'
  | 'AI_TAKEOVER_STARTED'
  | 'AI_TAKEOVER_ENDED'
  | 'TIMEOUT_AUTO_PLAY'
  | 'CONTROL_CHANGED'
  | 'OWNER_CHANGED'
  | 'ROOM_CLOSED';

export type OwnerChangeReason = 'OWNER_DISCONNECTED' | 'OWNER_LEFT' | 'EXPLICIT' | 'FIRST_PLAYER';

export interface RoomConfig {
  /** Seconds before a disconnected owner loses owner rights. Default: 60. */
  readonly ownerTransferSeconds?: number;
  /** Maximum read-only observers. Default: 4. */
  readonly observerLimit?: number;
  /** Seconds an empty room is retained before it is closed. Default: 600. */
  readonly roomEmptyTtlSeconds?: number;
  /** AI binding used for empty seats at StartMatch when the seat has no explicit binding. */
  readonly defaultAiBinding?: StrategyRef;
}

export interface NormalizedRoomConfig {
  readonly ownerTransferSeconds: number;
  readonly observerLimit: number;
  readonly roomEmptyTtlSeconds: number;
  readonly defaultAiBinding?: StrategyRef;
}

export interface RoomMember {
  readonly principalId: string;
  readonly displayName: string;
  readonly role: MemberRole;
  readonly connected: boolean;
  readonly joinedAt: number;
  readonly lastSeenAt: number;
}

export interface SeatState {
  readonly seat: Seat;
  readonly kind: SeatKind;
  readonly occupantId: string | null;
  readonly ready: boolean;
  readonly aiBinding?: StrategyRef;
  readonly fallbackAiBinding?: StrategyRef;
  readonly recommendationBinding?: StrategyRef;
}

export interface FrozenSeat {
  readonly seat: Seat;
  readonly kind: FrozenSeatKind;
  readonly principalId: string | null;
  readonly aiBinding?: StrategyRef;
  readonly fallbackAiBinding?: StrategyRef;
  readonly recommendationBinding?: StrategyRef;
}

export interface RoomEvent {
  readonly eventSeq: number;
  readonly stateVersion: number;
  readonly type: RoomEventType;
  readonly at: number;
  readonly visibility: EventVisibility;
  readonly actorId?: string;
  readonly seat?: Seat;
  readonly payload?: Readonly<Record<string, unknown>>;
  /** Hash of the previous event, or `null` for the first event. */
  readonly previousHash: string | null;
  /** SHA-256 of the canonical event content plus `previousHash`. */
  readonly hash: string;
}

export interface RoomSnapshot {
  readonly roomId: string;
  readonly roomCode: string;
  readonly phase: RoomPhase;
  readonly ownerId: string | null;
  readonly createdAt: number;
  readonly config: NormalizedRoomConfig;
  readonly members: readonly RoomMember[];
  readonly seats: readonly SeatState[];
  readonly frozenSeats: readonly FrozenSeat[] | null;
  readonly matchId: string | null;
  readonly observerCount: number;
  readonly stateVersion: number;
  readonly eventSeq: number;
}

/** Recoverable room aggregate including the full hashed event log. */
export interface RoomControllerSnapshot {
  readonly version: 1;
  readonly room: RoomSnapshot;
  readonly ownerDisconnectedAt: number | null;
  /** Time the room last lost its final connected player, or `null` when active. */
  readonly emptySince?: number | null;
  /** Server-only match seed; never part of the public room snapshot. */
  readonly matchSeed: string | null;
  readonly events: readonly RoomEvent[];
  readonly eventHash: string | null;
}

export interface CreateRoomOptions {
  readonly roomId: string;
  readonly roomCode: string;
  readonly owner: {
    readonly principalId: string;
    readonly displayName: string;
  };
  /** Seat the owner occupies on creation. Default: S. */
  readonly ownerSeat?: Seat;
  readonly config?: RoomConfig;
  readonly now?: number;
}

export interface RoomMutationOptions {
  readonly expectedStateVersion?: number;
  readonly now?: number;
}

export interface LeaveRoomOptions extends RoomMutationOptions {
  /** Why the player left; control takeover uses a distinct audit reason. */
  readonly reason?: 'PLAYER_LEFT' | 'RECONNECT_WINDOW_EXPIRED';
}

export interface SeatConfigurationPatch {
  readonly kind?: 'EMPTY' | 'AI';
  readonly aiBinding?: StrategyRef | null;
  readonly fallbackAiBinding?: StrategyRef | null;
  readonly recommendationBinding?: StrategyRef | null;
}

export interface StartMatchOptions extends RoomMutationOptions {
  readonly force?: boolean;
  readonly confirmed?: boolean;
  readonly matchId?: string;
  /** Stored privately by the room engine; never exposed in the public snapshot. */
  readonly seed?: string;
}

const DEFAULT_CONFIG = {
  ownerTransferSeconds: 60,
  observerLimit: 4,
  roomEmptyTtlSeconds: 600,
} as const;

function normalizeConfig(config: RoomConfig | undefined): NormalizedRoomConfig {
  const ownerTransferSeconds = config?.ownerTransferSeconds ?? DEFAULT_CONFIG.ownerTransferSeconds;
  const observerLimit = config?.observerLimit ?? DEFAULT_CONFIG.observerLimit;
  const roomEmptyTtlSeconds = config?.roomEmptyTtlSeconds ?? DEFAULT_CONFIG.roomEmptyTtlSeconds;
  if (!Number.isInteger(ownerTransferSeconds) || ownerTransferSeconds < 0) {
    failRoom('INVALID_ARGUMENT', 'ownerTransferSeconds must be a non-negative integer');
  }
  if (!Number.isInteger(observerLimit) || observerLimit < 0) {
    failRoom('INVALID_ARGUMENT', 'observerLimit must be a non-negative integer');
  }
  if (!Number.isInteger(roomEmptyTtlSeconds) || roomEmptyTtlSeconds < 0) {
    failRoom('INVALID_ARGUMENT', 'roomEmptyTtlSeconds must be a non-negative integer');
  }
  return {
    ownerTransferSeconds,
    observerLimit,
    roomEmptyTtlSeconds,
    ...(config?.defaultAiBinding ? { defaultAiBinding: config.defaultAiBinding } : {}),
  };
}

function emptySeats(): Record<Seat, SeatState> {
  return Object.fromEntries(
    SEATS.map((seat) => [seat, { seat, kind: 'EMPTY', occupantId: null, ready: false }]),
  ) as Record<Seat, SeatState>;
}

function isValidSeed(seed: string): boolean {
  return /^[\da-f]{64}$/i.test(seed);
}

function cloneRef(ref: StrategyRef | undefined): StrategyRef | undefined {
  return ref ? { ...ref } : undefined;
}

function cloneSeat(seat: SeatState): SeatState {
  return {
    ...seat,
    ...(seat.aiBinding ? { aiBinding: cloneRef(seat.aiBinding) } : {}),
    ...(seat.fallbackAiBinding ? { fallbackAiBinding: cloneRef(seat.fallbackAiBinding) } : {}),
    ...(seat.recommendationBinding ? { recommendationBinding: cloneRef(seat.recommendationBinding) } : {}),
  };
}

function cloneFrozenSeat(seat: FrozenSeat): FrozenSeat {
  return {
    ...seat,
    ...(seat.aiBinding ? { aiBinding: cloneRef(seat.aiBinding) } : {}),
    ...(seat.fallbackAiBinding ? { fallbackAiBinding: cloneRef(seat.fallbackAiBinding) } : {}),
    ...(seat.recommendationBinding ? { recommendationBinding: cloneRef(seat.recommendationBinding) } : {}),
  };
}

interface MutableRoomState {
  roomId: string;
  roomCode: string;
  phase: RoomPhase;
  ownerId: string | null;
  ownerDisconnectedAt: number | null;
  /** Time the room last had no connected players, or `null` when active. */
  emptySince: number | null;
  createdAt: number;
  config: NormalizedRoomConfig;
  members: Map<string, RoomMember>;
  seats: Record<Seat, SeatState>;
  frozenSeats: FrozenSeat[] | null;
  matchId: string | null;
  matchSeed: string | null;
  stateVersion: number;
  eventSeq: number;
  events: RoomEvent[];
  /** Hash of the last appended event; anchors the next link in the chain. */
  eventHash: string | null;
}

/**
 * In-memory room/lobby aggregate for phase 1B-1.
 *
 * It owns seat assignment, readiness, owner transfer and StartMatch freezing.
 * It deliberately does not own the game state, strategy registry or transport;
 * those are composed by the server layer so the room rules stay deterministic
 * and easy to test.
 */
export class RoomController {
  private readonly state: MutableRoomState;

  private constructor(state: MutableRoomState) {
    this.state = state;
  }

  static create(options: CreateRoomOptions): RoomController {
    if (!options.roomId.trim()) failRoom('INVALID_ARGUMENT', 'roomId must not be empty');
    if (!options.roomCode.trim()) failRoom('INVALID_ARGUMENT', 'roomCode must not be empty');
    if (!options.owner.principalId.trim()) {
      failRoom('INVALID_ARGUMENT', 'owner principalId must not be empty');
    }
    if (!options.owner.displayName.trim()) {
      failRoom('INVALID_ARGUMENT', 'owner displayName must not be empty');
    }
    const now = options.now ?? Date.now();
    const room = new RoomController({
      roomId: options.roomId,
      roomCode: options.roomCode,
      phase: 'LOBBY',
      ownerId: options.owner.principalId,
      ownerDisconnectedAt: null,
      emptySince: null,
      createdAt: now,
      config: normalizeConfig(options.config),
      members: new Map(),
      seats: emptySeats(),
      frozenSeats: null,
      matchId: null,
      matchSeed: null,
      stateVersion: 0,
      eventSeq: 0,
      events: [],
      eventHash: null,
    });
    room.emit('ROOM_CREATED', {
      at: now,
      actorId: options.owner.principalId,
      payload: { roomId: options.roomId, roomCode: options.roomCode },
    });
    room.addMember(options.owner.principalId, options.owner.displayName, 'PLAYER', now);
    room.takeSeatInternal(options.owner.principalId, options.ownerSeat ?? 'S', now);
    return room;
  }

  get snapshot(): RoomSnapshot {
    return {
      roomId: this.state.roomId,
      roomCode: this.state.roomCode,
      phase: this.state.phase,
      ownerId: this.state.ownerId,
      createdAt: this.state.createdAt,
      config: {
        ...this.state.config,
        ...(this.state.config.defaultAiBinding
          ? { defaultAiBinding: cloneRef(this.state.config.defaultAiBinding) }
          : {}),
      },
      members: [...this.state.members.values()]
        .map((member) => ({ ...member }))
        .sort((left, right) => left.joinedAt - right.joinedAt),
      seats: SEATS.map((seat) => cloneSeat(this.state.seats[seat])),
      frozenSeats: this.state.frozenSeats?.map(cloneFrozenSeat) ?? null,
      matchId: this.state.matchId,
      observerCount: this.observerCount(),
      stateVersion: this.state.stateVersion,
      eventSeq: this.state.eventSeq,
    };
  }

  get events(): readonly RoomEvent[] {
    return this.state.events.map((event) => ({ ...event }));
  }

  /** Public projection with its own monotonic `publicSeq`. */
  get publicEvents(): readonly PublicRoomEvent[] {
    return publicRoomEvents(this.state.events);
  }

  /** Verify event ordering and the hash chain. */
  verifyEventChain(): EventChainVerification {
    return verifyRoomEventChain(this.state.events);
  }

  /** Capture the room aggregate and event log for recovery. */
  snapshotForRecovery(): RoomControllerSnapshot {
    return structuredClone({
      version: 1,
      room: this.snapshot,
      ownerDisconnectedAt: this.state.ownerDisconnectedAt,
      emptySince: this.state.emptySince,
      matchSeed: this.state.matchSeed,
      events: this.state.events,
      eventHash: this.state.eventHash,
    });
  }

  static restore(snapshot: RoomControllerSnapshot): RoomController {
    if (snapshot.version !== 1) {
      failRoom('INVALID_ARGUMENT', `Unsupported room snapshot version: ${String(snapshot.version)}`);
    }
    const verification = verifyRoomEventChain(snapshot.events);
    if (!verification.valid) {
      failRoom('INVALID_ARGUMENT', 'Room event chain verification failed', {
        brokenAt: verification.brokenAt,
        reason: verification.reason,
      });
    }
    const last = snapshot.events.at(-1);
    const lastVersion = last?.stateVersion ?? 0;
    const lastSeq = last?.eventSeq ?? 0;
    const lastHash = last?.hash ?? null;
    if (
      snapshot.room.stateVersion !== lastVersion ||
      snapshot.room.eventSeq !== lastSeq ||
      snapshot.eventHash !== lastHash
    ) {
      failRoom('INVALID_ARGUMENT', 'Room snapshot counters do not match the event log');
    }
    const room = structuredClone(snapshot.room);
    const members = new Map<string, RoomMember>();
    for (const member of room.members) {
      if (members.has(member.principalId)) {
        failRoom('INVALID_ARGUMENT', `Duplicate room member ${member.principalId}`);
      }
      members.set(member.principalId, { ...member });
    }
    const seats = {} as Record<Seat, SeatState>;
    for (const seat of room.seats) {
      if (!SEATS.includes(seat.seat) || seats[seat.seat]) {
        failRoom('INVALID_ARGUMENT', `Invalid or duplicate room seat ${String(seat.seat)}`);
      }
      seats[seat.seat] = { ...seat };
    }
    for (const seat of SEATS) {
      if (!seats[seat]) failRoom('INVALID_ARGUMENT', `Room snapshot is missing seat ${seat}`);
    }
    return new RoomController({
      roomId: room.roomId,
      roomCode: room.roomCode,
      phase: room.phase,
      ownerId: room.ownerId,
      ownerDisconnectedAt: snapshot.ownerDisconnectedAt,
      emptySince: snapshot.emptySince ?? null,
      createdAt: room.createdAt,
      config: { ...room.config },
      members,
      seats,
      frozenSeats: room.frozenSeats?.map((seat) => ({ ...seat })) ?? null,
      matchId: room.matchId,
      matchSeed: snapshot.matchSeed,
      stateVersion: room.stateVersion,
      eventSeq: room.eventSeq,
      events: snapshot.events.map((event) => structuredClone(event)),
      eventHash: snapshot.eventHash,
    });
  }

  /** Record an authoritative match mutation in the room event sequence. */
  recordMatchEvent(
    type: Extract<RoomEventType, 'MATCH_ACTION' | 'MATCH_TICK'>,
    data: {
      at: number;
      visibility?: EventVisibility;
      actorId?: string;
      seat?: Seat;
      payload?: Readonly<Record<string, unknown>>;
    },
  ): RoomEvent {
    this.assertNotClosed();
    return this.emit(type, data);
  }

  /** Record an audit-only recommendation response for one seat decision. */
  recordRecommendation(data: {
    at: number;
    actorId: string;
    seat: Seat;
    payload: Readonly<Record<string, unknown>>;
  }): RoomEvent {
    this.assertNotClosed();
    return this.emit('RECOMMENDATION_ISSUED', {
      ...data,
      visibility: 'AUDIT_ONLY',
    });
  }

  /** Record a public control-history event mirrored from the match runtime. */
  recordControlEvent(
    type: Extract<
      RoomEventType,
      'AI_TAKEOVER_STARTED' | 'AI_TAKEOVER_ENDED' | 'TIMEOUT_AUTO_PLAY' | 'CONTROL_CHANGED'
    >,
    data: {
      at: number;
      visibility?: EventVisibility;
      actorId?: string;
      seat?: Seat;
      payload?: Readonly<Record<string, unknown>>;
    },
  ): RoomEvent {
    this.assertNotClosed();
    return this.emit(type, data);
  }

  join(
    principalId: string,
    displayName: string,
    options: RoomMutationOptions = {},
  ): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    const now = this.now(options);
    if (this.state.members.has(principalId)) {
      failRoom('ALREADY_JOINED', `Principal ${principalId} is already in the room`);
    }
    if (this.state.phase === 'LOBBY') {
      this.addMember(principalId, displayName, 'PLAYER', now);
      this.ensureOwner(now);
    } else {
      this.addObserver(principalId, displayName, now);
    }
    return this.snapshot;
  }

  joinAsObserver(
    principalId: string,
    displayName: string,
    options: RoomMutationOptions = {},
  ): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    if (this.state.phase === 'LOBBY') {
      failRoom('INVALID_PHASE', 'Observers can only join after the match starts');
    }
    if (this.state.members.has(principalId)) {
      failRoom('ALREADY_JOINED', `Principal ${principalId} is already in the room`);
    }
    this.addObserver(principalId, displayName, this.now(options));
    return this.snapshot;
  }

  leave(principalId: string, options: LeaveRoomOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    const now = this.now(options);
    const member = this.requireMember(principalId);
    const reason = options.reason ?? 'PLAYER_LEFT';

    if (member.role === 'OBSERVER') {
      this.state.members.delete(principalId);
      this.refreshEmptySince(now);
      this.emit('OBSERVER_LEFT', { at: now, actorId: principalId });
      return this.snapshot;
    }

    const seat = this.seatOf(principalId);
    if (seat) {
      if (this.state.phase === 'LOBBY') {
        this.state.seats[seat] = { seat, kind: 'EMPTY', occupantId: null, ready: false };
        this.emit('SEAT_LEFT', {
          at: now,
          actorId: principalId,
          seat,
          payload: { reason: 'PLAYER_LEFT' },
        });
      } else {
        this.state.seats[seat] = { seat, kind: 'AI', occupantId: null, ready: false };
        this.emit('PLAYER_LEFT', {
          at: now,
          actorId: principalId,
          seat,
          payload: { permanent: true, reason },
        });
      }
    }

    this.state.members.delete(principalId);
    this.refreshEmptySince(now);
    if (this.state.phase === 'LOBBY') {
      this.emit('PLAYER_LEFT', { at: now, actorId: principalId });
    }
    if (this.state.ownerId === principalId) {
      this.state.ownerDisconnectedAt = null;
      this.transferOwnerAfterDeparture(now);
    }
    return this.snapshot;
  }

  takeSeat(principalId: string, seat: Seat, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('LOBBY', 'Seats can only change in the lobby');
    const now = this.now(options);
    const member = this.requireMember(principalId);
    if (member.role === 'OBSERVER') {
      failRoom('OBSERVER_CANNOT_SEAT', 'Observers cannot take a seat');
    }
    if (!member.connected) {
      failRoom('NOT_AUTHORIZED', 'A disconnected player cannot take a seat');
    }
    this.takeSeatInternal(principalId, seat, now);
    return this.snapshot;
  }

  leaveSeat(principalId: string, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('LOBBY', 'Seats can only change in the lobby');
    const now = this.now(options);
    const member = this.requireMember(principalId);
    if (member.role === 'OBSERVER') {
      failRoom('OBSERVER_CANNOT_SEAT', 'Observers cannot change seats');
    }
    const seat = this.seatOf(principalId);
    if (!seat) failRoom('NOT_SEATED', 'Principal is not seated');
    this.state.seats[seat] = { seat, kind: 'EMPTY', occupantId: null, ready: false };
    this.emit('SEAT_LEFT', { at: now, actorId: principalId, seat });
    return this.snapshot;
  }

  configureSeat(
    actorId: string,
    seat: Seat,
    patch: SeatConfigurationPatch,
    options: RoomMutationOptions = {},
  ): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('LOBBY', 'Seat configuration is only allowed in the lobby');
    const now = this.now(options);
    const actor = this.requireMember(actorId);
    if (actor.role === 'OBSERVER') {
      failRoom('OBSERVER_CANNOT_SEAT', 'Observers cannot configure seats');
    }
    const current = this.state.seats[seat];
    const isOwner = this.state.ownerId === actorId;
    const isOccupant = current.occupantId === actorId;

    if (current.kind === 'HUMAN') {
      if (!isOccupant) {
        failRoom('NOT_AUTHORIZED', 'Only the seated human can configure their own fallback/recommendation');
      }
      if (patch.kind !== undefined || patch.aiBinding !== undefined) {
        failRoom('INVALID_SEAT_CONFIGURATION', 'A human seat cannot be converted or given an AI binding');
      }
      const fallback =
        patch.fallbackAiBinding === undefined
          ? current.fallbackAiBinding
          : patch.fallbackAiBinding ?? undefined;
      const recommendation =
        patch.recommendationBinding === undefined
          ? current.recommendationBinding
          : patch.recommendationBinding ?? undefined;
      this.state.seats[seat] = {
        seat,
        kind: 'HUMAN',
        occupantId: current.occupantId,
        ready: current.ready,
        ...(fallback ? { fallbackAiBinding: fallback } : {}),
        ...(recommendation ? { recommendationBinding: recommendation } : {}),
      };
    } else {
      if (!isOwner) {
        failRoom('NOT_AUTHORIZED', 'Only the owner can configure empty or AI seats');
      }
      if (patch.fallbackAiBinding !== undefined || patch.recommendationBinding !== undefined) {
        failRoom(
          'INVALID_SEAT_CONFIGURATION',
          'fallback/recommendation bindings only apply to human seats',
        );
      }
      const nextKind = patch.kind ?? (patch.aiBinding !== undefined ? 'AI' : current.kind);
      if (nextKind === 'EMPTY') {
        this.state.seats[seat] = { seat, kind: 'EMPTY', occupantId: null, ready: false };
      } else {
        this.state.seats[seat] = {
          seat,
          kind: 'AI',
          occupantId: null,
          ready: false,
          ...(patch.aiBinding === null
            ? {}
            : patch.aiBinding !== undefined
              ? { aiBinding: patch.aiBinding }
              : current.aiBinding
                ? { aiBinding: current.aiBinding }
                : {}),
        };
      }
    }

    this.emit('SEAT_CONFIGURED', {
      at: now,
      actorId,
      seat,
      payload: {
        kind: this.state.seats[seat].kind,
        ...(this.state.seats[seat].aiBinding
          ? { aiBinding: this.state.seats[seat].aiBinding }
          : {}),
      },
    });
    return this.snapshot;
  }

  setReady(principalId: string, ready: boolean, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('LOBBY', 'Ready state can only change in the lobby');
    const now = this.now(options);
    const member = this.requireMember(principalId);
    if (member.role === 'OBSERVER') {
      failRoom('OBSERVER_CANNOT_SEAT', 'Observers cannot ready up');
    }
    const seat = this.seatOf(principalId);
    if (!seat) failRoom('NOT_SEATED', 'Only seated humans can ready up');
    this.state.seats[seat] = { ...this.state.seats[seat], ready };
    this.emit('READY_CHANGED', { at: now, actorId: principalId, seat, payload: { ready } });
    return this.snapshot;
  }

  startMatch(actorId: string, options: StartMatchOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('LOBBY', 'Match can only start from the lobby');
    const now = this.now(options);
    this.requireOwner(actorId);

    const humanSeats = SEATS.filter((seat) => this.state.seats[seat].kind === 'HUMAN');
    if (humanSeats.length === 0) {
      failRoom('NO_HUMAN_SEATS', 'A product match requires at least one seated human');
    }
    const notReady = humanSeats.filter((seat) => !this.state.seats[seat].ready);
    if (notReady.length > 0) {
      if (!options.force) {
        failRoom('NOT_READY', 'All seated humans must be ready', { seats: notReady });
      }
      if (!options.confirmed) {
        failRoom(
          'FORCE_CONFIRMATION_REQUIRED',
          'Forced start requires an explicit confirmation',
          { seats: notReady },
        );
      }
    }

    if (options.seed !== undefined && !isValidSeed(options.seed)) {
      failRoom('INVALID_ARGUMENT', 'Match seed must contain 64 hexadecimal characters');
    }

    const frozenSeats: FrozenSeat[] = SEATS.map((seat) => {
      const current = this.state.seats[seat];
      if (current.kind === 'HUMAN') {
        return {
          seat,
          kind: 'HUMAN',
          principalId: current.occupantId,
          ...(current.fallbackAiBinding
            ? { fallbackAiBinding: cloneRef(current.fallbackAiBinding) }
            : {}),
          ...(current.recommendationBinding
            ? { recommendationBinding: cloneRef(current.recommendationBinding) }
            : {}),
        };
      }
      const binding = current.aiBinding ?? this.state.config.defaultAiBinding;
      return {
        seat,
        kind: 'AI',
        principalId: null,
        ...(binding ? { aiBinding: cloneRef(binding) } : {}),
      };
    });

    if (notReady.length > 0) {
      this.emit('FORCED_START', {
        at: now,
        actorId,
        payload: { seats: notReady, reason: 'FORCE_CONFIRMED' },
      });
    }
    this.state.phase = 'PLAYING';
    this.state.frozenSeats = frozenSeats;
    this.state.matchId = options.matchId ?? `match-${this.state.stateVersion + 1}`;
    this.state.matchSeed = options.seed ?? null;
    this.emit('MATCH_STARTED', {
      at: now,
      actorId,
      payload: {
        matchId: this.state.matchId,
        forced: notReady.length > 0,
        seats: frozenSeats,
      },
    });
    return this.snapshot;
  }

  finishMatch(
    actorId: string,
    result: Readonly<Record<string, unknown>> = {},
    options: RoomMutationOptions = {},
  ): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('PLAYING', 'Only a running match can be finished');
    const now = this.now(options);
    this.requireOwner(actorId);
    this.state.phase = 'ENDED';
    this.emit('MATCH_ENDED', {
      at: now,
      actorId,
      payload: { matchId: this.state.matchId, result },
    });
    return this.snapshot;
  }

  returnToLobby(actorId: string, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertPhase('ENDED', 'Return to lobby is only allowed after the match ends');
    const now = this.now(options);
    this.requireOwner(actorId);
    for (const member of [...this.state.members.values()]) {
      if (member.role === 'OBSERVER') {
        this.state.members.delete(member.principalId);
        this.emit('OBSERVER_LEFT', { at: now, actorId: member.principalId });
      }
    }
    for (const seat of SEATS) {
      const current = this.state.seats[seat];
      if (current.kind === 'HUMAN') {
        this.state.seats[seat] = { ...current, ready: false };
      }
    }
    this.state.phase = 'LOBBY';
    this.state.frozenSeats = null;
    this.state.matchId = null;
    this.state.matchSeed = null;
    this.emit('RETURNED_TO_LOBBY', { at: now, actorId });
    return this.snapshot;
  }

  markDisconnected(principalId: string, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    const now = this.now(options);
    const member = this.requireMember(principalId);
    this.state.members.set(principalId, {
      ...member,
      connected: false,
      lastSeenAt: now,
    });
    this.refreshEmptySince(now);
    if (this.state.ownerId === principalId) {
      this.state.ownerDisconnectedAt = now;
    }
    const seat = this.seatOf(principalId);
    this.emit('PLAYER_DISCONNECTED', {
      at: now,
      actorId: principalId,
      ...(seat ? { seat } : {}),
      payload: { reason: 'DISCONNECTED' },
    });
    return this.snapshot;
  }

  markConnected(principalId: string, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    const now = this.now(options);
    const member = this.requireMember(principalId);
    this.state.members.set(principalId, {
      ...member,
      connected: true,
      lastSeenAt: now,
    });
    this.refreshEmptySince(now);
    if (this.state.ownerId === principalId) {
      this.state.ownerDisconnectedAt = null;
    }
    const seat = this.seatOf(principalId);
    this.emit('PLAYER_RECONNECTED', {
      at: now,
      actorId: principalId,
      ...(seat ? { seat } : {}),
      payload: { reason: 'RECONNECTED' },
    });
    return this.snapshot;
  }

  tick(options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    const now = this.now(options);
    if (
      this.state.ownerId &&
      this.state.ownerDisconnectedAt !== null &&
      now - this.state.ownerDisconnectedAt >= this.state.config.ownerTransferSeconds * 1000
    ) {
      const candidate = this.earliestConnectedPlayer(this.state.ownerId);
      if (candidate) {
        this.setOwner(candidate.principalId, 'OWNER_DISCONNECTED', now);
      }
    }
    if (
      this.state.phase !== 'CLOSED' &&
      this.state.emptySince !== null &&
      now - this.state.emptySince >= this.state.config.roomEmptyTtlSeconds * 1_000
    ) {
      this.state.phase = 'CLOSED';
      this.emit('ROOM_CLOSED', {
        at: now,
        payload: { reason: 'ROOM_TTL', emptySince: this.state.emptySince },
      });
    }
    return this.snapshot;
  }

  transferOwner(
    actorId: string,
    targetPrincipalId: string,
    options: RoomMutationOptions = {},
  ): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    const now = this.now(options);
    this.requireOwner(actorId);
    const target = this.requireMember(targetPrincipalId);
    if (target.role !== 'PLAYER' || !target.connected) {
      failRoom('NOT_AUTHORIZED', 'Owner can only transfer to a connected player');
    }
    if (targetPrincipalId === this.state.ownerId) return this.snapshot;
    this.setOwner(targetPrincipalId, 'EXPLICIT', now);
    return this.snapshot;
  }

  close(actorId: string, options: RoomMutationOptions = {}): RoomSnapshot {
    this.assertVersion(options);
    this.assertNotClosed();
    const now = this.now(options);
    this.requireOwner(actorId);
    this.state.phase = 'CLOSED';
    this.emit('ROOM_CLOSED', { at: now, actorId });
    return this.snapshot;
  }

  private addMember(
    principalId: string,
    displayName: string,
    role: MemberRole,
    now: number,
  ): void {
    if (!principalId.trim()) failRoom('INVALID_ARGUMENT', 'principalId must not be empty');
    if (!displayName.trim()) failRoom('INVALID_ARGUMENT', 'displayName must not be empty');
    if (this.state.members.has(principalId)) {
      failRoom('ALREADY_JOINED', `Principal ${principalId} is already in the room`);
    }
    this.state.members.set(principalId, {
      principalId,
      displayName,
      role,
      connected: true,
      joinedAt: now,
      lastSeenAt: now,
    });
    this.refreshEmptySince(now);
    this.emit(role === 'PLAYER' ? 'PLAYER_JOINED' : 'OBSERVER_JOINED', {
      at: now,
      actorId: principalId,
    });
  }

  /** Track when the room loses its final connected player. */
  private refreshEmptySince(now: number): void {
    const hasConnectedPlayer = [...this.state.members.values()].some(
      (member) => member.role === 'PLAYER' && member.connected,
    );
    if (hasConnectedPlayer) {
      this.state.emptySince = null;
    } else if (this.state.emptySince === null) {
      this.state.emptySince = now;
    }
  }

  private addObserver(principalId: string, displayName: string, now: number): void {
    if (this.observerCount() >= this.state.config.observerLimit) {
      failRoom('OBSERVER_LIMIT', 'Observer limit reached', {
        limit: this.state.config.observerLimit,
      });
    }
    this.addMember(principalId, displayName, 'OBSERVER', now);
  }

  private ensureOwner(now: number): void {
    if (this.state.ownerId) return;
    const candidate = this.earliestConnectedPlayer();
    if (candidate) this.setOwner(candidate.principalId, 'FIRST_PLAYER', now);
  }

  private takeSeatInternal(principalId: string, seat: Seat, now: number): void {
    const currentSeat = this.seatOf(principalId);
    if (currentSeat === seat) return;
    const target = this.state.seats[seat];
    if (target.occupantId && target.occupantId !== principalId) {
      failRoom('SEAT_OCCUPIED', `Seat ${seat} is already occupied`, { seat });
    }
    if (currentSeat) {
      this.state.seats[currentSeat] = {
        seat: currentSeat,
        kind: 'EMPTY',
        occupantId: null,
        ready: false,
      };
      this.emit('SEAT_LEFT', {
        at: now,
        actorId: principalId,
        seat: currentSeat,
        payload: { reason: 'SWITCH' },
      });
    }
    this.state.seats[seat] = {
      seat,
      kind: 'HUMAN',
      occupantId: principalId,
      ready: false,
    };
    this.emit('SEAT_TAKEN', {
      at: now,
      actorId: principalId,
      seat,
      ...(currentSeat ? { payload: { from: currentSeat } } : {}),
    });
  }

  private setOwner(principalId: string, reason: OwnerChangeReason, now: number): void {
    const previous = this.state.ownerId;
    this.state.ownerId = principalId;
    this.state.ownerDisconnectedAt = null;
    this.emit('OWNER_CHANGED', {
      at: now,
      actorId: principalId,
      payload: { previous, ownerId: principalId, reason },
    });
  }

  private transferOwnerAfterDeparture(now: number): void {
    const candidate = this.earliestConnectedPlayer();
    if (candidate) {
      this.setOwner(candidate.principalId, 'OWNER_LEFT', now);
    } else {
      this.state.ownerId = null;
      this.state.ownerDisconnectedAt = null;
    }
  }

  private earliestConnectedPlayer(excludePrincipalId?: string): RoomMember | undefined {
    return [...this.state.members.values()]
      .filter(
        (member) =>
          member.role === 'PLAYER' &&
          member.connected &&
          member.principalId !== excludePrincipalId,
      )
      .sort((left, right) => left.joinedAt - right.joinedAt)[0];
  }

  private observerCount(): number {
    return [...this.state.members.values()].filter((member) => member.role === 'OBSERVER').length;
  }

  private seatOf(principalId: string): Seat | undefined {
    return SEATS.find((seat) => this.state.seats[seat].occupantId === principalId);
  }

  private requireMember(principalId: string): RoomMember {
    const member = this.state.members.get(principalId);
    if (!member) failRoom('NOT_A_MEMBER', `Principal ${principalId} is not in the room`);
    return member;
  }

  private requireOwner(principalId: string): void {
    if (!this.state.ownerId || this.state.ownerId !== principalId) {
      failRoom('OWNER_REQUIRED', 'Only the room owner can perform this action');
    }
  }

  private assertVersion(options: RoomMutationOptions): void {
    if (
      options.expectedStateVersion !== undefined &&
      options.expectedStateVersion !== this.state.stateVersion
    ) {
      failRoom('STATE_VERSION_MISMATCH', 'Room state version does not match', {
        expected: options.expectedStateVersion,
        actual: this.state.stateVersion,
      });
    }
  }

  private assertPhase(expected: RoomPhase, message: string): void {
    if (this.state.phase !== expected) {
      failRoom('INVALID_PHASE', message, {
        expected,
        actual: this.state.phase,
      });
    }
  }

  private assertNotClosed(): void {
    if (this.state.phase === 'CLOSED') failRoom('ROOM_CLOSED', 'Room is closed');
  }

  private now(options: RoomMutationOptions): number {
    return options.now ?? Date.now();
  }

  private emit(
    type: RoomEventType,
    data: {
      at: number;
      visibility?: EventVisibility;
      actorId?: string;
      seat?: Seat;
      payload?: Readonly<Record<string, unknown>>;
    },
  ): RoomEvent {
    this.state.eventSeq += 1;
    this.state.stateVersion += 1;
    const input: RoomEventHashInput = {
      eventSeq: this.state.eventSeq,
      stateVersion: this.state.stateVersion,
      type,
      at: data.at,
      visibility: data.visibility ?? defaultEventVisibility(type),
      ...(data.actorId ? { actorId: data.actorId } : {}),
      ...(data.seat ? { seat: data.seat } : {}),
      ...(data.payload ? { payload: data.payload } : {}),
    };
    const event: RoomEvent = {
      ...input,
      previousHash: this.state.eventHash,
      hash: roomEventHash(input, this.state.eventHash),
    };
    this.state.eventHash = event.hash;
    this.state.events.push(event);
    return event;
  }
}
