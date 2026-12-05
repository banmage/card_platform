import { describe, expect, it } from 'vitest';
import { createFallbackStrategySession, getLegalCards } from '@card-platform/pig-domain';
import { canonicalJson, sha256Hex, type JsonValue } from '@card-platform/strategy-runtime';
import {
  ControlError,
  MemoryRoomRecoveryStore,
  PROTOCOL_VERSION,
  ProtocolError,
  RoomError,
  RoomService,
  type ClientRequest,
  type ProtocolErrorCode,
  type RoomRecoverySnapshot,
} from '../src';

const SEED = '0'.repeat(63) + '1';

type HandleResult = Awaited<ReturnType<RoomService['handle']>>;

function request(
  type: ClientRequest['type'],
  payload: Record<string, unknown>,
  requestId: string,
  expectedStateVersion?: number,
): ClientRequest {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    ...(expectedStateVersion !== undefined ? { expectedStateVersion } : {}),
    type,
    payload,
  } as ClientRequest;
}

function expectProtocolError(fn: () => unknown, code: ProtocolErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ProtocolError ${code}`);
}

async function expectProtocolErrorAsync(
  fn: () => Promise<unknown>,
  code: ProtocolErrorCode,
): Promise<void> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProtocolError);
    expect((error as ProtocolError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ProtocolError ${code}`);
}

function snapshotOf(message: HandleResult) {
  if (message.type !== 'RoomSnapshot') throw new Error(`Expected RoomSnapshot, got ${message.type}`);
  return message.room;
}

function matchViewOf(message: HandleResult) {
  if (message.type !== 'MatchView') throw new Error(`Expected MatchView, got ${message.type}`);
  return message.view;
}

function rehash(snapshot: RoomRecoverySnapshot): RoomRecoverySnapshot {
  const { hash: _hash, ...content } = snapshot;
  return { ...content, hash: sha256Hex(canonicalJson(content as unknown as JsonValue)) };
}

async function createStartedRoom(service: RoomService) {
  const created = snapshotOf(
    await service.handle(
      'p1',
      request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
    ),
  );
  const roomId = created.roomId;
  await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
  await service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'seat-p2'));
  await service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
  await service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));
  const started = snapshotOf(
    await service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-1')),
  );
  return { roomId, started };
}

function actionRequest(
  roomId: string,
  matchId: string,
  seat: 'S' | 'E' | 'N' | 'W',
  decisionPoint: string,
  action: Record<string, unknown>,
  requestId: string,
  expectedStateVersion?: number,
): ClientRequest {
  return request(
    'ActionRequest',
    { roomId, matchId, seat, decisionPoint, action },
    requestId,
    expectedStateVersion,
  );
}

