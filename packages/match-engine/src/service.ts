import {
  createFallbackStrategySession,
  type Seat,
  type StrategySession,
} from '@card-platform/pig-domain';
import type { StrategyRef } from '@card-platform/strategy-runtime';
import { canonicalJson, sha256Hex, type JsonValue } from '@card-platform/strategy-runtime';
import type { SeatControlState } from './control';
import type { EventChainVerification, PublicRoomEvent } from './events';
import {
  RequestLedger,
  assertExpectedStateVersion,
  assertObserverMessage,
  failProtocol,
  type ClientRequest,
  type LedgerEntry,
  type MatchViewMessage,
  type ServerMessage,
} from './protocol';
import {
  RoomController,
  type RoomConfig,
  type RoomControllerSnapshot,
  type RoomEvent,
  type RoomSnapshot,
} from './room';
import type { RoomRecoveryStore } from './recovery';
import { MatchRuntime, type MatchRuntimeSnapshot, type RuntimeSeat } from './runtime';
import type { MatchView } from './view';

export interface RoomServiceOptions {
  readonly now?: () => number;
  readonly generateRoomId?: (seq: number) => string;
  readonly generateRoomCode?: (seq: number) => string;
  readonly controlConfig?: {
    readonly takeoverAiDelayMs?: number;
    readonly reconnectWindowMs?: number;
  };
  /** Beam lighting action deadline passed to each runtime. */
  readonly lightingTimeoutMs?: number;
  /** Card-play action deadline passed to each runtime. */
  readonly playTimeoutMs?: number;
  /**
   * Server-side strategy resolver. The transport/server composes this with the
   * strategy registry; the room service only needs a per-seat session.
   */
  readonly resolveStrategy?: (
    ref: StrategyRef | undefined,
  ) => StrategySession | undefined | Promise<StrategySession | undefined>;
  /** Optional durable store; mutations are written through after each change. */
  readonly recoveryStore?: RoomRecoveryStore;
}

interface RoomEntry {
  readonly room: RoomController;
  runtime: MatchRuntime | null;
  /** Number of runtime control events already mirrored into the room log. */
  controlEventSeq: number;
  /** Room `stateVersion` already written to the recovery store. */
  persistedVersion: number;
  /** Ledger scope of the `CreateRoom` request that produced this room. */
  createScope: string | null;
}

interface RoomRecoveryContent {
  readonly version: 1;
  readonly room: RoomControllerSnapshot;
  readonly runtime: MatchRuntimeSnapshot | null;
  /** Runtime control events already mirrored into the room log at export time. */
  readonly controlEventSeq: number;
  /** Idempotency results scoped to this room, plus its creating request. */
  readonly requests?: readonly LedgerEntry<ServerMessage>[];
  /** Scope of the request that created the room, when known. */
  readonly createScope?: string | null;
}

/** Tamper-evident recovery envelope for one room and its active match. */
export interface RoomRecoverySnapshot extends RoomRecoveryContent {
  readonly hash: string;
}

function recoverySnapshotHash(content: RoomRecoveryContent): string {
  return sha256Hex(canonicalJson(content as unknown as JsonValue));
}

function defaultRoomId(seq: number): string {
  return `room-${seq}`;
}

function defaultRoomCode(seq: number): string {
  return `R${seq.toString(36).toUpperCase().padStart(5, '0')}`;
}

