import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  createFallbackStrategySession,
  getLegalCards,
  type CardCode,
  type PlayDecisionContext,
  type StrategySession,
} from '@card-platform/pig-domain';
import {
  MatchRuntime,
  PROTOCOL_VERSION,
  ProtocolError,
  RoomService,
  parseClientRequest,
  type ClientRequest,
  type ProtocolErrorCode,
  type RuntimeSeat,
} from '../src';

const SEED = '0'.repeat(63) + '1';
const LIGHTABLE = new Set<CardCode>([PIG, SHEEP, TRANSFORMER, HEART_A]);

function strategy(id: string, options: { lastLegal?: boolean } = {}): StrategySession {
  return {
    strategyId: id,
    strategyVersion: '1.0.0',
    configurationHash: `hash-${id}`,
    chooseLighting: (hand) => {
      const card = hand.find((candidate) => LIGHTABLE.has(candidate));
      return { cards: card ? [card] : [], reasons: [`${id}: lighting`] };
    },
    choosePlay: (context: PlayDecisionContext) => {
      const card = options.lastLegal
        ? context.legalCards[context.legalCards.length - 1]
        : context.legalCards[0];
      if (!card) throw new Error('No legal card');
      return { card, reason: `${id}: play` };
    },
  };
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

function snapshotOf(message: Awaited<ReturnType<RoomService['handle']>>) {
  if (message.type !== 'RoomSnapshot') throw new Error(`Expected RoomSnapshot, got ${message.type}`);
  return message.room;
}

function runtimeSeats(): RuntimeSeat[] {
  return [
    {
      seat: 'S',
      kind: 'HUMAN',
      principalId: 'p-s',
      strategy: strategy('fallback-s'),
      recommendationStrategy: strategy('rec-s', { lastLegal: true }),
    },
    { seat: 'E', kind: 'HUMAN', principalId: 'p-e', strategy: createFallbackStrategySession() },
    { seat: 'N', kind: 'AI', principalId: null, strategy: strategy('ai-n') },
    { seat: 'W', kind: 'AI', principalId: null, strategy: strategy('ai-w') },
  ];
}

describe('recommendation protocol', () => {
  it('parses a request bound to a decision', () => {
    const parsed = parseClientRequest({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 'rec-1',
      type: 'RequestRecommendation',
      payload: { roomId: 'room-1', matchId: 'match-1', decisionId: 'play:1:1:2:3:S' },
    });
    expect(parsed).toEqual({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 'rec-1',
      type: 'RequestRecommendation',
      payload: {
        roomId: 'room-1',
        matchId: 'match-1',
        decisionId: 'play:1:1:2:3:S',
      },
    });
    expectProtocolError(
      () =>
        parseClientRequest({
          protocolVersion: PROTOCOL_VERSION,
          requestId: 'rec-2',
          type: 'RequestRecommendation',
          payload: { roomId: 'room-1', decisionId: '' },
        }),
      'INVALID_MESSAGE',
    );
  });
});

describe('MatchRuntime recommendations', () => {
  it('uses the seat recommendation binding and validates the open decision', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-rec-1',
      seats: runtimeSeats(),
      seed: SEED,
      dealLimit: 1,
      now: () => 1_000,
    });

    const southView = runtime.viewForSeat('S');
    expect(southView.decisionId).toBeTruthy();
    const recommendation = runtime.recommend('p-s', {
      decisionId: southView.decisionId ?? undefined,
      now: 1_000,
    });
    expect(recommendation.seat).toBe('S');
    expect(recommendation.action.kind).toBe('LIGHTING');
    expect(recommendation.strategy).toEqual({
      id: 'rec-s',
      version: '1.0.0',
      configurationHash: 'hash-rec-s',
    });
    if (recommendation.action.kind === 'LIGHTING') {
      for (const card of recommendation.action.cards) {
        expect(southView.hand).toContain(card);
        expect(LIGHTABLE.has(card)).toBe(true);
      }
    }

    // Recommendation stays disabled unless the seat has an explicit binding,
    // matching the frozen ConfigureSeat contract.
    expectProtocolError(() => runtime.recommend('p-e', { now: 1_000 }), 'FORBIDDEN');

    expectProtocolError(() => runtime.recommend('ghost'), 'FORBIDDEN');
    expectProtocolError(
      () => runtime.recommend('p-s', { decisionId: 'other-decision', now: 1_000 }),
      'INVALID_ACTION',
    );
    expectProtocolError(() => runtime.recommend('p-s', { now: 31_001 }), 'ACTION_EXPIRED');

    // Asking for a suggestion does not claim or settle the decision.
    runtime.submitLighting('p-s', []);
    expectProtocolError(() => runtime.recommend('p-s', { now: 1_000 }), 'INVALID_ACTION');
    runtime.submitLighting('p-e', []);
    expect(runtime.state.phase).toBe('PLAYING');
  });

  it('recommends a legal card without consuming the play decision', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-rec-2',
      seats: [
        {
          seat: 'S',
          kind: 'HUMAN',
          principalId: 'p-s',
          strategy: strategy('fallback-s'),
          recommendationStrategy: strategy('rec-s', { lastLegal: true }),
        },
        { seat: 'E', kind: 'AI', principalId: null, strategy: strategy('ai-e') },
        { seat: 'N', kind: 'AI', principalId: null, strategy: strategy('ai-n') },
        { seat: 'W', kind: 'AI', principalId: null, strategy: strategy('ai-w') },
      ],
      seed: SEED,
      dealLimit: 1,
      now: () => 1_000,
    });

    runtime.submitLighting('p-s', []);
    expect(runtime.state.phase).toBe('PLAYING');
    await runtime.advanceToHuman(400, 1_000);
    expect(runtime.state.turnSeat).toBe('S');

    const view = runtime.viewForSeat('S');
    const recommendation = runtime.recommend('p-s', {
      decisionId: view.decisionId ?? undefined,
      now: 1_000,
    });
    expect(recommendation.action.kind).toBe('PLAY_CARD');
    expect(recommendation.strategy.id).toBe('rec-s');
    if (recommendation.action.kind !== 'PLAY_CARD') throw new Error('Expected a play suggestion');

    const legal = getLegalCards(
      view.hand ?? [],
      runtime.state.currentTrick,
      runtime.state.litCards.map(({ card }) => card),
      runtime.state.firstLedSuitStatus,
    );
    expect(legal).toContain(recommendation.action.card);

    await runtime.playCard('p-s', recommendation.action.card, 1_000);
    expect(runtime.state.playedCards).toContainEqual(
      expect.objectContaining({ seat: 'S', card: recommendation.action.card }),
    );
  });
});