describe('RoomService lobby commands', () => {
  it('runs create, join, seat, ready and start through the protocol surface', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);

    expect(roomId).toBe('room-1');
    expect(started.phase).toBe('PLAYING');
    expect(started.frozenSeats).toEqual([
      expect.objectContaining({ seat: 'S', kind: 'HUMAN', principalId: 'p1' }),
      expect.objectContaining({ seat: 'E', kind: 'HUMAN', principalId: 'p2' }),
      expect.objectContaining({ seat: 'N', kind: 'AI' }),
      expect.objectContaining({ seat: 'W', kind: 'AI' }),
    ]);
    expect(service.control(roomId)).toEqual([
      expect.objectContaining({ seat: 'S', kind: 'HUMAN', connected: true }),
      expect.objectContaining({ seat: 'E', kind: 'HUMAN', connected: true }),
      expect.objectContaining({ seat: 'N', kind: 'AI' }),
      expect.objectContaining({ seat: 'W', kind: 'AI' }),
    ]);
    expect(service.matchRuntime(roomId)?.matchId).toBe(started.matchId);
  });

  it('resolves seat strategy bindings through the configured server resolver', async () => {
    const fallback = { packageId: 'fallback', version: '1.0.0' };
    const northAi = { packageId: 'north-ai', version: '1.0.0' };
    const defaultAi = { packageId: 'default-ai', version: '1.0.0' };
    const seen: unknown[] = [];
    const service = new RoomService({
      now: () => 1_000,
      resolveStrategy: (ref) => {
        seen.push(ref);
        return undefined;
      },
    });

    const created = snapshotOf(
      await service.handle(
        'p1',
        request(
          'CreateRoom',
          { roomCode: 'ABC123', displayName: 'Owner', config: { defaultAiBinding: defaultAi } },
          'create-resolve',
        ),
      ),
    );
    const roomId = created.roomId;
    await service.handle(
      'p1',
      request('ConfigureSeat', { roomId, seat: 'S', fallbackAiBinding: fallback }, 'seat-s'),
    );
    await service.handle(
      'p1',
      request('ConfigureSeat', { roomId, seat: 'N', kind: 'AI', aiBinding: northAi }, 'seat-n'),
    );
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
    await service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'take-p2'));
    await service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
    await service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));
    const started = snapshotOf(
      await service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-resolve')),
    );

    expect(started.phase).toBe('PLAYING');
    expect(seen).toEqual([fallback, undefined, northAi, defaultAi]);
    expect(service.matchRuntime(roomId)?.humanSeats).toEqual(['S', 'E']);
  });

  it('returns the cached response for a repeated request id without re-applying it', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      ),
    );
    const roomId = created.roomId;
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
    await service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'seat-p2'));
    await service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
    await service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));

    const first = snapshotOf(
      await service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-1')),
    );
    const eventCount = first.eventSeq;
    const second = snapshotOf(
      await service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-1')),
    );
    expect(second).toEqual(first);
    expect(service.room(roomId).eventSeq).toBe(eventCount);
  });

  it('scopes idempotency per principal so equal request ids do not collide', async () => {
    const service = new RoomService({ now: () => 1_000 });
    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      ),
    );
    const roomId = created.roomId;
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-1'));
    await service.handle('p3', request('JoinRoom', { roomId, displayName: 'Player 3' }, 'join-1'));

    const members = service.room(roomId).members.map((member) => member.principalId);
    expect(members).toEqual(expect.arrayContaining(['p1', 'p2', 'p3']));
  });

  it('rejects stale expected state versions and non-owner start', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      ),
    );
    const roomId = created.roomId;
    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p1',
          request('SetReady', { roomId, ready: true }, 'ready-stale', created.stateVersion + 10),
        ),
      'STALE_STATE',
    );
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
    await expect(
      service.handle('p2', request('StartMatch', { roomId }, 'start-p2')),
    ).rejects.toThrow(RoomError);
  });

  it('transfers ownership explicitly through the protocol', async () => {
    const service = new RoomService({ now: () => 1_000 });
    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      ),
    );
    const roomId = created.roomId;
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));

    await expect(
      service.handle(
        'p2',
        request('TransferOwner', { roomId, targetPrincipalId: 'p1' }, 'transfer-p2'),
      ),
    ).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });

    const transferred = snapshotOf(
      await service.handle(
        'p1',
        request('TransferOwner', { roomId, targetPrincipalId: 'p2' }, 'transfer-p1'),
      ),
    );
    expect(transferred.ownerId).toBe('p2');
    expect(
      service.roomEvents(roomId).find((event) => event.type === 'OWNER_CHANGED'),
    ).toMatchObject({
      payload: expect.objectContaining({ reason: 'EXPLICIT', ownerId: 'p2' }),
    });

    await expect(
      service.handle(
        'p1',
        request('TransferOwner', { roomId, targetPrincipalId: 'p2' }, 'transfer-back'),
      ),
    ).rejects.toMatchObject({ code: 'OWNER_REQUIRED' });

    const returned = snapshotOf(
      await service.handle(
        'p2',
        request('TransferOwner', { roomId, targetPrincipalId: 'p1' }, 'transfer-return'),
      ),
    );
    expect(returned.ownerId).toBe('p1');
  });

  it('rejects observer mutations after the match starts', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = await createStartedRoom(service);

    await service.handle('o1', request('JoinRoom', { roomId, displayName: 'Observer' }, 'join-o1'));
    const observer = service.room(roomId).members.find((member) => member.principalId === 'o1');
    expect(observer?.role).toBe('OBSERVER');

    await expectProtocolErrorAsync(
      () => service.handle('o1', request('SetReady', { roomId, ready: true }, 'ready-o1')),
      'SPECTATOR_NOT_ALLOWED',
    );
    await expectProtocolErrorAsync(
      () => service.handle('o1', request('TakeSeat', { roomId, seat: 'N' }, 'seat-o1')),
      'SPECTATOR_NOT_ALLOWED',
    );
    await expect(
      service.handle('o1', request('Heartbeat', { roomId }, 'heartbeat-o1')),
    ).resolves.toMatchObject({ type: 'RoomSnapshot' });
  });
});