function randomSeed(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function snapshotMessage(room: RoomSnapshot): ServerMessage {
  return {
    type: 'RoomSnapshot',
    syncMode: 'FULL',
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
 * `StartMatch` attaches a `MatchRuntime` and `ActionRequest` is routed through
 * the authoritative per-seat runtime.
 */
export class RoomService {
  private readonly options: Required<
    Pick<RoomServiceOptions, 'now' | 'generateRoomId' | 'generateRoomCode'>
  > &
    Pick<
      RoomServiceOptions,
      | 'controlConfig'
      | 'resolveStrategy'
      | 'lightingTimeoutMs'
      | 'playTimeoutMs'
      | 'recoveryStore'
    >;
  private readonly rooms = new Map<string, RoomEntry>();
  private readonly ledger = new RequestLedger<ServerMessage>();
  /** One serial queue per room (and per-create scope) for commands and ticks. */
  private readonly queues = new Map<string, Promise<void>>();
  private seq = 0;

  constructor(options: RoomServiceOptions = {}) {
    this.options = {
      now: options.now ?? (() => Date.now()),
      generateRoomId: options.generateRoomId ?? defaultRoomId,
      generateRoomCode: options.generateRoomCode ?? defaultRoomCode,
      ...(options.controlConfig ? { controlConfig: options.controlConfig } : {}),
      ...(options.resolveStrategy ? { resolveStrategy: options.resolveStrategy } : {}),
      ...(options.lightingTimeoutMs !== undefined
        ? { lightingTimeoutMs: options.lightingTimeoutMs }
        : {}),
      ...(options.playTimeoutMs !== undefined ? { playTimeoutMs: options.playTimeoutMs } : {}),
      ...(options.recoveryStore ? { recoveryStore: options.recoveryStore } : {}),
    };
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get roomIds(): readonly string[] {
    return [...this.rooms.keys()];
  }

  room(roomId: string): RoomSnapshot {
    return this.requireEntry(roomId).room.snapshot;
  }

  roomEvents(roomId: string): readonly RoomEvent[] {
    return this.requireEntry(roomId).room.events;
  }

  roomPublicEvents(roomId: string): readonly PublicRoomEvent[] {
    return this.requireEntry(roomId).room.publicEvents;
  }

  verifyRoomEvents(roomId: string): EventChainVerification {
    return this.requireEntry(roomId).room.verifyEventChain();
  }

  /** Export a room and its active match for recovery or durable storage. */
  exportRoom(roomId: string): RoomRecoverySnapshot {
    const entry = this.requireEntry(roomId);
    const roomScope = `room:${roomId}`;
    const content: RoomRecoveryContent = {
      version: 1,
      room: entry.room.snapshotForRecovery(),
      runtime: entry.runtime?.exportSnapshot() ?? null,
      controlEventSeq: entry.controlEventSeq,
      requests: this.ledger.exportEntries(
        (candidate) =>
          candidate.scope === roomScope ||
          candidate.scope.startsWith(`${roomScope}:`) ||
          candidate.scope === entry.createScope,
      ),
      createScope: entry.createScope,
    };
    return { ...content, hash: recoverySnapshotHash(content) };
  }

  /**
   * Restore a room exported by `exportRoom`. Event and snapshot hashes are
   * verified before the room becomes visible; a failed restore is not partial.
   */
  async restoreRoom(snapshot: RoomRecoverySnapshot): Promise<RoomSnapshot> {
    const { hash, ...content } = snapshot;
    if (content.version !== 1) {
      failProtocol('INVALID_MESSAGE', `Unsupported recovery snapshot version: ${String(content.version)}`);
    }
    if (recoverySnapshotHash(content) !== hash) {
      failProtocol('INVALID_MESSAGE', 'Recovery snapshot hash mismatch');
    }
    const roomId = content.room.room.roomId;
    if (this.rooms.has(roomId)) {
      failProtocol('INVALID_MESSAGE', `Room ${roomId} already exists`);
    }
    const room = RoomController.restore(content.room);
    let runtime: MatchRuntime | null = null;
    if (content.runtime) {
      if (!room.snapshot.frozenSeats) {
        failProtocol('INVALID_MESSAGE', 'Recovery runtime has no frozen room seats');
      }
      const seats = await this.resolveRuntimeSeats(room.snapshot);
      runtime = MatchRuntime.restore(content.runtime, { seats, now: this.options.now });
      if (runtime.matchId !== room.snapshot.matchId) {
        failProtocol('INVALID_MESSAGE', 'Recovery runtime match id does not match the room');
      }
    } else if (room.snapshot.phase === 'PLAYING') {
      failProtocol('INVALID_MESSAGE', 'A playing room cannot be restored without its match runtime');
    }
    if (!Number.isInteger(content.controlEventSeq) || content.controlEventSeq < 0) {
      failProtocol('INVALID_MESSAGE', 'Recovery control event sequence must be a non-negative integer');
    }
    const controlEventCount = content.runtime?.control.events.length ?? 0;
    if (content.controlEventSeq > controlEventCount) {
      failProtocol('INVALID_MESSAGE', 'Recovery control event sequence exceeds the runtime log');
    }
    const createScope = content.createScope ?? null;
    if (createScope !== null && typeof createScope !== 'string') {
      failProtocol('INVALID_MESSAGE', 'Recovery create scope must be a string or null');
    }
    const requests = content.requests ?? [];
    if (!Array.isArray(requests)) {
      failProtocol('INVALID_MESSAGE', 'Recovery request ledger must be an array');
    }
    const roomScope = `room:${roomId}`;
    for (const request of requests) {
      if (
        request === null ||
        typeof request !== 'object' ||
        typeof request.scope !== 'string'
      ) {
        failProtocol('INVALID_MESSAGE', 'Recovery request ledger entry is malformed');
      }
      if (
        request.scope !== roomScope &&
        !request.scope.startsWith(`${roomScope}:`) &&
        request.scope !== createScope
      ) {
        failProtocol('INVALID_MESSAGE', 'Recovery request ledger contains a foreign scope', {
          scope: request.scope,
        });
      }
    }
    this.ledger.importEntries(requests);
    this.rooms.set(roomId, {
      room,
      runtime,
      controlEventSeq: content.controlEventSeq,
      persistedVersion: -1,
      createScope,
    });
    return room.snapshot;
  }

  /**
   * Restore every room written to the configured recovery store. A corrupt or
   * incompatible snapshot aborts startup instead of silently dropping a room.
   */
  async loadPersistedRooms(): Promise<number> {
    const store = this.options.recoveryStore;
    if (!store) return 0;
    const snapshots = await store.loadAll();
    let restored = 0;
    for (const snapshot of snapshots) {
      await this.restoreRoom(snapshot);
      const entry = this.rooms.get(snapshot.room.room.roomId);
      if (entry) entry.persistedVersion = snapshot.room.room.stateVersion;
      restored += 1;
    }
    return restored;
  }

  /** Write the current room snapshot if it changed since the last save. */
  private async persistRoom(roomId: string): Promise<void> {
    const store = this.options.recoveryStore;
    if (!store) return;
    const entry = this.rooms.get(roomId);
    if (!entry) return;
    const version = entry.room.snapshot.stateVersion;
    if (entry.persistedVersion === version) return;
    await store.save(this.exportRoom(roomId));
    entry.persistedVersion = version;
  }

  control(roomId: string): readonly SeatControlState[] | null {
    return this.rooms.get(roomId)?.runtime?.controlSnapshot ?? null;
  }

  matchRuntime(roomId: string): MatchRuntime | null {
    return this.rooms.get(roomId)?.runtime ?? null;
  }

  /**
   * Project the active match for a room member. A seated principal gets its own
   * hand; everyone else gets the observer view without hidden information.
   */
  matchView(roomId: string, principalId: string): MatchViewMessage {
    const entry = this.requireEntry(roomId);
    this.requireMember(entry, principalId);
    return this.matchViewMessage(entry, principalId);
  }

  /**
   * Handle one authenticated command. Commands for the same room are serialized
   * by a per-room queue; repeated `requestId` values in the same scope return
   * the original response and do not re-apply the mutation, including when the
   * duplicate arrives while the first request is still in flight.
   */
  async handle(principalId: string, request: ClientRequest): Promise<ServerMessage> {
    if (!principalId.trim()) failProtocol('FORBIDDEN', 'An authenticated principal is required');
    const roomId = request.type === 'CreateRoom' ? null : this.roomIdOf(request);
    const scope = roomId === null ? `create:${principalId}` : `room:${roomId}:${principalId}`;
    const queueKey = roomId ?? `create:${principalId}`;
    const cached = this.ledger.get(scope, request.requestId);
    if (cached) return cached.result;
    return this.enqueue(queueKey, async () => {
      const duplicate = this.ledger.get(scope, request.requestId);
      if (duplicate) return duplicate.result;
      const result = await this.dispatch(principalId, request);
      this.ledger.record(scope, request.requestId, result, this.options.now());
      const affectedRoomId =
        roomId ?? (result.type === 'RoomSnapshot' ? result.room.roomId : null);
      if (request.type === 'CreateRoom' && result.type === 'RoomSnapshot') {
        const created = this.rooms.get(result.room.roomId);
        if (created && created.createScope === null) created.createScope = scope;
      }
      if (affectedRoomId) await this.persistRoom(affectedRoomId);
      return result;
    });
  }

  /** Server-side disconnect notification; not a client message. */
  async disconnect(principalId: string): Promise<ServerMessage> {
    const entry = this.findEntryByMember(principalId);
    if (!entry) failProtocol('FORBIDDEN', 'Principal is not in a room');
    const roomId = entry.room.snapshot.roomId;
    return this.enqueue(roomId, async () => {
      const current = this.requireEntry(roomId);
      const now = this.options.now();
      const seat = this.seatOf(current.room.snapshot, principalId);
      current.room.markDisconnected(principalId, { now });
      if (current.runtime && seat && current.runtime.seatForPrincipal(principalId)) {
        current.runtime.markDisconnected(principalId, now);
      }
      this.syncControlEvents(current);
      const response = snapshotMessage(current.room.snapshot);
      await this.persistRoom(roomId);
      return response;
    });
  }

  /** Server-side timer tick for owner transfer, action deadlines and takeover. */
  async tick(roomId: string): Promise<ServerMessage> {
    return this.enqueue(roomId, async () => {
      const entry = this.requireEntry(roomId);
      const now = this.options.now();
      entry.room.tick({ now });
      const runtime = entry.runtime;
      const closed = entry.room.snapshot.phase === 'CLOSED';
      const before = runtime?.stateRevision ?? 0;
      if (runtime && !closed) await runtime.tick(now);
      this.syncControlEvents(entry);
      if (runtime && runtime.stateRevision !== before) {
        entry.room.recordMatchEvent('MATCH_TICK', {
          at: now,
          payload: {
            matchId: runtime.matchId,
            matchActions: runtime.stateRevision - before,
          },
        });
      }
      const response = snapshotMessage(entry.room.snapshot);
      await this.persistRoom(roomId);
      return response;
    });
  }

  /** Wait for all queued commands for a room to finish. */
  async idle(roomId: string): Promise<void> {
    await this.enqueue(roomId, async () => undefined);
  }

  private async dispatch(principalId: string, request: ClientRequest): Promise<ServerMessage> {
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
      case 'TransferOwner':
        return snapshotMessage(
          entry.room.transferOwner(principalId, request.payload.targetPrincipalId, { now }),
        );
      case 'SetReady':
        return snapshotMessage(entry.room.setReady(principalId, request.payload.ready, { now }));
      case 'StartMatch': {
        const seed = request.payload.seed ?? randomSeed();
        const room = entry.room.startMatch(principalId, {
          ...(request.payload.force !== undefined ? { force: request.payload.force } : {}),
          ...(request.payload.confirmed !== undefined
            ? { confirmed: request.payload.confirmed }
            : {}),
          seed,
          now,
        });
        entry.runtime = await this.createRuntime(room, seed);
        entry.controlEventSeq = 0;
        this.syncControlEvents(entry);
        return snapshotMessage(room);
      }
      case 'LeaveRoom': {
        const seat = this.seatOf(entry.room.snapshot, principalId);
        const room = entry.room.leave(principalId, { now });
        if (entry.runtime && seat) entry.runtime.leave(principalId, now);
        this.syncControlEvents(entry);
        return snapshotMessage(room);
      }
      case 'Reconnect': {
        if (entry.runtime?.seatForPrincipal(principalId)) {
          entry.runtime.markConnected(principalId, now);
        }
        const room = entry.room.markConnected(principalId, { now });
        this.syncControlEvents(entry);
        return snapshotMessage(room);
      }
      case 'Heartbeat':
        return snapshotMessage(entry.room.snapshot);
      case 'RequestFull':
        return snapshotMessage(entry.room.snapshot);
      case 'AdvanceMatch': {
        entry.room.snapshot.ownerId === principalId
          ? undefined
          : failProtocol('FORBIDDEN', 'Only the room owner can advance the match');
        const advancing = this.requireRunningRuntime(entry);
        const before = advancing.stateRevision;
        await advancing.advanceToHuman(400, now);
        this.syncControlEvents(entry);
        if (advancing.stateRevision !== before) {
          entry.room.recordMatchEvent('MATCH_ACTION', {
            at: now,
            actorId: principalId,
            payload: {
              action: 'ADVANCE',
              matchId: advancing.matchId,
              matchActions: advancing.stateRevision - before,
            },
          });
        }
        return this.matchViewMessage(entry, principalId);
      }
      case 'FinishMatch':
        return snapshotMessage(
          entry.room.finishMatch(principalId, request.payload.result ?? {}, { now }),
        );
      case 'ReturnToLobby': {
        const room = entry.room.returnToLobby(principalId, { now });
        entry.runtime = null;
        entry.controlEventSeq = 0;
        return snapshotMessage(room);
      }
      case 'ActionRequest': {
        const runtime = this.requireRunningRuntime(entry);
        const { matchId, seat, action } = request.payload;
        if (matchId !== runtime.matchId) {
          failProtocol('INVALID_ACTION', 'matchId does not match the active match');
        }
        const ownedSeat = runtime.seatForPrincipal(principalId);
        if (!ownedSeat) {
          failProtocol('FORBIDDEN', 'Principal does not own a seat in this match');
        }
        if (ownedSeat !== seat) {
          failProtocol('FORBIDDEN', 'Action seat does not match the authenticated principal');
        }
        const before = runtime.stateRevision;
        if (action.kind === 'LIGHTING') {
          runtime.submitLighting(principalId, action.cards, now);
        } else {
          await runtime.playCard(principalId, action.card, now);
        }
        // Drive server-controlled seats until the next connected human decision
        // point so one client action produces a complete, projectable state.
        if (entry.room.snapshot.phase === 'PLAYING') {
          await runtime.advanceToHuman(400, now);
        }
        this.syncControlEvents(entry);
        if (runtime.stateRevision !== before) {
          entry.room.recordMatchEvent('MATCH_ACTION', {
            at: now,
            actorId: principalId,
            seat,
            payload: {
              action: action.kind,
              matchId,
              matchActions: runtime.stateRevision - before,
            },
          });
        }
        return this.matchViewMessage(entry, principalId);
      }
      case 'RequestRecommendation': {
        const runtime = this.requireRunningRuntime(entry);
        const { matchId, decisionId } = request.payload;
        if (matchId !== undefined && matchId !== runtime.matchId) {
          failProtocol('INVALID_ACTION', 'matchId does not match the active match');
        }
        const recommendation = runtime.recommend(principalId, {
          ...(decisionId !== undefined ? { decisionId } : {}),
          now,
        });
        entry.room.recordRecommendation({
          at: now,
          actorId: principalId,
          seat: recommendation.seat,
          payload: {
            matchId: runtime.matchId,
            decisionId: recommendation.decisionId,
            action: recommendation.action,
            strategy: recommendation.strategy,
          },
        });
        return {
          type: 'Recommendation',
          requestId: request.requestId,
          stateVersion: entry.room.snapshot.stateVersion,
          eventSeq: entry.room.snapshot.eventSeq,
          recommendation,
        };
      }
    }
  }

  /**
   * Mirror public control-history events from the match runtime into the room
   * event log exactly once. Room membership already owns disconnect, reconnect
   * and explicit-leave events; takeover expiry is the one runtime PLAYER_LEFT
   * that also has to release room membership.
   */
  private syncControlEvents(entry: RoomEntry): void {
    const runtime = entry.runtime;
    if (!runtime) return;
    const events = runtime.controlEvents;
    while (entry.controlEventSeq < events.length) {
      const event = events[entry.controlEventSeq];
      entry.controlEventSeq += 1;
      if (!event) continue;

      if (event.type === 'PLAYER_LEFT') {
        if (event.payload?.reason === 'RECONNECT_WINDOW_EXPIRED') {
          const principalId = event.payload.principalId;
          if (
            typeof principalId === 'string' &&
            entry.room.snapshot.phase !== 'CLOSED' &&
            entry.room.snapshot.members.some((member) => member.principalId === principalId)
          ) {
            entry.room.leave(principalId, {
              now: event.at,
              reason: 'RECONNECT_WINDOW_EXPIRED',
            });
          }
        }
        continue;
      }

      switch (event.type) {
        case 'AI_TAKEOVER_STARTED':
        case 'AI_TAKEOVER_ENDED':
        case 'TIMEOUT_AUTO_PLAY':
        case 'CONTROL_CHANGED': {
          const principalId = event.payload?.principalId;
          entry.room.recordControlEvent(event.type, {
            at: event.at,
            seat: event.seat,
            ...(typeof principalId === 'string' ? { actorId: principalId } : {}),
            payload: {
              matchId: runtime.matchId,
              controlSeq: event.seq,
              ...(event.payload ?? {}),
            },
          });
          break;
        }
        default:
          break;
      }
    }
  }

  private createRoom(
    principalId: string,
    payload: Extract<ClientRequest, { type: 'CreateRoom' }>['payload'],
  ): ServerMessage {
    let seq = ++this.seq;
    let roomId = this.options.generateRoomId(seq);
    while (this.rooms.has(roomId)) {
      seq = ++this.seq;
      roomId = this.options.generateRoomId(seq);
    }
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
    this.rooms.set(roomId, {
      room,
      runtime: null,
      controlEventSeq: 0,
      persistedVersion: -1,
      createScope: null,
    });
    return snapshotMessage(room.snapshot);
  }

  private async createRuntime(room: RoomSnapshot, seed: string): Promise<MatchRuntime> {
    const seats = await this.resolveRuntimeSeats(room);
    return MatchRuntime.create({
      matchId: room.matchId ?? `match-${room.stateVersion}`,
      seats,
      seed,
      ...(this.options.controlConfig ? { controlConfig: this.options.controlConfig } : {}),
      ...(this.options.lightingTimeoutMs !== undefined
        ? { lightingTimeoutMs: this.options.lightingTimeoutMs }
        : {}),
      ...(this.options.playTimeoutMs !== undefined
        ? { playTimeoutMs: this.options.playTimeoutMs }
        : {}),
      now: this.options.now,
    });
  }

  private async resolveRuntimeSeats(room: RoomSnapshot): Promise<RuntimeSeat[]> {
    const frozen = room.frozenSeats;
    if (!frozen) failProtocol('INVALID_ACTION', 'Room did not freeze seats for the match');
    const seats: RuntimeSeat[] = [];
    for (const seat of frozen) {
      const binding = seat.kind === 'HUMAN' ? seat.fallbackAiBinding : seat.aiBinding;
      const strategy = await this.resolveStrategy(binding);
      const recommendationStrategy =
        seat.kind === 'HUMAN' && seat.recommendationBinding
          ? await this.resolveStrategy(seat.recommendationBinding)
          : undefined;
      seats.push({
        seat: seat.seat,
        kind: seat.kind,
        principalId: seat.principalId,
        strategy,
        ...(recommendationStrategy ? { recommendationStrategy } : {}),
      });
    }
    return seats;
  }

  private async resolveStrategy(ref: StrategyRef | undefined): Promise<StrategySession> {
    const resolver = this.options.resolveStrategy;
    if (resolver) {
      const resolved = await resolver(ref);
      if (resolved) return resolved;
    }
    return createFallbackStrategySession();
  }

  private matchViewMessage(entry: RoomEntry, principalId: string): MatchViewMessage {
    const runtime = entry.runtime;
    if (!runtime) failProtocol('INVALID_ACTION', 'No match runtime is attached to this room');
    const seat = runtime.activeSeatForPrincipal(principalId);
    const view: MatchView = seat ? runtime.viewForSeat(seat) : runtime.viewForObserver();
    return {
      type: 'MatchView',
      syncMode: 'FULL',
      stateVersion: entry.room.snapshot.stateVersion,
      eventSeq: entry.room.snapshot.eventSeq,
      matchId: runtime.matchId,
      view,
    };
  }

  private requireRunningRuntime(entry: RoomEntry): MatchRuntime {
    const runtime = entry.runtime;
    if (!runtime) {
      failProtocol('INVALID_ACTION', 'No match runtime is attached to this room');
    }
    if (entry.room.snapshot.phase !== 'PLAYING') {
      failProtocol('INVALID_ACTION', 'The match is not running');
    }
    return runtime;
  }

  private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, tail);
    void tail.then(() => {
      if (this.queues.get(key) === tail) this.queues.delete(key);
    });
    return result;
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

  private requireMember(entry: RoomEntry, principalId: string): void {
    const member = entry.room.snapshot.members.find(
      (candidate) => candidate.principalId === principalId,
    );
    if (!member) failProtocol('FORBIDDEN', 'Principal is not a member of this room');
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
