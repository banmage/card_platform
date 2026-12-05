import { randomBytes } from 'node:crypto';
import { ServerError } from './errors';

export interface TicketStoreOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly tokenFactory?: () => string;
}

export interface IssuedTicket {
  readonly ticket: string;
  readonly principalId: string;
  readonly expiresAt: number;
}

interface TicketRecord extends IssuedTicket {
  connectionId: string | null;
}

const DEFAULT_TTL_MS = 30_000;

function defaultTokenFactory(): string {
  return randomBytes(24).toString('base64url');
}

/**
 * Short-lived, single-connection WS tickets.
 *
 * Identity providers issue tickets out of band; the server redeems one when a
 * socket connects. A ticket stays bound to that connection until it is released
 * or expires, so a leaked ticket cannot be replayed on a second socket.
 */
export class TicketStore {
  private readonly records = new Map<string, TicketRecord>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly tokenFactory: () => string;

  constructor(options: TicketStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isInteger(this.ttlMs) || this.ttlMs <= 0) {
      throw new RangeError('Ticket ttlMs must be a positive integer');
    }
    this.tokenFactory = options.tokenFactory ?? defaultTokenFactory;
  }

  issue(principalId: string, now = this.now()): IssuedTicket {
    if (!principalId.trim()) throw new TypeError('A principal id is required to issue a ticket');
    const ticket = this.tokenFactory();
    if (!ticket) throw new Error('Ticket token factory returned an empty token');
    if (this.records.has(ticket)) throw new Error('Ticket token collision');
    const record: TicketRecord = {
      ticket,
      principalId,
      expiresAt: now + this.ttlMs,
      connectionId: null,
    };
    this.records.set(ticket, record);
    return this.copy(record);
  }

  redeem(ticket: string, connectionId: string, now = this.now()): IssuedTicket {
    const record = this.records.get(ticket);
    if (!record) throw new ServerError('INVALID_TICKET', 'Ticket is not recognized');
    if (record.expiresAt <= now) {
      this.records.delete(ticket);
      throw new ServerError('TICKET_EXPIRED', 'Ticket has expired');
    }
    if (record.connectionId !== null && record.connectionId !== connectionId) {
      throw new ServerError('TICKET_IN_USE', 'Ticket is already bound to another connection');
    }
    record.connectionId = connectionId;
    return this.copy(record);
  }

  release(ticket: string, connectionId?: string): boolean {
    const record = this.records.get(ticket);
    if (!record) return false;
    if (connectionId !== undefined && record.connectionId !== connectionId) return false;
    record.connectionId = null;
    return true;
  }

  revoke(ticket: string): boolean {
    return this.records.delete(ticket);
  }

  /** Replace a ticket with a fresh one for the same principal. */
  rotate(ticket: string, now = this.now()): IssuedTicket {
    const record = this.records.get(ticket);
    if (!record) throw new ServerError('INVALID_TICKET', 'Ticket is not recognized');
    if (record.expiresAt <= now) {
      this.records.delete(ticket);
      throw new ServerError('TICKET_EXPIRED', 'Ticket has expired');
    }
    this.records.delete(ticket);
    return this.issue(record.principalId, now);
  }

  sweep(now = this.now()): number {
    let removed = 0;
    for (const [ticket, record] of this.records) {
      if (record.expiresAt <= now) {
        this.records.delete(ticket);
        removed += 1;
      }
    }
    return removed;
  }

  get size(): number {
    return this.records.size;
  }

  private copy(record: TicketRecord): IssuedTicket {
    return {
      ticket: record.ticket,
      principalId: record.principalId,
      expiresAt: record.expiresAt,
    };
  }
}