describe('RoomService command serialization', () => {
  it('coalesces a duplicate requestId that arrives while the first is in flight', async () => {
    const service = new RoomService({ now: () => 1_000 });
    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      ),
    );
    const roomId = created.roomId;
    const join = () =>
      service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-duplicate'));

    const [first, second] = await Promise.all([join(), join()]);

    expect(first).toEqual(second);
    expect(
      service.room(roomId).members.filter((member) => member.principalId === 'p2'),
    ).toHaveLength(1);
  });

  it('queues a tick behind an in-flight room command', async () => {
    let releaseStrategy!: () => void;
    const strategyGate = new Promise<void>((resolve) => {
      releaseStrategy = resolve;
    });
    let strategyRequested!: () => void;
    const requested = new Promise<void>((resolve) => {
      strategyRequested = resolve;
    });
    const service = new RoomService({
      now: () => 1_000,
      resolveStrategy: async () => {
        strategyRequested();
        await strategyGate;
        return createFallbackStrategySession();
      },
    });

    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-1'),
      ),
    );
    const roomId = created.roomId;
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-p2'));
    await service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'seat-p2'));
    await service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
    await service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));

    const start = service.handle(
      'p1',
      request('StartMatch', { roomId, seed: SEED }, 'start-queued'),
    );
    await requested;
    let tickFinished = false;
    const tick = service.tick(roomId).then(() => {
      tickFinished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(tickFinished).toBe(false);

    releaseStrategy();
    await start;
    await tick;
    expect(tickFinished).toBe(true);
  });
});

