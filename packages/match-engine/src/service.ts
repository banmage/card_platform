import type { Seat } from '@card-platform/pig-domain';
import { ControlTracker } from './control';
import {
  RequestLedger,
  assertExpectedStateVersion,
  assertObserverMessage,
  failProtocol,
  type ClientRequest,
  type ServerMessage,
} from './protocol';
import { RoomController, type RoomConfig, type RoomSnapshot } from './room';

export interface RoomServiceOptions {
  readonly now?: () => number;
  readonly generateRoomId?: (seq: number) => string;
  readonly generateRoomCode?: (seq: number) => string;
  readonly controlConfig?: {
    readonly takeoverAiDelayMs?: number;
    readonly reconnectWindowMs?: number;
  };
}

interface RoomEntry {
  readonly room: RoomController;
  control: ControlTracker | null;
}

function defaultRoomId(seq: number): string {
  return `room-${seq}`;
}

function defaultRoomCode(seq: number): string {
  return `R${seq.toString(36).toUpperCase().padStart(5, '0')}`;
}

function snapshotMessage(room: RoomSnapshot): ServerMessage {
  return {
    type: 'RoomSnapshot',
    stateVersion: room.stateVersion,
    eventSeq: room.eventSeq,
    room,
  };
}

/**
 * In-process command service for 1B rooms.
 *
 * The transport layer owns authentication and framing; this service owns
 * authorization, idempotency, room/control composition and snapshot projection.
 * A future match runtime plugs in for `ActionRequest` without changing the room
 * command surface.
 */
export class RoomService {
  private readonly options: Required<Pick<RoomServiceOptions, 'now' | 'generateRoomId' | 'generateRoomCode'>> &
    Pick<RoomServiceOptions, 'controlConfig'>;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly ledger = new RequestLedger<ServerMessage>();
  private seq = 0;

