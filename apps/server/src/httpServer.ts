import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { DEFAULT_MAX_MESSAGE_BYTES, serializeServerMessage } from '@card-platform/match-engine';
import { WebSocket, WebSocketServer } from 'ws';
import {
  GameServer,
  type GameServerOptions,
  type ServerConnection,
  type ServerTransport,
} from './gameServer';
import { ServerError } from './errors';
import type { TokenBucketRateLimiter } from './rateLimit';
import type { SessionStore } from './sessions';

export interface TicketIdentity {
  readonly principalId: string;
}

export type IdentityIssuer = (request: IncomingMessage) => TicketIdentity | null;
export type TicketIssuer = IdentityIssuer;

export interface MatchServerOptions extends GameServerOptions {
  readonly port: number;
  readonly host?: string;
  readonly path?: string;
  readonly allowedOrigins?: readonly string[];
  readonly issueTicket?: TicketIssuer;
  /** Issues a reconnect session after authenticating an HTTP request. */
  readonly issueSession?: IdentityIssuer;
  /** Enables bearer-session exchange for tickets and session rotation. */
  readonly sessions?: SessionStore;
  /**
   * Optional HTTP request limiter. Keys are derived from the client address
   * (or `X-Forwarded-For` when `trustProxy` is enabled).
   */
  readonly httpRateLimiter?: TokenBucketRateLimiter;
  /** Trust the first `X-Forwarded-For` hop for HTTP rate-limit keys. */
  readonly trustProxy?: boolean;
  readonly tickIntervalMs?: number;
}

export interface RunningMatchServer {
  readonly gameServer: GameServer;
  readonly httpServer: Server;
  readonly webSocketServer: WebSocketServer;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

const DEFAULT_PATH = '/ws';
const DEFAULT_TICK_INTERVAL_MS = 1_000;

/**
 * Node HTTP + WebSocket host for the in-process room service.
 *
 * Tickets are issued out of band (for local development an HTTP issuer may be
 * supplied); the upgrade path only accepts a ticket in the query string and
 * rejects disallowed origins before the socket is established.
 */
export async function startMatchServer(options: MatchServerOptions): Promise<RunningMatchServer> {
  const gameServer = new GameServer(options);
  const wsPath = options.path ?? DEFAULT_PATH;
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES,
  });

  const httpServer = createServer((request, response) => {
    void handleHttpRequest(request, response, options, wsPath, gameServer);
  });

  httpServer.on('upgrade', (request, socket, head) => {
    handleUpgrade(
      request,
      socket,
      head,
      wsPath,
      options,
      gameServer,
      webSocketServer,
    );
  });

  await listen(httpServer, options.port, options.host ?? '127.0.0.1');
  const address = httpServer.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;
  const host = options.host ?? '127.0.0.1';

  const tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  let ticking = false;
  const timer =
    tickIntervalMs > 0
      ? setInterval(() => {
          if (ticking) return;
          ticking = true;
          options.sessions?.sweep();
          void gameServer.tickAll().finally(() => {
            ticking = false;
          });
        }, tickIntervalMs)
      : null;
  timer?.unref();

  return {
    gameServer,
    httpServer,
    webSocketServer,
    port,
    url: `http://${host}:${port}`,
    async close(): Promise<void> {
      if (timer) clearInterval(timer);
      await gameServer.shutdown();
      for (const client of webSocketServer.clients) client.terminate();
      await new Promise<void>((resolve) => {
        webSocketServer.close(() => resolve());
      });
      httpServer.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
  };
}

function handleUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  wsPath: string,
  options: MatchServerOptions,
  gameServer: GameServer,
  webSocketServer: WebSocketServer,
): void {
  const url = requestUrl(request);
  if (url.pathname !== wsPath) {
    rejectUpgrade(socket, 404, 'Not Found');
    return;
  }
  if (!originAllowed(request, options.allowedOrigins)) {
    rejectUpgrade(socket, 403, 'Origin not allowed');
    return;
  }
  const ticket = url.searchParams.get('ticket');
  if (!ticket) {
    rejectUpgrade(socket, 401, 'A ticket is required');
    return;
  }

  webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
    let connection: ServerConnection;
    try {
      connection = gameServer.connect(ticket, transportFor(webSocket));
    } catch (error) {
      const code = errorCodeOf(error);
      webSocket.close(4_401, code);
      return;
    }
    webSocket.on('message', (data) => {
      void connection.receive(frameOf(data));
    });
    webSocket.on('close', () => {
      connection.disconnect();
    });
    webSocket.on('error', () => {
      connection.disconnect();
    });
  });
}