describe('RoomService control and lifecycle', () => {
  it('composes disconnect, AI takeover and reconnect through the service', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;
    if (matchId === null) throw new Error('Expected a match id');

    clock = 5_000;
    await service.disconnect('p2');
    expect(service.room(roomId).members.find((member) => member.principalId === 'p2')?.connected).toBe(
      false,
    );
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')).toMatchObject({
      kind: 'HUMAN',
      connected: false,
    });

    clock = 8_000;
    await service.tick(roomId);
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')?.kind).toBe('HOSTED_AI');

    clock = 9_000;
    await service.handle('p2', request('Reconnect', { roomId }, 'reconnect-p2'));
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')).toMatchObject({
      kind: 'HUMAN',
      connected: true,
    });

    const controlEvents = service
      .roomPublicEvents(roomId)
      .filter((event) =>
        [
          'PLAYER_DISCONNECTED',
          'PLAYER_RECONNECTED',
          'AI_TAKEOVER_STARTED',
          'AI_TAKEOVER_ENDED',
          'CONTROL_CHANGED',
        ].includes(event.type),
      );
    expect(controlEvents.map((event) => event.type)).toEqual([
      'PLAYER_DISCONNECTED',
      'AI_TAKEOVER_STARTED',
      'CONTROL_CHANGED',
      'PLAYER_RECONNECTED',
      'AI_TAKEOVER_ENDED',
      'CONTROL_CHANGED',
    ]);
    expect(controlEvents[0]).toMatchObject({
      seat: 'E',
      payload: { reason: 'DISCONNECTED' },
    });
    expect(controlEvents[1]).toMatchObject({
      seat: 'E',
      payload: { matchId, permanent: false, principalId: 'p2' },
    });
    expect(controlEvents[2]).toMatchObject({
      seat: 'E',
      payload: { from: 'HUMAN', to: 'HOSTED_AI', reason: 'TAKEOVER_DELAY_ELAPSED' },
    });
    expect(controlEvents[4]).toMatchObject({
      seat: 'E',
      payload: { matchId, permanent: false },
    });
    expect(controlEvents[5]).toMatchObject({
      seat: 'E',
      payload: { from: 'HOSTED_AI', to: 'HUMAN', reason: 'PLAYER_RECONNECTED' },
    });
    expect(service.verifyRoomEvents(roomId)).toEqual({
      valid: true,
      brokenAt: null,
      reason: 'OK',
    });
  });

  it('rejects reconnect after the window expires and keeps the seat on permanent AI', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;

    clock = 5_000;
    await service.disconnect('p2');
    clock = 65_000;
    await service.tick(roomId);
    expect(service.control(roomId)?.find((seat) => seat.seat === 'E')?.kind).toBe('PERMANENT_AI');

    const publicEvents = service.roomPublicEvents(roomId);
    expect(publicEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'AI_TAKEOVER_STARTED',
          seat: 'E',
          payload: expect.objectContaining({ permanent: true, principalId: 'p2', matchId }),
        }),
        expect.objectContaining({
          type: 'PLAYER_LEFT',
          seat: 'E',
          payload: expect.objectContaining({
            permanent: true,
            reason: 'RECONNECT_WINDOW_EXPIRED',
          }),
        }),
        expect.objectContaining({
          type: 'CONTROL_CHANGED',
          seat: 'E',
          payload: expect.objectContaining({
            from: 'HOSTED_AI',
            to: 'PERMANENT_AI',
            reason: 'RECONNECT_WINDOW_EXPIRED',
          }),
        }),
      ]),
    );
    expect(service.room(roomId).members.some((member) => member.principalId === 'p2')).toBe(false);
    expect(service.room(roomId).seats.find((seat) => seat.seat === 'E')).toMatchObject({
      kind: 'AI',
      occupantId: null,
    });

    const versionBeforeReconnect = service.room(roomId).stateVersion;
    try {
      await service.handle('p2', request('Reconnect', { roomId }, 'reconnect-p2'));
      throw new Error('Expected reconnect to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(ControlError);
      expect((error as ControlError).code).toBe('CONTROL_PERMANENT_AI');
    }
    expect(service.room(roomId).stateVersion).toBe(versionBeforeReconnect);
    expect(service.verifyRoomEvents(roomId).valid).toBe(true);

    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'rejoin-p2'));
    expect(service.room(roomId).members.find((member) => member.principalId === 'p2')?.role).toBe(
      'OBSERVER',
    );
    expect(service.matchView(roomId, 'p2').view.hand).toBeNull();
  });

  it('finishes a match and returns to the lobby with control state cleared', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = await createStartedRoom(service);

    const ended = snapshotOf(
      await service.handle(
        'p1',
        request('FinishMatch', { roomId, result: { winner: 'A' } }, 'finish-1'),
      ),
    );
    expect(ended.phase).toBe('ENDED');

    const lobby = snapshotOf(
      await service.handle('p1', request('ReturnToLobby', { roomId }, 'return-1')),
    );
    expect(lobby.phase).toBe('LOBBY');
    expect(lobby.frozenSeats).toBeNull();
    expect(service.control(roomId)).toBeNull();
    expect(service.matchRuntime(roomId)).toBeNull();
  });

  it('attaches a runtime and routes lighting and card actions per seat', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;
    if (matchId === null) throw new Error('Expected a match id');

    const south = service.matchView(roomId, 'p1').view;
    const east = service.matchView(roomId, 'p2').view;
    expect(south.hand).toHaveLength(13);
    expect(east.hand).toHaveLength(13);
    expect(south.hand).not.toEqual(east.hand);
    expect(service.matchRuntime(roomId)?.humanSeats).toEqual(['S', 'E']);

    const southLighting = matchViewOf(
      await service.handle(
        'p1',
        actionRequest(roomId, matchId, 'S', 'light-s', { kind: 'LIGHTING', cards: [] }, 'light-s'),
      ),
    );
    expect(southLighting.phase).toBe('LIGHTING');

    const eastLighting = matchViewOf(
      await service.handle(
        'p2',
        actionRequest(roomId, matchId, 'E', 'light-e', { kind: 'LIGHTING', cards: [] }, 'light-e'),
      ),
    );
    expect(eastLighting.phase).toBe('PLAYING');
    expect(['S', 'E']).toContain(eastLighting.turnSeat);

    const turnSeat = eastLighting.turnSeat;
    const turnPrincipal = turnSeat === 'S' ? 'p1' : 'p2';
    const turnView = service.matchView(roomId, turnPrincipal).view;
    if (turnView.hand === null) throw new Error('Seat view must include a hand');
    const legal = getLegalCards(
      turnView.hand,
      turnView.currentTrick,
      turnView.litCards.map(({ card }) => card),
      turnView.firstLedSuitStatus,
    );
    expect(legal.length).toBeGreaterThan(0);

    const played = matchViewOf(
      await service.handle(
        turnPrincipal,
        actionRequest(
          roomId,
          matchId,
          turnSeat,
          'play-1',
          { kind: 'PLAY_CARD', card: legal[0] },
          'play-1',
        ),
      ),
    );
    expect(played.phase).toBe('PLAYING');
    expect(played.playedCards.length).toBeGreaterThanOrEqual(1);
    expect(played.turnSeat === 'S' || played.turnSeat === 'E').toBe(true);
  });

  it('advances stateVersion for match actions and rejects stale action versions', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;
    if (matchId === null) throw new Error('Expected a match id');

    const before = service.room(roomId);
    await service.handle(
      'p1',
      actionRequest(roomId, matchId, 'S', 'light-s', { kind: 'LIGHTING', cards: [] }, 'light-s'),
    );

    const after = service.room(roomId);
    expect(after.stateVersion).toBe(before.stateVersion + 1);
    expect(after.eventSeq).toBe(before.eventSeq + 1);
    expect(service.roomEvents(roomId).at(-1)).toMatchObject({
      type: 'MATCH_ACTION',
      stateVersion: after.stateVersion,
      seat: 'S',
      visibility: 'PUBLIC',
      payload: expect.objectContaining({ action: 'LIGHTING', matchId }),
    });
    expect(service.roomPublicEvents(roomId).at(-1)).toMatchObject({
      type: 'MATCH_ACTION',
      publicSeq: service.roomPublicEvents(roomId).length,
    });
    expect(service.verifyRoomEvents(roomId)).toEqual({
      valid: true,
      brokenAt: null,
      reason: 'OK',
    });

    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p2',
          actionRequest(
            roomId,
            matchId,
            'E',
            'light-e-stale',
            { kind: 'LIGHTING', cards: [] },
            'light-e-stale',
            before.stateVersion,
          ),
        ),
      'STALE_STATE',
    );
    expect(service.room(roomId).stateVersion).toBe(after.stateVersion);
  });

  it('auto-plays on tick after the action deadline and exposes the deadline', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;
    if (matchId === null) throw new Error('Expected a match id');

    await service.handle(
      'p1',
      actionRequest(roomId, matchId, 'S', 'light-s', { kind: 'LIGHTING', cards: [] }, 'light-s'),
    );
    const eastView = matchViewOf(
      await service.handle(
        'p2',
        actionRequest(roomId, matchId, 'E', 'light-e', { kind: 'LIGHTING', cards: [] }, 'light-e'),
      ),
    );
    expect(eastView.phase).toBe('PLAYING');

    const runtime = service.matchRuntime(roomId);
    if (!runtime) throw new Error('Expected a runtime');
    const seat = runtime.state.turnSeat;
    expect(runtime.humanSeats).toContain(seat);
    const decision = service.control(roomId)?.find((entry) => entry.seat === seat)?.currentDecision;
    expect(decision?.actionDeadline).toBe(21_000);
    const viewer = seat === 'S' ? 'p1' : 'p2';
    expect(service.matchView(roomId, viewer).view).toMatchObject({
      decisionId: decision?.decisionId,
      actionDeadline: decision?.actionDeadline,
    });

    clock = decision!.actionDeadline;
    await service.tick(roomId);

    expect(runtime.state.playedCards.length).toBeGreaterThan(0);
    expect(runtime.controlEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'TIMEOUT_AUTO_PLAY',
          seat,
          payload: expect.objectContaining({ decisionId: decision!.decisionId }),
        }),
      ]),
    );

    const tickEvent = service
      .roomEvents(roomId)
      .filter((event) => event.type === 'MATCH_TICK')
      .at(-1);
    expect(tickEvent).toMatchObject({
      visibility: 'AUDIT_ONLY',
      payload: expect.objectContaining({ matchId }),
    });
    expect(service.roomPublicEvents(roomId).some((event) => event.type === 'MATCH_TICK')).toBe(
      false,
    );
    const timeoutEvent = service
      .roomPublicEvents(roomId)
      .filter((event) => event.type === 'TIMEOUT_AUTO_PLAY')
      .at(-1);
    expect(timeoutEvent).toMatchObject({
      seat,
      visibility: 'PUBLIC',
      payload: expect.objectContaining({
        matchId,
        decisionId: decision!.decisionId,
        controlSeq: expect.any(Number),
      }),
    });
    expect(service.verifyRoomEvents(roomId)).toEqual({
      valid: true,
      brokenAt: null,
      reason: 'OK',
    });
  });

  it('rejects wrong-seat and observer actions through the runtime', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;
    if (matchId === null) throw new Error('Expected a match id');

    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p1',
          actionRequest(roomId, matchId, 'E', 'wrong-seat', { kind: 'LIGHTING', cards: [] }, 'wrong-seat'),
        ),
      'FORBIDDEN',
    );

    await service.handle('o1', request('JoinRoom', { roomId, displayName: 'Observer' }, 'join-o1'));
    expect(service.matchView(roomId, 'o1').view.hand).toBeNull();
    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'o1',
          actionRequest(roomId, matchId, 'S', 'obs-action', { kind: 'LIGHTING', cards: [] }, 'obs-action'),
        ),
      'SPECTATOR_NOT_ALLOWED',
    );
  });

  it('advances the match for the owner and rejects non-owner advancement', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = await createStartedRoom(service);

    await expectProtocolErrorAsync(
      () => service.handle('p2', request('AdvanceMatch', { roomId }, 'advance-p2')),
      'FORBIDDEN',
    );
    const advanced = await service.handle('p1', request('AdvanceMatch', { roomId }, 'advance-p1'));
    expect(advanced.type).toBe('MatchView');
  });

  it('rejects disconnect notifications from principals outside any room', async () => {
    const service = new RoomService({ now: () => 1_000 });
    await expectProtocolErrorAsync(() => service.disconnect('ghost'), 'FORBIDDEN');
  });
});

