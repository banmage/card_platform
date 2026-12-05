import { describe, expect, it } from 'vitest';
import { ServerError, SessionStore } from '../src';

function errorCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServerError);
    return (error as ServerError).code;
  }
  throw new Error('Expected a ServerError');
}

describe('SessionStore', () => {
  it('issues and authenticates a reconnect session', () => {
    let seq = 0;
    const sessions = new SessionStore({
      now: () => 1_000,
      ttlMs: 5_000,
      tokenFactory: () => `sess-${++seq}`,
    });

    const issued = sessions.issue('p1');
    expect(issued).toEqual({
      sessionToken: 'sess-1',
      principalId: 'p1',
      expiresAt: 6_000,
    });
    expect(sessions.authenticate('sess-1')).toEqual({
      principalId: 'p1',
      expiresAt: 6_000,
    });
    expect(sessions.size).toBe(1);
    expect(errorCode(() => sessions.authenticate('missing'))).toBe('INVALID_SESSION');
  });

  it('expires sessions and removes them from the store', () => {
    let clock = 1_000;
    const sessions = new SessionStore({
      now: () => clock,
      ttlMs: 1_000,
      tokenFactory: () => 'sess-1',
    });
    sessions.issue('p1');

    clock = 2_000;
    expect(errorCode(() => sessions.authenticate('sess-1'))).toBe('SESSION_EXPIRED');
    expect(sessions.size).toBe(0);
    expect(sessions.sweep()).toBe(0);
  });

  it('sweeps expired sessions without waiting for authentication', () => {
    let clock = 1_000;
    let seq = 0;
    const sessions = new SessionStore({
      now: () => clock,
      ttlMs: 1_000,
      tokenFactory: () => `sess-${++seq}`,
    });
    sessions.issue('p1');
    sessions.issue('p2');

    clock = 2_000;
    expect(sessions.sweep()).toBe(2);
    expect(sessions.size).toBe(0);
  });

  it('rotates and revokes sessions', () => {
    let seq = 0;
    const sessions = new SessionStore({
      now: () => 1_000,
      ttlMs: 5_000,
      tokenFactory: () => `sess-${++seq}`,
    });
    const issued = sessions.issue('p1');
    const rotated = sessions.rotate(issued.sessionToken);

    expect(rotated).toMatchObject({ sessionToken: 'sess-2', principalId: 'p1' });
    expect(errorCode(() => sessions.authenticate(issued.sessionToken))).toBe('INVALID_SESSION');
    expect(sessions.authenticate(rotated.sessionToken).principalId).toBe('p1');

    expect(sessions.revoke(rotated.sessionToken)).toBe(true);
    expect(sessions.revoke(rotated.sessionToken)).toBe(false);
    expect(sessions.size).toBe(0);
  });

  it('rejects empty principals and unsafe ttl values', () => {
    expect(() => new SessionStore({ ttlMs: 0 })).toThrow(RangeError);
    const sessions = new SessionStore();
    expect(() => sessions.issue('   ')).toThrow(TypeError);
  });
});