async function handleHttpRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: MatchServerOptions,
  wsPath: string,
  gameServer: GameServer,
): Promise<void> {
  const url = requestUrl(request);
  if (!originAllowed(request, options.allowedOrigins)) {
    writeJson(response, 403, { error: 'Origin not allowed' });
    return;
  }
  applyCors(request, response, options.allowedOrigins);

  if (options.httpRateLimiter) {
    const key = httpRateLimitKey(request, options.trustProxy === true);
    if (!options.httpRateLimiter.take(key)) {
      const retryAfterMs = options.httpRateLimiter.retryAfterMs(key);
      if (Number.isFinite(retryAfterMs)) {
        response.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1_000))));
      }
      writeJson(response, 429, { error: 'RATE_LIMITED' });
      return;
    }
  }

  if (request.method === 'OPTIONS') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'GET' && url.pathname === '/healthz') {
    writeJson(response, 200, { ok: true, connections: gameServer.connectionCount });
    return;
  }
  if (request.method === 'POST' && url.pathname === '/sessions') {
    if (!options.sessions || !options.issueSession) {
      writeJson(response, 404, { error: 'Session issuing is not enabled' });
      return;
    }
    try {
      const identity = options.issueSession(request);
      if (!identity || !identity.principalId.trim()) {
        writeJson(response, 401, { error: 'Authentication required' });
        return;
      }
      writeSecretJson(response, 201, options.sessions.issue(identity.principalId));
    } catch {
      writeJson(response, 500, { error: 'Could not issue a session' });
    }
    return;
  }
  if (request.method === 'POST' && url.pathname === '/sessions/rotate') {
    if (!options.sessions) {
      writeJson(response, 404, { error: 'Session rotation is not enabled' });
      return;
    }
    const token = bearerToken(request);
    if (!token) {
      writeJson(response, 401, { error: 'A session bearer token is required' });
      return;
    }
    try {
      writeSecretJson(response, 201, options.sessions.rotate(token));
    } catch (error) {
      writeSessionError(response, error, 'Could not rotate the session');
    }
    return;
  }
  if (request.method === 'DELETE' && url.pathname === '/sessions') {
    if (!options.sessions) {
      writeJson(response, 404, { error: 'Session revocation is not enabled' });
      return;
    }
    const token = bearerToken(request);
    if (!token) {
      writeJson(response, 401, { error: 'A session bearer token is required' });
      return;
    }
    options.sessions.revoke(token);
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === 'POST' && url.pathname === '/tickets') {
    const sessionToken = bearerToken(request);
    if (sessionToken) {
      if (!options.sessions) {
        writeJson(response, 401, { error: 'Session authentication is not enabled' });
        return;
      }
      try {
        const identity = options.sessions.authenticate(sessionToken);
        writeSecretJson(response, 201, options.tickets.issue(identity.principalId));
      } catch (error) {
        writeSessionError(response, error, 'Could not issue a ticket');
      }
      return;
    }
    if (!options.issueTicket) {
      writeJson(response, 404, { error: 'Ticket issuing is not enabled' });
      return;
    }
    try {
      const identity = options.issueTicket(request);
      if (!identity || !identity.principalId.trim()) {
        writeJson(response, 401, { error: 'Authentication required' });
        return;
      }
      const ticket = options.tickets.issue(identity.principalId);
      writeSecretJson(response, 201, ticket);
    } catch {
      writeJson(response, 500, { error: 'Could not issue a ticket' });
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/') {
    writeJson(response, 200, { service: 'card-platform', websocket: wsPath });
    return;
  }
  writeJson(response, 404, { error: 'Not Found' });
}

function transportFor(webSocket: WebSocket): ServerTransport {
  return {
    send(message) {
      if (webSocket.readyState === WebSocket.OPEN) {
        webSocket.send(serializeServerMessage(message));
      }
    },
    close(code, reason) {
      if (webSocket.readyState === WebSocket.OPEN || webSocket.readyState === WebSocket.CONNECTING) {
        webSocket.close(code, reason);
      }
    },
  };
}

function frameOf(data: unknown): string | Uint8Array {
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof Uint8Array) return data;
  return String(data);
}

function requestUrl(request: IncomingMessage): URL {
  return new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
}

function originAllowed(
  request: IncomingMessage,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  if (!allowedOrigins) return true;
  const origin = request.headers.origin;
  if (!origin) return true;
  return allowedOrigins.includes(origin);
}

function applyCors(
  request: IncomingMessage,
  response: ServerResponse,
  allowedOrigins: readonly string[] | undefined,
): void {
  const origin = request.headers.origin;
  if (!origin) return;
  if (allowedOrigins && !allowedOrigins.includes(origin)) return;
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Vary', 'Origin');
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  response.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, X-Principal-Id, Authorization',
  );
}

function httpRateLimitKey(request: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return request.socket.remoteAddress ?? 'unknown';
}

function bearerToken(request: IncomingMessage): string | null {
  const header = request.headers.authorization;
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const token = match?.[1]?.trim();
  return token ? token : null;
}

function writeSessionError(
  response: ServerResponse,
  error: unknown,
  fallback: string,
): void {
  if (
    error instanceof ServerError &&
    (error.code === 'INVALID_SESSION' || error.code === 'SESSION_EXPIRED')
  ) {
    writeJson(response, 401, { error: error.code });
    return;
  }
  writeJson(response, 500, { error: fallback });
}

function writeSecretJson(response: ServerResponse, status: number, body: unknown): void {
  response.setHeader('Cache-Control', 'no-store');
  writeJson(response, status, body);
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  socket.end(
    `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
  );
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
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
  return 'INVALID_TICKET';
}