  constructor(options: RoomServiceOptions = {}) {
    this.options = {
      now: options.now ?? (() => Date.now()),
      generateRoomId: options.generateRoomId ?? defaultRoomId,
      generateRoomCode: options.generateRoomCode ?? defaultRoomCode,
      ...(options.controlConfig ? { controlConfig: options.controlConfig } : {}),
    };
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  room(roomId: string): RoomSnapshot {
    return this.requireEntry(roomId).room.snapshot;
  }

  control(roomId: string): readonly ReturnType<ControlTracker['stateOf']>[] | null {
    return this.rooms.get(roomId)?.control?.snapshot ?? null;
  }

  /**
   * Handle one authenticated command. Repeated `requestId` values in the same
   * scope return the original response and do not re-apply the mutation.
   */
  handle(principalId: string, request: ClientRequest): ServerMessage {
    if (!principalId.trim()) failProtocol('FORBIDDEN', 'An authenticated principal is required');
    const scope = this.scopeFor(principalId, request);
    const cached = this.ledger.get(scope, request.requestId);
    if (cached) return cached.result;
    const result = this.dispatch(principalId, request);
    this.ledger.record(scope, request.requestId, result, this.options.now());
    return result;
  }

  /** Server-side disconnect notification; not a client message. */
  disconnect(principalId: string): ServerMessage {
    const entry = this.findEntryByMember(principalId);
    if (!entry) failProtocol('FORBIDDEN', 'Principal is not in a room');
    const now = this.options.now();
    const roomId = entry.room.snapshot.roomId;
    const seat = this.seatOf(entry.room.snapshot, principalId);
    entry.room.markDisconnected(principalId, { now });
    if (entry.control && seat) entry.control.markDisconnected(seat, now);
    return snapshotMessage(this.rooms.get(roomId)!.room.snapshot);
  }

  /** Server-side timer tick for owner transfer, takeover and permanent AI. */
  tick(roomId: string): ServerMessage {
    const entry = this.requireEntry(roomId);
    const now = this.options.now();
    entry.room.tick({ now });
    if (entry.control) entry.control.tick(now);
    return snapshotMessage(entry.room.snapshot);
  }

  private dispatch(principalId: string, request: ClientRequest): ServerMessage {
    if (request.type === 'CreateRoom') {
      return this.createRoom(principalId, request.payload);
    }

    const roomId = this.roomIdOf(request);
    const entry = this.requireEntry(roomId);
    assertExpectedStateVersion(request, entry.room.snapshot.stateVersion);
    const member = entry.room.snapshot.members.find(
      (candidate) => candidate.principalId === principalId,
    );
    if (member?.role === 'OBSERVER') assertObserverMessage(request);

    const now = this.options.now();
    switch (request.type) {
      case 'JoinRoom':
        return snapshotMessage(entry.room.join(principalId, request.payload.displayName, { now }));
      case 'JoinAsObserver':
        return snapshotMessage(
          entry.room.joinAsObserver(principalId, request.payload.displayName, { now }),
        );
      case 'TakeSeat':
        return snapshotMessage(entry.room.takeSeat(principalId, request.payload.seat, { now }));
      case 'LeaveSeat':
        return snapshotMessage(entry.room.leaveSeat(principalId, { now }));
      case 'ConfigureSeat':
        return snapshotMessage(
          entry.room.configureSeat(principalId, request.payload.seat, request.payload, { now }),
        );
      case 'SetReady':
        return snapshotMessage(entry.room.setReady(principalId, request.payload.ready, { now }));
      case 'StartMatch': {
        const room = entry.room.startMatch(principalId, {
          ...(request.payload.force !== undefined ? { force: request.payload.force } : {}),
          ...(request.payload.confirmed !== undefined
            ? { confirmed: request.payload.confirmed }
            : {}),
          ...(request.payload.seed !== undefined ? { seed: request.payload.seed } : {}),
          now,
        });
        const frozen = room.frozenSeats ?? [];
        entry.control = ControlTracker.create(
          frozen.map((seat) => ({
            seat: seat.seat,
            kind: seat.kind,
            principalId: seat.principalId,
          })),
          this.options.controlConfig,
        );
        return snapshotMessage(room);
      }
      case 'LeaveRoom': {
        const seat = this.seatOf(entry.room.snapshot, principalId);
        const room = entry.room.leave(principalId, { now });
        if (entry.control && seat) entry.control.leave(seat, now);
        return snapshotMessage(room);
      }
      case 'Reconnect': {
        const room = entry.room.markConnected(principalId, { now });
        const seat = this.seatOf(room, principalId);
        if (entry.control && seat) entry.control.markConnected(seat, now);
        return snapshotMessage(entry.room.snapshot);
      }
      case 'Heartbeat':
        return snapshotMessage(entry.room.snapshot);
      case 'RequestFull':
        return snapshotMessage(entry.room.snapshot);
      case 'AdvanceMatch':
        entry.room.snapshot.ownerId === principalId
          ? undefined
          : failProtocol('FORBIDDEN', 'Only the room owner can advance the match');
        return snapshotMessage(entry.room.snapshot);
      case 'FinishMatch':
        return snapshotMessage(
          entry.room.finishMatch(principalId, request.payload.result ?? {}, { now }),
        );
      case 'ReturnToLobby': {
        const room = entry.room.returnToLobby(principalId, { now });
        entry.control = null;
        return snapshotMessage(room);
      }
      case 'ActionRequest':
        failProtocol('INVALID_ACTION', 'No match runtime is attached to this room');
    }
  }

  private createRoom(
    principalId: string,
    payload: Extract<ClientRequest, { type: 'CreateRoom' }>['payload'],
  ): ServerMessage {
    const seq = ++this.seq;
    const roomId = this.options.generateRoomId(seq);
    if (this.rooms.has(roomId)) failProtocol('INVALID_MESSAGE', `Room ${roomId} already exists`);
    const room = RoomController.create({
      roomId,
      roomCode: payload.roomCode,
      owner: { principalId, displayName: payload.displayName },
      ...(payload.ownerSeat !== undefined ? { ownerSeat: payload.ownerSeat } : {}),
      config: {
        ...(payload.config ?? {}),
        ...(payload.config?.defaultAiBinding
          ? { defaultAiBinding: payload.config.defaultAiBinding }
          : {}),
      } satisfies RoomConfig,
      now: this.options.now(),
    });
    this.rooms.set(roomId, { room, control: null });
    return snapshotMessage(room.snapshot);
  }

  private scopeFor(principalId: string, request: ClientRequest): string {
    if (request.type === 'CreateRoom') return `create:${principalId}`;
    return `room:${this.roomIdOf(request)}:${principalId}`;
  }

  private roomIdOf(request: Exclude<ClientRequest, { type: 'CreateRoom' }>): string {
    const roomId = request.payload.roomId;
    if (roomId === undefined || roomId.length === 0) {
      failProtocol('INVALID_MESSAGE', 'roomId is required for this message');
    }
    return roomId;
  }

  private requireEntry(roomId: string): RoomEntry {
    const entry = this.rooms.get(roomId);
    if (!entry) failProtocol('INVALID_MESSAGE', `Room ${roomId} does not exist`);
    return entry;
  }

  private findEntryByMember(principalId: string): RoomEntry | undefined {
    for (const entry of this.rooms.values()) {
      if (entry.room.snapshot.members.some((member) => member.principalId === principalId)) {
        return entry;
      }
    }
    return undefined;
  }

  private seatOf(room: RoomSnapshot, principalId: string): Seat | undefined {
    return room.seats.find((seat) => seat.occupantId === principalId)?.seat;
  }
}
