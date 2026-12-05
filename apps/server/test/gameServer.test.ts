import { describe, expect, it } from 'vitest';
import {
  PROTOCOL_VERSION,
  RoomService,
  type ClientRequest,
  type ServerMessage,
} from '@card-platform/match-engine';
import {
  GameServer,
  TicketStore,
  TokenBucketRateLimiter,
  type ServerConnection,
  type ServerTransport,
} from '../src';

const SEED = '0'.repeat(63) + '1';

type MessageOf<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

class MemoryTransport implements ServerTransport {
  readonly messages: ServerMessage[] = [];
  closed: { readonly code?: number; readonly reason?: string } | null = null;

  send(message: ServerMessage): void {
    this.messages.push(message);
  }

  close(code?: number, reason?: string): void {
    this.closed = { ...(code !== undefined ? { code } : {}), ...(reason ? { reason } : {}) };
  }

  messagesOf<T extends ServerMessage['type']>(type: T): MessageOf<T>[] {
    return this.messages.filter((message): message is MessageOf<T> => message.type === type);
  }

  last<T extends ServerMessage['type']>(type: T): MessageOf<T> | undefined {
    return this.messagesOf(type).at(-1);
  }

  clear(): void {
    this.messages.length = 0;
  }
}

function request(
  type: ClientRequest['type'],
  payload: Record<string, unknown>,
  requestId: string,
): ClientRequest {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    type,
    payload,
  } as ClientRequest;
}

async function send(
  connection: ServerConnection,
  type: ClientRequest['type'],
  payload: Record<string, unknown>,
  requestId: string,
): Promise<void> {
  await connection.receive(JSON.stringify(request(type, payload, requestId)));
}

interface Fixture {
  readonly clock: { value: number };
  readonly service: RoomService;
  readonly tickets: TicketStore;
  readonly server: GameServer;
  readonly transport1: MemoryTransport;
  readonly transport2: MemoryTransport;
  readonly connection1: ServerConnection;
  readonly connection2: ServerConnection;
}

function createFixture(
  options: { readonly capacity?: number; readonly refillPerSecond?: number; readonly maxMessageBytes?: number } = {},
): Fixture {
  const clock = { value: 1_000 };
  const now = () => clock.value;
  const tickets = new TicketStore({ now });
  const service = new RoomService({ now });
  const rateLimiter = new TokenBucketRateLimiter({
    now,
    capacity: options.capacity ?? 1_000,
    refillPerSecond: options.refillPerSecond ?? 1_000,
  });
  const server = new GameServer({
    service,
    tickets,
    rateLimiter,
    now,
    ...(options.maxMessageBytes !== undefined
      ? { maxMessageBytes: options.maxMessageBytes }
      : {}),
  });
  const transport1 = new MemoryTransport();
  const transport2 = new MemoryTransport();
  const connection1 = server.connect(tickets.issue('p1').ticket, transport1);
  const connection2 = server.connect(tickets.issue('p2').ticket, transport2);
  return {
    clock,
    service,
    tickets,
    server,
    transport1,
    transport2,
    connection1,
    connection2,
  };
}

async function startTwoHumanMatch(fixture: Fixture): Promise<{ roomId: string; matchId: string }> {
  const { connection1, connection2, transport1 } = fixture;
  await send(connection1, 'CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1');
  const created = transport1.last('RoomSnapshot');
  if (!created) throw new Error('Expected a RoomSnapshot');
  const roomId = created.room.roomId;

  await send(connection2, 'JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2');
  await send(connection2, 'TakeSeat', { roomId, seat: 'E' }, 'take-p2');
  await send(connection1, 'SetReady', { roomId, ready: true }, 'ready-p1');
  await send(connection2, 'SetReady', { roomId, ready: true }, 'ready-p2');
  await send(connection1, 'StartMatch', { roomId, seed: SEED }, 'start-1');

  const started = transport1.last('RoomSnapshot');
  if (!started) throw new Error('Expected a RoomSnapshot after start');
  if (started.room.matchId === null) throw new Error('Expected a match id');
  return { roomId, matchId: started.room.matchId };
}

