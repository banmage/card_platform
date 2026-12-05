import process from 'node:process';
import { RoomService } from '@card-platform/match-engine';
import {
  FileRoomRecoveryStore,
  SessionStore,
  TicketStore,
  TokenBucketRateLimiter,
  startMatchServer,
  type TicketIdentity,
} from './index';

function numberEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative number`);
  }
  return parsed;
}

function positiveNumberEnv(name: string, fallback: number): number {
  const value = numberEnv(name, fallback);
  if (value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

const port = numberEnv('PORT', 8_787);
const host = process.env.HOST ?? '127.0.0.1';
const tickIntervalMs = numberEnv('CARD_PLATFORM_TICK_INTERVAL_MS', 1_000);
const maxMessageBytes = numberEnv('CARD_PLATFORM_MAX_MESSAGE_BYTES', 64 * 1024);
const ticketTtlMs = numberEnv('CARD_PLATFORM_TICKET_TTL_MS', 30_000);
const allowedOrigins = process.env.CARD_PLATFORM_ALLOWED_ORIGINS?.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const devTickets = process.env.CARD_PLATFORM_DEV_TICKETS === '1';
const lightingTimeoutMs = positiveNumberEnv('CARD_PLATFORM_LIGHTING_TIMEOUT_MS', 30_000);
const playTimeoutMs = positiveNumberEnv('CARD_PLATFORM_PLAY_TIMEOUT_MS', 20_000);
const takeoverAiDelayMs = numberEnv('CARD_PLATFORM_TAKEOVER_DELAY_MS', 3_000);
const reconnectWindowMs = numberEnv('CARD_PLATFORM_RECONNECT_WINDOW_MS', 60_000);
const recoveryDirectory = process.env.CARD_PLATFORM_RECOVERY_DIR?.trim();

const recoveryStore = recoveryDirectory
  ? new FileRoomRecoveryStore(recoveryDirectory)
  : undefined;
const service = new RoomService({
  lightingTimeoutMs,
  playTimeoutMs,
  controlConfig: { takeoverAiDelayMs, reconnectWindowMs },
  ...(recoveryStore ? { recoveryStore } : {}),
});
if (recoveryStore) {
  const restored = await service.loadPersistedRooms();
  console.log(`restored ${restored} room(s) from ${recoveryDirectory}`);
}
const tickets = new TicketStore({ ttlMs: ticketTtlMs });
const sessionTtlMs = positiveNumberEnv('CARD_PLATFORM_SESSION_TTL_MS', 12 * 60 * 60 * 1_000);
const sessions = new SessionStore({ ttlMs: sessionTtlMs });
const rateLimiter = new TokenBucketRateLimiter({
  capacity: numberEnv('CARD_PLATFORM_RATE_CAPACITY', 30),
  refillPerSecond: numberEnv('CARD_PLATFORM_RATE_REFILL_PER_SECOND', 10),
});
const httpRateLimiter = new TokenBucketRateLimiter({
  capacity: positiveNumberEnv('CARD_PLATFORM_HTTP_RATE_CAPACITY', 60),
  refillPerSecond: numberEnv('CARD_PLATFORM_HTTP_RATE_REFILL_PER_SECOND', 5),
});
const trustProxy = process.env.CARD_PLATFORM_TRUST_PROXY === '1';

const issueIdentity = devTickets
  ? (request: import('node:http').IncomingMessage): TicketIdentity | null => {
      const header = request.headers['x-principal-id'];
      const principalId =
        (Array.isArray(header) ? header[0] : header) ??
        new URL(request.url ?? '/', 'http://localhost').searchParams.get('principalId') ??
        '';
      return principalId.trim() ? { principalId } : null;
    }
  : undefined;

const running = await startMatchServer({
  service,
  tickets,
  sessions,
  rateLimiter,
  httpRateLimiter,
  trustProxy,
  port,
  host,
  maxMessageBytes,
  tickIntervalMs,
  ...(allowedOrigins && allowedOrigins.length > 0 ? { allowedOrigins } : {}),
  ...(issueIdentity ? { issueTicket: issueIdentity, issueSession: issueIdentity } : {}),
});

console.log(`card-platform server listening on ${running.url}`);
console.log(`  health:   GET  ${running.url}/healthz`);
console.log(`  websocket:     ws://${host}:${running.port}/ws?ticket=<ticket>`);
if (devTickets) {
  console.log('  dev session: POST /sessions with X-Principal-Id (development only)');
  console.log('  dev ticket:  POST /tickets with X-Principal-Id or Authorization: Bearer <session>');
} else {
  console.log('  session/ticket issuing disabled; set CARD_PLATFORM_DEV_TICKETS=1 for local development');
}

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  console.log(`received ${signal}, shutting down`);
  await running.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
