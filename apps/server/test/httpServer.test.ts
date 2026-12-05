import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, RoomService } from '@card-platform/match-engine';
import {
  TicketStore,
  SessionStore,
  TokenBucketRateLimiter,
  startMatchServer,
  type RunningMatchServer,
} from '../src';

async function nextMessage(socket: WebSocket): Promise<string> {
  const [data] = await once(socket, 'message');
  return data.toString();
}

interface IssuedSessionBody {
  readonly sessionToken: string;
  readonly principalId: string;
  readonly expiresAt: number;
}

interface IssuedTicketBody {
  readonly ticket: string;
  readonly principalId: string;
  readonly expiresAt: number;
}

async function issueSession(url: string, principalId: string): Promise<IssuedSessionBody> {
  const response = await fetch(`${url}/sessions`, {
    method: 'POST',
    headers: { 'X-Principal-Id': principalId },
  });
  expect(response.status).toBe(201);
  return (await response.json()) as IssuedSessionBody;
}

async function exchangeSession(
  url: string,
  sessionToken: string,
): Promise<Response> {
  return fetch(`${url}/tickets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sessionToken}` },
  });
}

async function exchangeTicket(url: string, sessionToken: string): Promise<IssuedTicketBody> {
  const response = await exchangeSession(url, sessionToken);
  expect(response.status).toBe(201);
  return (await response.json()) as IssuedTicketBody;
}