describe('GameServer transport', () => {
  it('broadcasts room snapshots and receiver-specific match views', async () => {
    const fixture = createFixture();
    const { roomId } = await startTwoHumanMatch(fixture);

    expect(fixture.service.room(roomId).phase).toBe('PLAYING');
    const view1 = fixture.transport1.last('MatchView');
    const view2 = fixture.transport2.last('MatchView');
    expect(view1?.view.hand).toHaveLength(13);
    expect(view2?.view.hand).toHaveLength(13);
    expect(view1?.view.hand).not.toEqual(view2?.view.hand);
    expect(fixture.server.connectionCount).toBe(2);
  });

  it('rejects a replayed ticket until the first connection releases it', () => {
    const clock = { value: 1_000 };
    const tickets = new TicketStore({ now: () => clock.value, tokenFactory: () => 'ticket-1' });
    const service = new RoomService({ now: () => clock.value });
    const server = new GameServer({ service, tickets, now: () => clock.value });
    const issued = tickets.issue('p1');

    const first = server.connect(issued.ticket, new MemoryTransport());
    expect(() => server.connect(issued.ticket, new MemoryTransport())).toThrow(/already bound/);

    first.disconnect();
    expect(() => server.connect(issued.ticket, new MemoryTransport())).not.toThrow();
  });

  it('replaces an existing connection for the same principal without a false disconnect', async () => {
    const clock = { value: 1_000 };
    const tickets = new TicketStore({ now: () => clock.value });
    const service = new RoomService({ now: () => clock.value });
    const server = new GameServer({ service, tickets, now: () => clock.value });

    const firstTransport = new MemoryTransport();
    const firstTicket = tickets.issue('p1').ticket;
    const first = server.connect(firstTicket, firstTransport);
    await send(first, 'CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1');
    const created = firstTransport.last('RoomSnapshot');
    if (!created) throw new Error('Expected a RoomSnapshot');
    const roomId = created.room.roomId;

    const oldTicket = tickets.issue('p1').ticket;
    const secondTransport = new MemoryTransport();
    const second = server.connect(oldTicket, secondTransport);

    expect(firstTransport.closed).toEqual({
      code: 4002,
      reason: 'Replaced by a newer connection',
    });
    expect(server.connectionCount).toBe(1);
    expect(service.room(roomId).members.find((member) => member.principalId === 'p1')?.connected).toBe(
      true,
    );
    expect(() => server.connect(firstTicket, new MemoryTransport())).toThrow(/not recognized/);
    expect(() => server.connect(oldTicket, new MemoryTransport())).toThrow(/already bound/);

    const before = firstTransport.messages.length;
    await first.receive(
      JSON.stringify(request('Heartbeat', { roomId }, 'old-heartbeat')),
    );
    expect(firstTransport.messages.length).toBe(before);

    await send(second, 'Heartbeat', { roomId }, 'new-heartbeat');
    expect(secondTransport.last('RoomSnapshot')?.room.roomId).toBe(roomId);
  });

  it('rejects oversized frames before dispatch', async () => {
    const fixture = createFixture({ maxMessageBytes: 128 });
    const oversized = JSON.stringify({
      ...request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      padding: 'x'.repeat(256),
    });
    await fixture.connection1.receive(oversized);

    const error = fixture.transport1.last('Error');
    expect(error?.code).toBe('MESSAGE_TOO_LARGE');
  });

  it('rejects malformed JSON as INVALID_MESSAGE', async () => {
    const fixture = createFixture();
    await fixture.connection1.receive('{not json');

    const error = fixture.transport1.last('Error');
    expect(error?.code).toBe('INVALID_MESSAGE');
  });

  it('rate limits a principal after the bucket is empty', async () => {
    const fixture = createFixture({ capacity: 1, refillPerSecond: 0 });
    await send(fixture.connection1, 'CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1');
    await send(fixture.connection1, 'CreateRoom', { roomCode: 'DEF456', displayName: 'Owner' }, 'create-2');

    const error = fixture.transport1.last('Error');
    expect(error?.code).toBe('RATE_LIMITED');
    expect(fixture.service.roomCount).toBe(1);
  });

  it('returns ActionRejected for an action from a seat the principal does not own', async () => {
    const fixture = createFixture();
    const { roomId, matchId } = await startTwoHumanMatch(fixture);

    await send(
      fixture.connection1,
      'ActionRequest',
      {
        roomId,
        matchId,
        seat: 'E',
        decisionPoint: 'wrong-seat',
        action: { kind: 'LIGHTING', cards: [] },
      },
      'action-wrong-seat',
    );

    const rejected = fixture.transport1.last('ActionRejected');
    expect(rejected).toMatchObject({
      requestId: 'action-wrong-seat',
      code: 'FORBIDDEN',
    });
  });

  it('marks a disconnected player and broadcasts the takeover state', async () => {
    const fixture = createFixture();
    const { roomId } = await startTwoHumanMatch(fixture);

    fixture.clock.value = 5_000;
    fixture.connection2.disconnect();
    await fixture.server.idle();
    expect(fixture.server.connectionCount).toBe(1);
    expect(fixture.service.room(roomId).members.find((m) => m.principalId === 'p2')?.connected).toBe(
      false,
    );

    fixture.clock.value = 9_000;
    await fixture.server.tick(roomId);
    expect(fixture.service.control(roomId)?.find((seat) => seat.seat === 'E')?.kind).toBe(
      'HOSTED_AI',
    );
    expect(fixture.transport1.messages.length).toBeGreaterThan(0);
  });

  it('sends the current match view for RequestFull', async () => {
    const fixture = createFixture();
    const { roomId } = await startTwoHumanMatch(fixture);

    await send(fixture.connection1, 'RequestFull', { roomId }, 'full-1');
    const view = fixture.transport1.last('MatchView');
    expect(view?.syncMode).toBe('FULL');
    expect(view?.view.hand).toHaveLength(13);
  });
});