describe('RoomService recommendations', () => {
  it('returns an audited suggestion without leaking it to the public event stream', async () => {
    const recommendationRef = { packageId: 'rec.pkg', version: '1.0.0' };
    const fallbackRef = { packageId: 'fallback.pkg', version: '1.0.0' };
    const strategies = new Map<string, StrategySession>([
      ['rec.pkg', strategy('rec-s', { lastLegal: true })],
      ['fallback.pkg', strategy('fallback-s')],
    ]);
    const service = new RoomService({
      now: () => 1_000,
      resolveStrategy: (ref) => (ref ? strategies.get(ref.packageId) : undefined),
    });

    const created = snapshotOf(
      await service.handle(
        'p1',
        request('CreateRoom', { roomCode: 'ABC123', displayName: 'Owner' }, 'create-rec'),
      ),
    );
    const roomId = created.roomId;
    await service.handle(
      'p1',
      request(
        'ConfigureSeat',
        {
          roomId,
          seat: 'S',
          fallbackAiBinding: fallbackRef,
          recommendationBinding: recommendationRef,
        },
        'configure-s',
      ),
    );
    await service.handle('p2', request('JoinRoom', { roomId, displayName: 'P2' }, 'join-p2'));
    await service.handle('p2', request('TakeSeat', { roomId, seat: 'E' }, 'seat-p2'));
    await service.handle('p1', request('SetReady', { roomId, ready: true }, 'ready-p1'));
    await service.handle('p2', request('SetReady', { roomId, ready: true }, 'ready-p2'));
    const started = snapshotOf(
      await service.handle('p1', request('StartMatch', { roomId, seed: SEED }, 'start-rec')),
    );
    const matchId = started.matchId;
    if (!matchId) throw new Error('Expected a match id');

    const view = service.matchView(roomId, 'p1').view;
    expect(view.decisionId).toBeTruthy();
    const stateVersionBefore = service.room(roomId).stateVersion;
    const message = await service.handle(
      'p1',
      request(
        'RequestRecommendation',
        { roomId, matchId, decisionId: view.decisionId },
        'rec-1',
      ),
    );
    expect(message.type).toBe('Recommendation');
    if (message.type !== 'Recommendation') throw new Error('Expected Recommendation');
    expect(message.recommendation.action.kind).toBe('LIGHTING');
    expect(message.recommendation.strategy.id).toBe('rec-s');
    expect(message.recommendation.decisionId).toBe(view.decisionId);
    expect(message.stateVersion).toBeGreaterThan(stateVersionBefore);

    const events = service.roomEvents(roomId);
    const event = events[events.length - 1];
    expect(event?.type).toBe('RECOMMENDATION_ISSUED');
    expect(event?.visibility).toBe('AUDIT_ONLY');
    expect(event?.actorId).toBe('p1');
    expect(event?.seat).toBe('S');
    expect(event?.payload).toMatchObject({
      matchId,
      decisionId: view.decisionId,
      strategy: { id: 'rec-s' },
    });
    expect(
      service
        .roomPublicEvents(roomId)
        .some((publicEvent) => (publicEvent.type as string) === 'RECOMMENDATION_ISSUED'),
    ).toBe(false);

    const eventCount = events.length;
    const duplicate = await service.handle(
      'p1',
      request(
        'RequestRecommendation',
        { roomId, matchId, decisionId: view.decisionId },
        'rec-1',
      ),
    );
    expect(duplicate).toEqual(message);
    expect(service.roomEvents(roomId)).toHaveLength(eventCount);

    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p1',
          request('RequestRecommendation', { roomId, matchId: 'other-match' }, 'rec-bad-match'),
        ),
      'INVALID_ACTION',
    );

    // Recommendation is off for seats without an explicit binding.
    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p2',
          request('RequestRecommendation', { roomId, matchId }, 'rec-no-binding'),
        ),
      'FORBIDDEN',
    );

    await service.handle('p3', request('JoinAsObserver', { roomId, displayName: 'Obs' }, 'obs-p3'));
    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p3',
          request('RequestRecommendation', { roomId, matchId }, 'rec-obs'),
        ),
      'SPECTATOR_NOT_ALLOWED',
    );

    // The suggestion neither claimed nor settled the lighting decision.
    await service.handle(
      'p1',
      request(
        'ActionRequest',
        {
          roomId,
          matchId,
          seat: 'S',
          decisionPoint: view.decisionId,
          action: { kind: 'LIGHTING', cards: [] },
        },
        'light-s',
      ),
    );
    await expectProtocolErrorAsync(
      () =>
        service.handle(
          'p1',
          request('RequestRecommendation', { roomId, matchId }, 'rec-after-action'),
        ),
      'INVALID_ACTION',
    );
  });
});
