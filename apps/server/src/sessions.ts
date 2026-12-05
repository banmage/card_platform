import { createHash, randomBytes } from 'node:crypto';
import { ServerError } from './errors';

export interface SessionStoreOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly tokenFactory?: () => string;
}

export interface IssuedSession {
  readonly sessionToken: string;
  readonly principalId: string;
  readonly expiresAt: number;
}

export interface SessionIdentity {
  readonly principalId: string;
  readonly expiresAt: number;
}

interface SessionRecord {
  readonly principalId: string;
  readonly expiresAt: number;
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1_000;

function defaultTokenFactory(): string {
  return `sess_${randomBytes(32).toString('base64url')}`;
}

function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Opaque reconnect sessions exchanged for short-lived WS tickets.
 *
 * Only a SHA-256 digest of each token is kept in memory, so a store dump does
 * not reveal usable credentials. Rotation invalidates the previous token, and
 * expiry is absolute so a stolen token cannot extend its own lifetime.
 * Production deployments can back the same API with a database.
 */
export class SessionStore {
  private readonly records = new Map<string, SessionRecord>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly tokenFactory: () => string;

  constructor(options: SessionStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs <= 0) {
      throw new RangeError('Session ttlMs must be a positive integer');
    }
    this.tokenFactory = options.tokenFactory ?? defaultTokenFactory;
  }

  issue(principalId: string, now = this.now()): IssuedSession {
    if (!principalId.trim()) throw new TypeError('A principal id is required to issue a session');
    const sessionToken = this.tokenFactory();
    if (!sessionToken) throw new Error('Session token factory returned an empty token');
    const key = digest(sessionToken);
    if (this.records.has(key)) throw new Error('Session token collision');
    const expiresAt = now + this.ttlMs;
    this.records.set(key, { principalId, expiresAt });
    return { sessionToken, principalId, expiresAt };
  }

  authenticate(sessionToken: string, now = this.now()): SessionIdentity {
    const key = digest(sessionToken);
    const record = this.records.get(key);
    if (!record) throw new ServerError('INVALID_SESSION', 'Session is not recognized');
    if (record.expiresAt <= now) {
      this.records.delete(key);
      throw new ServerError('SESSION_EXPIRED', 'Session has expired');
    }
    return { principalId: record.principalId, expiresAt: record.expiresAt };
  }

  /** Issue a new token for the same principal and invalidate the old one. */
  rotate(sessionToken: string, now = this.now()): IssuedSession {
    const identity = this.authenticate(sessionToken, now);
    this.records.delete(digest(sessionToken));
    return this.issue(identity.principalId, now);
  }

  revoke(sessionToken: string): boolean {
    return this.records.delete(digest(sessionToken));
  }

  sweep(now = this.now()): number {
    let removed = 0;
    for (const [key, record] of this.records) {
      if (record.expiresAt <= now) {
        this.records.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.records.size;
  }
}
