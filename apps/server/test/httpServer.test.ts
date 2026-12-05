import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, RoomService } from '@card-platform/match-engine';
import { TicketStore, startMatchServer, type RunningMatchServer } from '../src';

async function nextMessage(socket: WebSocket): Promise<string> {
  const [data] = await once(socket, 'message');
  return data.toString();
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
});
