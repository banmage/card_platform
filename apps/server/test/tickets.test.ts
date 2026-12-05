import { describe, expect, it } from 'vitest';
import { ServerError, TicketStore } from '../src';

describe('TicketStore', () => {
  it('binds a ticket to one connection until it is released', () => {
    const tickets = new TicketStore({ now: () => 1_000, tokenFactory: () => 'ticket-1' });
    const issued = tickets.issue('p1');

    expect(tickets.redeem(issued.ticket, 'connection-1')).toMatchObject({
      principalId: 'p1',
      expiresAt: 31_000,
    });
    expect(() => tickets.redeem(issued.ticket, 'connection-2')).toThrow(ServerError);
    expect(tickets.redeem(issued.ticket, 'connection-1').principalId).toBe('p1');

    expect(tickets.release(issued.ticket, 'connection-2')).toBe(false);
    expect(tickets.release(issued.ticket, 'connection-1')).toBe(true);
    expect(tickets.redeem(issued.ticket, 'connection-2').principalId).toBe('p1');
  });

  it('expires tickets and removes them from the store', () => {
    let clock = 1_000;
    const tickets = new TicketStore({
      now: () => clock,
      ttlMs: 1_000,
      tokenFactory: () => 'ticket-1',
    });
    const issued = tickets.issue('p1');
    clock = 2_000;

    try {
      tickets.redeem(issued.ticket, 'connection-1');
      throw new Error('Expected expiry');
    } catch (error) {
      expect((error as ServerError).code).toBe('TICKET_EXPIRED');
    }
    expect(tickets.size).toBe(0);
  });

  it('rotates a ticket and invalidates the old token', () => {
    let seq = 0;
    const tickets = new TicketStore({
      now: () => 1_000,
      tokenFactory: () => `ticket-${++seq}`,
    });
    const issued = tickets.issue('p1');
    const rotated = tickets.rotate(issued.ticket);

    expect(rotated).toMatchObject({ ticket: 'ticket-2', principalId: 'p1' });
    expect(() => tickets.redeem(issued.ticket, 'connection-1')).toThrow(/not recognized/);
    expect(tickets.redeem(rotated.ticket, 'connection-1').principalId).toBe('p1');
  });

  it('rejects an empty principal and unsafe ttl', () => {
    expect(() => new TicketStore({ ttlMs: 0 })).toThrow(RangeError);
    const tickets = new TicketStore();
    expect(() => tickets.issue('   ')).toThrow(TypeError);
  });
});
