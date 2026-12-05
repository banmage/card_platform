import { randomUUID } from 'node:crypto';
import {
  DEFAULT_MAX_MESSAGE_BYTES,
  RoomService,
  parseClientRequest,
  type ClientRequest,
  type ServerMessage,
} from '@card-platform/match-engine';
import { ServerError } from './errors';
import { TokenBucketRateLimiter } from './rateLimit';
import { TicketStore } from './tickets';

export interface ServerTransport {
  send(message: ServerMessage): void;
  close(code?: number, reason?: string): void;
}

export interface ServerConnection {
  readonly id: string;
  readonly principalId: string;
  readonly roomId: string | null;
  receive(raw: unknown): Promise<void>;
  disconnect(): void;
}

export interface GameServerOptions {
  readonly service: RoomService;
  readonly tickets: TicketStore;
  readonly rateLimiter?: TokenBucketRateLimiter;
  readonly maxMessageBytes?: number;
  readonly maxConnections?: number;
  readonly now?: () => number;
}

const DEFAULT_MAX_CONNECTIONS = 1_000;
const NO_BROADCAST = new Set<ClientRequest['type']>(['Heartbeat', 'RequestFull']);

interface BroadcastDelivered {
  readonly snapshot?: ConnectionSession;
  readonly view?: ConnectionSession;
}

/**
 * Transport-agnostic command dispatcher for 1B rooms.
 *
 * The WS host only moves bytes and lifecycle events; this class owns ticket
 * redemption, rate/size limits, request dispatch, receiver-specific broadcast
 * and disconnect bookkeeping. Tests can drive it through an in-memory transport.
 */
export class GameServer {
  private readonly service: RoomService;
  private readonly tickets: TicketStore;
  private readonly rateLimiter: TokenBucketRateLimiter | undefined;
  private readonly maxMessageBytes: number;
  private readonly maxConnections: number;
  private readonly now: () => number;
  private readonly connections = new Map<string, ConnectionSession>();
  /** Current connection per principal; a newer socket replaces the old one. */
  private readonly principalConnections = new Map<string, string>();