describe('RoomService recovery', () => {
  it('exports and restores a playing room with its runtime and event history', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId, started } = await createStartedRoom(service);
    const matchId = started.matchId;
    if (matchId === null) throw new Error('Expected a match id');

    await service.handle(
      'p1',
      actionRequest(roomId, matchId, 'S', 'light-s', { kind: 'LIGHTING', cards: [] }, 'light-s'),
    );
    await service.handle(
      'p2',
      actionRequest(roomId, matchId, 'E', 'light-e', { kind: 'LIGHTING', cards: [] }, 'light-e'),
    );
    await service.tick(roomId);

    const runtime = service.matchRuntime(roomId);
    if (!runtime) throw new Error('Expected a runtime');
    const turnSeat = runtime.state.turnSeat;
    if (turnSeat !== 'S' && turnSeat !== 'E') throw new Error('Expected a human turn');
    const principal = turnSeat === 'S' ? 'p1' : 'p2';
    const turnView = service.matchView(roomId, principal).view;
    if (turnView.hand === null) throw new Error('Expected a seat hand');
    const [card] = getLegalCards(
      turnView.hand,
      turnView.currentTrick,
      turnView.litCards.map((entry) => entry.card),
      turnView.firstLedSuitStatus,
    );
    if (card === undefined) throw new Error('Expected a legal card');

    const before = service.room(roomId);
    const beforeEvents = service.roomEvents(roomId);
    const beforePublicEvents = service.roomPublicEvents(roomId);
    const beforeView = service.matchView(roomId, principal).view;
    const exported = service.exportRoom(roomId);

    const restoredService = new RoomService({ now: () => clock });
    const restored = await restoredService.restoreRoom(exported);

    expect(restored).toEqual(before);
    expect(restoredService.roomEvents(roomId)).toEqual(beforeEvents);
    expect(restoredService.roomPublicEvents(roomId)).toEqual(beforePublicEvents);
    expect(restoredService.matchView(roomId, principal).view).toEqual(beforeView);
    expect(restoredService.matchRuntime(roomId)?.matchId).toBe(matchId);
    expect(restoredService.verifyRoomEvents(roomId)).toEqual({
      valid: true,
      brokenAt: null,
      reason: 'OK',
    });

    const action = { kind: 'PLAY_CARD', card };
    await expect(
      restoredService.handle(
        principal,
        actionRequest(roomId, matchId, turnSeat, 'restored-play', action, 'restored-play'),
      ),
    ).resolves.toMatchObject({ type: 'MatchView' });
    await service.handle(
      principal,
      actionRequest(roomId, matchId, turnSeat, 'original-play', action, 'original-play'),
    );
    expect(restoredService.matchRuntime(roomId)?.state).toEqual(
      service.matchRuntime(roomId)?.state,
    );
  });

  it('rejects tampered, duplicate and runtime-less recovery snapshots', async () => {
    let clock = 1_000;
    const service = new RoomService({ now: () => clock });
    const { roomId } = await createStartedRoom(service);
    const exported = service.exportRoom(roomId);

    const tampered = structuredClone(exported);
    (tampered.room.room as { stateVersion: number }).stateVersion += 1;
    await expectProtocolErrorAsync(
      () => new RoomService({ now: () => clock }).restoreRoom(tampered),
      'INVALID_MESSAGE',
    );

    await expectProtocolErrorAsync(() => service.restoreRoom(exported), 'INVALID_MESSAGE');

    const withoutRuntime = structuredClone(exported);
    (withoutRuntime as { runtime: null }).runtime = null;
    await expectProtocolErrorAsync(
      () => new RoomService({ now: () => clock }).restoreRoom(rehash(withoutRuntime)),
      'INVALID_MESSAGE',
    );

    const foreignLedger = structuredClone(exported);
    (foreignLedger as { requests: unknown }).requests = [
      {
        requestId: 'foreign-request',
        scope: 'room:other-room:p1',
        result: { type: 'Error', code: 'FORBIDDEN', message: 'foreign' },
        recordedAt: clock,
      },
    ];
    await expectProtocolErrorAsync(
      () => new RoomService({ now: () => clock }).restoreRoom(rehash(foreignLedger)),
      'INVALID_MESSAGE',
    );

    const legacy = structuredClone(exported);
    delete (legacy as { requests?: unknown }).requests;
    delete (legacy as { createScope?: unknown }).createScope;
    await expect(
      new RoomService({ now: () => clock }).restoreRoom(rehash(legacy)),
    ).resolves.toEqual(exported.room.room);
  });

  it('loads persisted rooms and writes later changes through', async () => {
    let clock = 1_000;
    const store = new MemoryRoomRecoveryStore();
    const service = new RoomService({ now: () => clock, recoveryStore: store });
    const { roomId } = await createStartedRoom(service);

    expect(store.size).toBe(1);
    const exported = service.exportRoom(roomId);
    expect((await store.loadAll())[0]).toEqual(exported);

    const restarted = new RoomService({ now: () => clock, recoveryStore: store });
    expect(await restarted.loadPersistedRooms()).toBe(1);
    expect(restarted.room(roomId)).toEqual(service.room(roomId));

    await restarted.handle('p2', request('LeaveRoom', { roomId }, 'leave-after-restart'));
    const persisted = (await store.loadAll())[0];
    if (!persisted) throw new Error('Expected a persisted snapshot');
    expect(persisted.room.room.stateVersion).toBe(restarted.room(roomId).stateVersion);
    expect(persisted.room.room.stateVersion).toBeGreaterThan(exported.room.room.stateVersion);

    const again = new RoomService({ now: () => clock, recoveryStore: store });
    expect(await again.loadPersistedRooms()).toBe(1);
    expect(again.room(roomId)).toEqual(restarted.room(roomId));
  });

  it('replays idempotent results after a restart instead of re-applying commands', async () => {
    const clock = 1_000;
    const store = new MemoryRoomRecoveryStore();
    const service = new RoomService({ now: () => clock, recoveryStore: store });

    const createRequest = request(
      'CreateRoom',
      { roomCode: 'ABC123', displayName: 'Owner' },
      'create-1',
    );
    const created = await service.handle('p1', createRequest);
    const roomId = snapshotOf(created).roomId;
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-1'));
    const seated = await service.handle(
      'p2',
      request('TakeSeat', { roomId, seat: 'E' }, 'take-1'),
    );
    expect(snapshotOf(seated).seats.find((seat) => seat.seat === 'E')?.kind).toBe('HUMAN');
    const versionAfterSeat = service.room(roomId).stateVersion;

    const restarted = new RoomService({ now: () => clock, recoveryStore: store });
    expect(await restarted.loadPersistedRooms()).toBe(1);

    expect(await restarted.handle('p1', createRequest)).toEqual(created);
    expect(restarted.roomCount).toBe(1);

    expect(
      await restarted.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'take-1')),
    ).toEqual(seated);
    expect(restarted.room(roomId).stateVersion).toBe(versionAfterSeat);

    const ready = await restarted.handle(
      'p2',
      request('SetReady', { roomId, ready: true }, 'ready-after-restart'),
    );
    expect(snapshotOf(ready).seats.find((seat) => seat.seat === 'E')?.ready).toBe(true);
    expect(restarted.room(roomId).stateVersion).toBeGreaterThan(versionAfterSeat);
  });

  it('persists a room closed by the empty TTL and rejects further joins', async () => {
    let clock = 1_000;
    const store = new MemoryRoomRecoveryStore();
    const service = new RoomService({ now: () => clock, recoveryStore: store });
    const created = snapshotOf(
      await service.handle(
        'p1',
        request(
          'CreateRoom',
          { roomCode: 'ABC123', displayName: 'Owner', config: { roomEmptyTtlSeconds: 60 } },
          'create-1',
        ),
      ),
    );
    const roomId = created.roomId;

    await service.disconnect('p1');
    clock = 61_000;
    await service.tick(roomId);
    expect(service.room(roomId).phase).toBe('CLOSED');

    const persisted = (await store.loadAll())[0];
    expect(persisted?.room.room.phase).toBe('CLOSED');

    const restarted = new RoomService({ now: () => clock, recoveryStore: store });
    expect(await restarted.loadPersistedRooms()).toBe(1);
    expect(restarted.room(roomId).phase).toBe('CLOSED');
    await expect(
      restarted.handle(
        'p2',
        request('JoinRoom', { roomId, displayName: 'Player 2' }, 'join-after-close'),
      ),
    ).rejects.toMatchObject({ code: 'ROOM_CLOSED' });
  });
});