async function openSocket(url: string, port: number, ticket: string): Promise<WebSocket> {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/ws?ticket=${encodeURIComponent(ticket)}`,
  );
  await once(socket, 'open');
  return socket;
}

describe('HTTP and WebSocket host', () => {
  it('issues a ticket over HTTP and dispatches a room command over WebSocket', async () => {
    const service = new RoomService();
    const tickets = new TicketStore({ ttlMs: 10_000 });
    const running: RunningMatchServer = await startMatchServer({
      service,
      tickets,
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
      issueTicket: (request) => {
        const principalId = request.headers['x-principal-id'];
        return typeof principalId === 'string' ? { principalId } : null;
      },
    });
    try {
      const health = await fetch(`${running.url}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ ok: true });

      const ticketResponse = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { 'X-Principal-Id': 'p1' },
      });
      expect(ticketResponse.status).toBe(201);
      const issued = (await ticketResponse.json()) as { ticket: string; principalId: string };
      expect(issued.principalId).toBe('p1');

      const socket = new WebSocket(
        `ws://127.0.0.1:${running.port}/ws?ticket=${encodeURIComponent(issued.ticket)}`,
      );
      await once(socket, 'open');
      const message = nextMessage(socket);
      socket.send(
        JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          requestId: 'create-1',
          type: 'CreateRoom',
          payload: { roomCode: 'ABC123', displayName: 'Owner' },
        }),
      );
      const response = JSON.parse(await message) as { type: string; room?: { roomCode: string } };
      expect(response.type).toBe('RoomSnapshot');
      expect(response.room?.roomCode).toBe('ABC123');

      socket.close();
      await once(socket, 'close');
      expect(running.gameServer.connectionCount).toBe(0);
    } finally {
      await running.close();
    }
  });

  it('issues a session, exchanges it for tickets, then rotates and revokes it', async () => {
    const service = new RoomService();
    const tickets = new TicketStore({ ttlMs: 10_000 });
    let tokenSeq = 0;
    const sessions = new SessionStore({
      ttlMs: 60_000,
      tokenFactory: () => `session-${++tokenSeq}`,
    });
    const running = await startMatchServer({
      service,
      tickets,
      sessions,
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
      issueSession: (request) => {
        const principalId = request.headers['x-principal-id'];
        return typeof principalId === 'string' ? { principalId } : null;
      },
    });
    try {
      const sessionResponse = await fetch(`${running.url}/sessions`, {
        method: 'POST',
        headers: { 'X-Principal-Id': 'p1' },
      });
      expect(sessionResponse.status).toBe(201);
      const session = (await sessionResponse.json()) as {
        sessionToken: string;
        principalId: string;
        expiresAt: number;
      };
      expect(session).toMatchObject({ sessionToken: 'session-1', principalId: 'p1' });
      expect(session.expiresAt).toBeGreaterThan(Date.now());

      const ticketResponse = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.sessionToken}` },
      });
      expect(ticketResponse.status).toBe(201);
      const ticket = (await ticketResponse.json()) as { ticket: string; principalId: string };
      expect(ticket.principalId).toBe('p1');
      expect(ticket.ticket).toBeTruthy();

      const rotateResponse = await fetch(`${running.url}/sessions/rotate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.sessionToken}` },
      });
      expect(rotateResponse.status).toBe(201);
      const rotated = (await rotateResponse.json()) as {
        sessionToken: string;
        principalId: string;
      };
      expect(rotated).toMatchObject({ sessionToken: 'session-2', principalId: 'p1' });

      const rotatedTicket = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${rotated.sessionToken}` },
      });
      expect(rotatedTicket.status).toBe(201);

      const replaced = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${session.sessionToken}` },
      });
      expect(replaced.status).toBe(401);
      expect(await replaced.json()).toEqual({ error: 'INVALID_SESSION' });

      const revokeResponse = await fetch(`${running.url}/sessions`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${rotated.sessionToken}` },
      });
      expect(revokeResponse.status).toBe(204);

      const revoked = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${rotated.sessionToken}` },
      });
      expect(revoked.status).toBe(401);
      expect(await revoked.json()).toEqual({ error: 'INVALID_SESSION' });
      expect(sessions.size).toBe(0);
    } finally {
      await running.close();
    }
  });

  it('rejects unknown and expired sessions and disabled session endpoints', async () => {
    let clock = 1_000;
    const sessions = new SessionStore({
      now: () => clock,
      ttlMs: 1_000,
      tokenFactory: () => 'session-1',
    });
    const issueSession = (request: import('node:http').IncomingMessage) => {
      const principalId = request.headers['x-principal-id'];
      return typeof principalId === 'string' ? { principalId } : null;
    };
    const running = await startMatchServer({
      service: new RoomService(),
      tickets: new TicketStore(),
      sessions,
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
      issueSession,
    });
    try {
      const unknown = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: 'Bearer missing' },
      });
      expect(unknown.status).toBe(401);
      expect(await unknown.json()).toEqual({ error: 'INVALID_SESSION' });

      const sessionResponse = await fetch(`${running.url}/sessions`, {
        method: 'POST',
        headers: { 'X-Principal-Id': 'p1' },
      });
      expect(sessionResponse.status).toBe(201);

      clock = 2_000;
      const expired = await fetch(`${running.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: 'Bearer session-1' },
      });
      expect(expired.status).toBe(401);
      expect(await expired.json()).toEqual({ error: 'SESSION_EXPIRED' });
      expect(sessions.size).toBe(0);
    } finally {
      await running.close();
    }

    const disabled = await startMatchServer({
      service: new RoomService(),
      tickets: new TicketStore(),
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
      issueTicket: issueSession,
    });
    try {
      for (const [method, path] of [
        ['POST', '/sessions'],
        ['POST', '/sessions/rotate'],
        ['DELETE', '/sessions'],
      ] as const) {
        const response = await fetch(`${disabled.url}${path}`, { method });
        expect(response.status).toBe(404);
      }
      const bearerTicket = await fetch(`${disabled.url}/tickets`, {
        method: 'POST',
        headers: { Authorization: 'Bearer session-1' },
      });
      expect(bearerTicket.status).toBe(401);
      expect(await bearerTicket.json()).toEqual({ error: 'Session authentication is not enabled' });
    } finally {
      await disabled.close();
    }
  });

  it('rejects upgrades without a ticket', async () => {
    const service = new RoomService();
    const running = await startMatchServer({
      service,
      tickets: new TicketStore(),
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
    });
    try {
      const socket = new WebSocket(`ws://127.0.0.1:${running.port}/ws`);
      const [error] = await once(socket, 'error');
      expect(error).toBeInstanceOf(Error);
      expect(running.gameServer.connectionCount).toBe(0);
    } finally {
      await running.close();
    }
  });

  it('rejects disallowed origins before handling HTTP requests', async () => {
    const service = new RoomService();
    const running = await startMatchServer({
      service,
      tickets: new TicketStore(),
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
      allowedOrigins: ['https://play.example'],
    });
    try {
      const rejected = await fetch(`${running.url}/healthz`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(rejected.status).toBe(403);

      const allowed = await fetch(`${running.url}/healthz`, {
        headers: { Origin: 'https://play.example' },
      });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('access-control-allow-origin')).toBe('https://play.example');
    } finally {
      await running.close();
    }
  });

  it('rate limits HTTP requests per trusted client address', async () => {
    const service = new RoomService();
    const running = await startMatchServer({
      service,
      tickets: new TicketStore(),
      httpRateLimiter: new TokenBucketRateLimiter({ capacity: 1, refillPerSecond: 0 }),
      trustProxy: true,
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
    });
    try {
      const first = await fetch(`${running.url}/healthz`, {
        headers: { 'X-Forwarded-For': '203.0.113.1' },
      });
      expect(first.status).toBe(200);

      const otherClient = await fetch(`${running.url}/healthz`, {
        headers: { 'X-Forwarded-For': '203.0.113.2' },
      });
      expect(otherClient.status).toBe(200);

      const limited = await fetch(`${running.url}/healthz`, {
        headers: { 'X-Forwarded-For': '203.0.113.1' },
      });
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({ error: 'RATE_LIMITED' });
    } finally {
      await running.close();
    }
  });

  it('issues a session, exchanges it for tickets and reconnects after a disconnect', async () => {
    const service = new RoomService();
    const tickets = new TicketStore({ ttlMs: 10_000 });
    const sessions = new SessionStore({ ttlMs: 60_000 });
    const running = await startMatchServer({
      service,
      tickets,
      sessions,
      port: 0,
      host: '127.0.0.1',
      tickIntervalMs: 0,
      issueSession: (request) => {
        const principalId = request.headers['x-principal-id'];
        return typeof principalId === 'string' ? { principalId } : null;
      },
    });
    try {
      const session = await issueSession(running.url, 'p1');
      expect(session).toMatchObject({ principalId: 'p1' });

      const firstTicket = await exchangeTicket(running.url, session.sessionToken);
      const firstSocket = await openSocket(running.url, running.port, firstTicket.ticket);
      const created = nextMessage(firstSocket);
      firstSocket.send(
        JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          requestId: 'create-1',
          type: 'CreateRoom',
          payload: { roomCode: 'ABC123', displayName: 'Owner' },
        }),
      );
      const createdResponse = JSON.parse(await created) as {
        type: string;
        room?: { roomId: string };
      };
      expect(createdResponse.type).toBe('RoomSnapshot');
      const roomId = createdResponse.room?.roomId;
      if (!roomId) throw new Error('Expected a room id');

      firstSocket.close();
      await once(firstSocket, 'close');
      await running.gameServer.idle();
      expect(
        service.room(roomId).members.find((member) => member.principalId === 'p1')?.connected,
      ).toBe(false);

      const secondTicket = await exchangeTicket(running.url, session.sessionToken);
      expect(secondTicket.ticket).not.toBe(firstTicket.ticket);

      const secondSocket = await openSocket(running.url, running.port, secondTicket.ticket);
      const reconnected = nextMessage(secondSocket);
      secondSocket.send(
        JSON.stringify({
          protocolVersion: PROTOCOL_VERSION,
          requestId: 'reconnect-1',
          type: 'Reconnect',
          payload: { roomId },
        }),
      );
      const reconnectResponse = JSON.parse(await reconnected) as {
        type: string;
        room?: { members: { principalId: string; connected: boolean }[] };
      };
      expect(reconnectResponse.type).toBe('RoomSnapshot');
      expect(
        reconnectResponse.room?.members.find((member) => member.principalId === 'p1')?.connected,
      ).toBe(true);

      secondSocket.close();
      await once(secondSocket, 'close');
      expect(running.gameServer.connectionCount).toBe(0);
    } finally {
      await running.close();
    }
  });

});