  constructor(options: GameServerOptions) {
    this.service = options.service;
    this.tickets = options.tickets;
    this.rateLimiter = options.rateLimiter;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    this.maxConnections = options.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
    this.now = options.now ?? (() => Date.now());
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  connect(ticket: string, transport: ServerTransport): ServerConnection {
    const id = randomUUID();
    const issued = this.tickets.redeem(ticket, id, this.now());

    const existingId = this.principalConnections.get(issued.principalId);
    const existing = existingId ? this.connections.get(existingId) : undefined;
    if (existing) {
      // A principal owns at most one live socket: retire the old connection
      // without treating the replacement handover as a disconnect.
      existing.supersede(4002, 'Replaced by a newer connection');
      this.connections.delete(existing.id);
      this.tickets.revoke(existing.ticket);
    } else if (existingId !== undefined) {
      this.principalConnections.delete(issued.principalId);
    }

    if (this.connections.size >= this.maxConnections) {
      this.tickets.revoke(ticket);
      transport.close(1013, 'Connection limit reached');
      throw new ServerError('CONNECTION_LIMIT', 'Server connection limit reached');
    }

    const connection = new ConnectionSession(
      id,
      issued.principalId,
      ticket,
      transport,
      (session, raw) => this.process(session, raw),
      (session) => this.removeConnection(session),
    );
    this.connections.set(id, connection);
    this.principalConnections.set(issued.principalId, id);
    return connection;
  }

  async tick(roomId: string): Promise<void> {
    try {
      await this.service.tick(roomId);
    } catch {
      return;
    }
    this.broadcastRoom(roomId, {});
  }

  async tickAll(): Promise<void> {
    this.tickets.sweep(this.now());
    await Promise.all(this.service.roomIds.map((roomId) => this.tick(roomId)));
  }

  /** Wait for room command queues to drain (useful for tests and shutdown). */
  async idle(): Promise<void> {
    await Promise.all(this.service.roomIds.map((roomId) => this.service.idle(roomId)));
  }

  async shutdown(): Promise<void> {
    for (const connection of [...this.connections.values()]) {
      connection.close(1001, 'Server shutting down');
      connection.disconnect();
    }
    await this.idle();
  }

  private async process(connection: ConnectionSession, raw: unknown): Promise<void> {
    if (!connection.isActive) return;

    if (this.rateLimiter && !this.rateLimiter.take(connection.principalId)) {
      connection.send({
        type: 'Error',
        code: 'RATE_LIMITED',
        message: 'Too many messages; slow down and retry',
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = parseRawFrame(raw);
    } catch {
      connection.send({
        type: 'Error',
        code: 'INVALID_MESSAGE',
        message: 'Frame must contain valid JSON',
      });
      return;
    }

    let request: ClientRequest | undefined;
    try {
      const size = rawSizeOf(raw);
      request = parseClientRequest(parsed, {
        maxBytes: this.maxMessageBytes,
        ...(size !== undefined ? { rawSizeBytes: size } : {}),
      });
      connection.rememberRoom(roomIdOf(request) ?? null);
      const response = await this.service.handle(connection.principalId, request);
      if (response.type === 'RoomSnapshot') {
        connection.rememberRoom(response.room.roomId);
      }
      if (request.type === 'LeaveRoom') connection.rememberRoom(null);
      connection.send(response);

      const roomId = roomIdOf(request);
      if (request.type === 'RequestFull' && roomId) {
        this.sendMatchView(connection, roomId);
        return;
      }
      if (!NO_BROADCAST.has(request.type) && roomId) {
        this.broadcastRoom(roomId, {
          ...(response.type === 'RoomSnapshot' ? { snapshot: connection } : {}),
          ...(response.type === 'MatchView' ? { view: connection } : {}),
        });
      }
    } catch (error) {
      this.sendFailure(connection, error, request);
    }
  }

  private async removeConnection(connection: ConnectionSession): Promise<void> {
    const isCurrent = this.principalConnections.get(connection.principalId) === connection.id;
    this.connections.delete(connection.id);
    this.tickets.release(connection.ticket, connection.id);
    if (!isCurrent) return;
    this.principalConnections.delete(connection.principalId);
    try {
      const response = await this.service.disconnect(connection.principalId);
      if (response.type === 'RoomSnapshot') {
        this.broadcastRoom(response.room.roomId, {});
      }
    } catch {
      // The principal may have left the room or never joined one.
    }
  }

  private broadcastRoom(roomId: string, delivered: BroadcastDelivered): void {
    let room;
    try {
      room = this.service.room(roomId);
    } catch {
      return;
    }
    const runtime = this.service.matchRuntime(roomId);
    const members = new Set(room.members.map((member) => member.principalId));
    for (const connection of this.connections.values()) {
      if (!connection.isActive || !members.has(connection.principalId)) continue;
      connection.rememberRoom(roomId);
      if (delivered.snapshot !== connection) {
        connection.send({
          type: 'RoomSnapshot',
          syncMode: 'FULL',
          stateVersion: room.stateVersion,
          eventSeq: room.eventSeq,
          room,
        });
      }
      if (runtime && delivered.view !== connection) this.sendMatchView(connection, roomId);
    }
  }

  private sendMatchView(connection: ConnectionSession, roomId: string): void {
    try {
      connection.send(this.service.matchView(roomId, connection.principalId));
    } catch {
      // Not a room member or the match ended between projection and send.
    }
  }

  private sendFailure(
    connection: ConnectionSession,
    error: unknown,
    request: ClientRequest | undefined,
  ): void {
    const code = errorCodeOf(error);
    const message = error instanceof Error ? error.message : 'Unhandled server error';
    if (request?.type === 'ActionRequest') {
      connection.send({
        type: 'ActionRejected',
        requestId: request.requestId,
        code,
        message,
      });
      return;
    }
    connection.send({
      type: 'Error',
      code,
      message,
      ...(request !== undefined ? { requestId: request.requestId } : {}),
    });
  }
}

class ConnectionSession implements ServerConnection {
  readonly id: string;
  readonly principalId: string;
  readonly ticket: string;
  private readonly transport: ServerTransport;
  private readonly dispatch: (session: ConnectionSession, raw: unknown) => Promise<void>;
  private readonly onDisconnect: (session: ConnectionSession) => void;
  private active = true;
  private pending: Promise<void> = Promise.resolve();
  private currentRoomId: string | null = null;

  constructor(
    id: string,
    principalId: string,
    ticket: string,
    transport: ServerTransport,
    dispatch: (session: ConnectionSession, raw: unknown) => Promise<void>,
    onDisconnect: (session: ConnectionSession) => void,
  ) {
    this.id = id;
    this.principalId = principalId;
    this.ticket = ticket;
    this.transport = transport;
    this.dispatch = dispatch;
    this.onDisconnect = onDisconnect;
  }

  get isActive(): boolean {
    return this.active;
  }

  get roomId(): string | null {
    return this.currentRoomId;
  }

  receive(raw: unknown): Promise<void> {
    const run = this.pending.then(() => this.dispatch(this, raw));
    this.pending = run.catch(() => undefined);
    return run;
  }

  send(message: ServerMessage): void {
    if (!this.active) return;
    try {
      this.transport.send(message);
    } catch {
      this.disconnect();
    }
  }

  rememberRoom(roomId: string | null): void {
    this.currentRoomId = roomId;
  }

  close(code?: number, reason?: string): void {
    this.transport.close(code, reason);
  }

  /** Retire a replaced socket without running the disconnect pipeline. */
  supersede(code: number, reason: string): void {
    if (!this.active) return;
    this.active = false;
    this.transport.close(code, reason);
  }

  disconnect(): void {
    if (!this.active) return;
    this.active = false;
    this.onDisconnect(this);
  }
}

function parseRawFrame(raw: unknown): unknown {
  if (typeof raw === 'string') return JSON.parse(raw);
  if (raw instanceof Uint8Array) return JSON.parse(Buffer.from(raw).toString('utf8'));
  if (raw instanceof ArrayBuffer) return JSON.parse(Buffer.from(raw).toString('utf8'));
  return raw;
}

function rawSizeOf(raw: unknown): number | undefined {
  if (typeof raw === 'string') return Buffer.byteLength(raw, 'utf8');
  if (raw instanceof Uint8Array) return raw.byteLength;
  if (raw instanceof ArrayBuffer) return raw.byteLength;
  return undefined;
}

function roomIdOf(request: ClientRequest): string | undefined {
  if (request.type === 'CreateRoom') return undefined;
  return request.payload.roomId;
}

function errorCodeOf(error: unknown): string {
  if (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
  ) {
    return (error as { code: string }).code;
  }
  return 'INTERNAL_ERROR';
}
