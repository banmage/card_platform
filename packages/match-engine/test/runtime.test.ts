import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  createFallbackStrategySession,
  getLegalCards,
  pickTimeoutCard,
  type CardCode,
  type MatchGameState,
  type Seat,
} from '@card-platform/pig-domain';
import { MatchRuntime, ProtocolError, type RuntimeSeat } from '../src';

const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

function seats(): RuntimeSeat[] {
  return [
    { seat: 'S', kind: 'HUMAN', principalId: 'p-s' },
    { seat: 'E', kind: 'HUMAN', principalId: 'p-e' },
    { seat: 'N', kind: 'AI', principalId: null, strategy: createFallbackStrategySession() },
    { seat: 'W', kind: 'AI', principalId: null, strategy: createFallbackStrategySession() },
  ];
}

function principalOf(seat: Seat): string {
  return `p-${seat.toLowerCase()}`;
}

function lightsHeldKeyCards() {
  const base = createFallbackStrategySession();
  return {
    ...base,
    chooseLighting(hand: readonly CardCode[]) {
      return {
        cards: [PIG, SHEEP, TRANSFORMER, HEART_A].filter((card) => hand.includes(card)),
        reasons: ['test: light every key card in hand'],
      };
    },
  };
}

async function runToEnd(runtime: MatchRuntime): Promise<MatchGameState> {
  let guard = 0;
  while (runtime.state.phase !== 'MATCH_END') {
    if (guard++ > 4_000) throw new Error('runtime match did not terminate');
    const state = runtime.state;
    if (state.phase === 'DEAL_END') {
      await runtime.advanceOne();
      continue;
    }
    if (state.phase === 'LIGHTING') {
      for (const seat of runtime.humanSeats) {
        const submitted = runtime
          .viewForSeat(seat)
          .lightingStatus.find((entry) => entry.seat === seat)?.submitted;
        if (!submitted) runtime.submitLighting(principalOf(seat), []);
      }
      continue;
    }
    if (state.currentTrick.length === 4) {
      await runtime.advanceOne();
      continue;
    }
    const seat = state.turnSeat;
    if (runtime.humanSeats.includes(seat)) {
      const view = runtime.viewForSeat(seat);
      if (view.hand === null) throw new Error('Seat view must contain a hand');
      const legal = getLegalCards(
        view.hand,
        state.currentTrick,
        state.litCards.map(({ card }) => card),
        state.firstLedSuitStatus,
      );
      await runtime.playCard(principalOf(seat), legal[0]!);
    } else {
      await runtime.advanceOne();
    }
  }
  return runtime.state;
}

describe('MatchRuntime multi-seat integration', () => {
  it('projects per-seat views and runs a two-human match to the end', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-1',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
    });

    expect(runtime.state.phase).toBe('LIGHTING');
    expect(runtime.humanSeats).toEqual(['S', 'E']);

    const south = runtime.viewForPrincipal('p-s');
    const east = runtime.viewForPrincipal('p-e');
    const observer = runtime.viewForObserver();
    expect(south.hand).toHaveLength(13);
    expect(east.hand).toHaveLength(13);
    expect(south.hand).not.toEqual(east.hand);
    expect(observer.hand).toBeNull();
    expect(() => runtime.viewForPrincipal('ghost')).toThrow(ProtocolError);

    runtime.submitLighting('p-s', []);
    expect(runtime.state.phase).toBe('LIGHTING');
    runtime.submitLighting('p-e', []);
    expect(runtime.state.phase).toBe('PLAYING');

    const final = await runToEnd(runtime);
    expect(final.phase).toBe('MATCH_END');
    expect(final.rounds).toHaveLength(5);
    expect(final.deals).toHaveLength(5);
  });

  it('makes every actively and automatically lit card public once lighting completes', async () => {
    const seatsWithLighting = seats().map((seat) =>
      seat.kind === 'AI' ? { ...seat, strategy: lightsHeldKeyCards() } : seat,
    );
    const runtime = await MatchRuntime.create({
      matchId: 'match-lighting-public',
      seats: seatsWithLighting,
      seed: SEED,
      dealLimit: 1,
    });

    expect(runtime.state.phase).toBe('LIGHTING');
    for (const view of [runtime.viewForPrincipal('p-s'), runtime.viewForObserver()]) {
      expect(view.litCards).toEqual([]);
      expect(view.lightingStatus.every((entry) => !entry.submitted && entry.count === 0)).toBe(
        true,
      );
    }

    runtime.submitLighting('p-s', []);
    expect(runtime.state.phase).toBe('LIGHTING');
    const beforeReveal = runtime.viewForPrincipal('p-e');
    expect(beforeReveal.litCards).toEqual([]);
    expect(
      beforeReveal.lightingStatus.every((entry) => !entry.submitted && entry.count === 0),
    ).toBe(true);

    runtime.submitLighting('p-e', []);
    expect(runtime.state.phase).toBe('PLAYING');

    const revealed = runtime.state.litCards;
    expect(revealed.some(({ seat, isAuto }) => seat !== 'S' && seat !== 'E' && !isAuto)).toBe(true);
    expect(revealed.some(({ isAuto }) => isAuto)).toBe(true);
    const publicStatus = runtime.state.lightingStatus;
    expect(publicStatus.every((entry) => entry.submitted)).toBe(true);
    expect(publicStatus.reduce((sum, entry) => sum + entry.count, 0)).toBe(
      revealed.filter(({ isAuto }) => !isAuto).length,
    );

    for (const view of [
      runtime.viewForPrincipal('p-s'),
      runtime.viewForPrincipal('p-e'),
      runtime.viewForObserver(),
    ]) {
      expect(view.litCards).toEqual(revealed);
      expect(view.lightingStatus).toEqual(publicStatus);
    }
  });

  it('rejects actions from the wrong principal, seat or phase', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-2',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
    });

    expect(() => runtime.submitLighting('ghost', [])).toThrow(ProtocolError);
    expect(() => runtime.submitLighting('p-n', [])).toThrow(ProtocolError);
    runtime.submitLighting('p-s', []);
    runtime.submitLighting('p-e', []);

    let guard = 0;
    while (runtime.state.turnSeat !== 'S' && runtime.state.turnSeat !== 'E') {
      if (guard++ > 100) throw new Error('did not reach a human turn');
      await runtime.advanceOne();
    }
    const wrongSeat = runtime.state.turnSeat === 'S' ? 'p-e' : 'p-s';
    const hand = runtime.viewForSeat(runtime.state.turnSeat === 'S' ? 'E' : 'S').hand;
    await expect(runtime.playCard(wrongSeat, hand![0]!)).rejects.toThrow(ProtocolError);
  });

  it('lets hosted AI take over a disconnected human and hands control back on reconnect', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-3',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => 1_000,
    });
    runtime.markDisconnected('p-e', 1_000);
    await runtime.tick(4_000);
    expect(runtime.controlSnapshot.find((seat) => seat.seat === 'E')?.kind).toBe('HOSTED_AI');

    runtime.submitLighting('p-s', []);
    await runtime.advanceOne(4_000);
    expect(runtime.state.phase).toBe('PLAYING');

    const hand = runtime.viewForSeat('E').hand;
    await expect(runtime.playCard('p-e', hand![0]!)).rejects.toThrow(/temporarily controlled/);

    runtime.markConnected('p-e', 5_000);
    expect(runtime.controlSnapshot.find((seat) => seat.seat === 'E')?.kind).toBe('HUMAN');
  });

  it('rejects actions after the reconnect window expires', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-4',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => 1_000,
    });
    runtime.markDisconnected('p-e', 1_000);
    await runtime.tick(61_000);
    expect(runtime.controlSnapshot.find((seat) => seat.seat === 'E')?.kind).toBe('PERMANENT_AI');
    const hand = runtime.viewForSeat('E').hand;
    await expect(runtime.playCard('p-e', hand![0]!)).rejects.toThrow(/permanently controlled/);
    expect(() => runtime.markConnected('p-e', 62_000)).toThrow(/permanently controlled/);
  });

  it('auto-plays the deterministic OPS-02 card when a human misses the deadline', async () => {
    let clock = 1_000;
    const runtime = await MatchRuntime.create({
      matchId: 'match-timeout',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => clock,
    });
    runtime.submitLighting('p-s', []);
    runtime.submitLighting('p-e', []);
    expect(runtime.state.phase).toBe('PLAYING');
    await runtime.advanceToHuman(400, clock);

    const state = runtime.state;
    const seat = state.turnSeat;
    const decision = runtime.controlSnapshot.find((entry) => entry.seat === seat)?.currentDecision;
    expect(decision?.settledBy).toBeNull();
    const hand = runtime.viewForSeat(seat).hand;
    if (hand === null) throw new Error('Seat view must include a hand');
    const legal = getLegalCards(
      hand,
      state.currentTrick,
      state.litCards.map(({ card }) => card),
      state.firstLedSuitStatus,
    );
    const expectedCard = pickTimeoutCard(legal);

    clock = decision!.actionDeadline;
    const before = runtime.state.playedCards.length;
    await runtime.tick(clock);

    const newPlays = runtime.state.playedCards.slice(before);
    expect(newPlays[0]).toMatchObject({ seat, card: expectedCard });
    expect(runtime.controlEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'TIMEOUT_AUTO_PLAY',
          seat,
          payload: expect.objectContaining({ decisionId: decision!.decisionId, card: expectedCard }),
        }),
      ]),
    );
  });

  it('auto-submits empty lighting when the lighting deadline expires', async () => {
    let clock = 1_000;
    const runtime = await MatchRuntime.create({
      matchId: 'match-light-timeout',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => clock,
    });
    const decision = runtime.controlSnapshot.find((entry) => entry.seat === 'S')?.currentDecision;
    expect(decision?.settledBy).toBeNull();

    clock = decision!.actionDeadline;
    await runtime.tick(clock);

    expect(
      runtime
        .viewForSeat('S')
        .lightingStatus.find((entry) => entry.seat === 'S')?.submitted,
    ).toBe(true);
    expect(runtime.controlEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'TIMEOUT_AUTO_PLAY',
          seat: 'S',
          payload: expect.objectContaining({ phase: 'LIGHTING', cards: [] }),
        }),
      ]),
    );
  });

  it('rejects a human action after its action deadline', async () => {
    let clock = 1_000;
    const runtime = await MatchRuntime.create({
      matchId: 'match-late',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => clock,
    });
    runtime.submitLighting('p-s', []);
    runtime.submitLighting('p-e', []);
    await runtime.advanceToHuman(400, clock);

    const seat = runtime.state.turnSeat;
    const decision = runtime.controlSnapshot.find((entry) => entry.seat === seat)?.currentDecision;
    expect(decision).not.toBeNull();
    const hand = runtime.viewForSeat(seat).hand;
    if (hand === null) throw new Error('Seat view must include a hand');

    await expect(
      runtime.playCard(principalOf(seat), hand[0]!, decision!.actionDeadline + 1),
    ).rejects.toMatchObject({ code: 'ACTION_EXPIRED' });
  });

  it('applies the timeout action before AI takeover at the same instant', async () => {
    let clock = 1_000;
    const runtime = await MatchRuntime.create({
      matchId: 'match-priority',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      playTimeoutMs: 2_000,
      controlConfig: { takeoverAiDelayMs: 2_000, reconnectWindowMs: 60_000 },
      now: () => clock,
    });
    runtime.submitLighting('p-s', []);
    runtime.submitLighting('p-e', []);
    await runtime.advanceToHuman(400, clock);

    const seat = runtime.state.turnSeat;
    const decision = runtime.controlSnapshot.find((entry) => entry.seat === seat)?.currentDecision;
    expect(decision?.actionDeadline).toBe(3_000);
    runtime.markDisconnected(principalOf(seat), clock);

    clock = decision!.actionDeadline;
    await runtime.tick(clock);

    const events = runtime.controlEvents;
    const timeoutIndex = events.findIndex(
      (event) => event.type === 'TIMEOUT_AUTO_PLAY' && event.seat === seat,
    );
    const takeoverIndex = events.findIndex(
      (event) => event.type === 'AI_TAKEOVER_STARTED' && event.seat === seat,
    );
    expect(timeoutIndex).toBeGreaterThanOrEqual(0);
    expect(takeoverIndex).toBeGreaterThan(timeoutIndex);
  });

  it('pauses AI scheduling when every human seat is disconnected', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-5',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => 1_000,
    });
    runtime.markDisconnected('p-s', 1_000);
    runtime.markDisconnected('p-e', 1_000);
    await runtime.tick(4_000);
    expect(runtime.aiSchedulingPaused).toBe(true);
    expect(await runtime.advanceOne(4_000)).toBe(false);

    runtime.markConnected('p-s', 5_000);
    expect(runtime.aiSchedulingPaused).toBe(false);
  });

  it('runs a four-AI match through the runtime for simulation', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-6',
      seats: [
        { seat: 'S', kind: 'AI', principalId: null },
        { seat: 'E', kind: 'AI', principalId: null },
        { seat: 'N', kind: 'AI', principalId: null },
        { seat: 'W', kind: 'AI', principalId: null },
      ],
      seed: SEED,
      dealLimit: 1,
    });
    expect(runtime.humanSeats).toEqual([]);
    await runtime.advanceToHuman();
    expect(runtime.state.phase).toBe('MATCH_END');
    expect(runtime.state.rounds).toHaveLength(5);
    expect(runtime.state.deals).toHaveLength(5);
  });

  it('restores a runtime snapshot and continues from the same decision point', async () => {
    const clock = 1_000;
    const original = await MatchRuntime.create({
      matchId: 'match-7',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => clock,
    });
    original.submitLighting('p-s', [], clock);
    original.submitLighting('p-e', [], clock);
    await original.advanceToHuman(400, clock);

    const snapshot = original.exportSnapshot();
    const restored = MatchRuntime.restore(snapshot, { seats: seats(), now: () => clock });

    expect(restored.state).toEqual(original.state);
    expect(restored.controlSnapshot).toEqual(original.controlSnapshot);
    expect(restored.controlEvents).toEqual(original.controlEvents);
    expect(restored.stateRevision).toBe(original.stateRevision);
    expect(restored.seatForPrincipal('p-s')).toBe('S');

    const turnSeat = original.state.turnSeat;
    const principal = principalOf(turnSeat);
    const view = original.viewForSeat(turnSeat);
    if (view.hand === null) throw new Error('Expected a seat hand');
    const [card] = getLegalCards(
      view.hand,
      view.currentTrick,
      view.litCards.map((entry) => entry.card),
      view.firstLedSuitStatus,
    );
    if (card === undefined) throw new Error('Expected a legal card');

    await original.playCard(principal, card, clock);
    await restored.playCard(principal, card, clock);

    expect(restored.state).toEqual(original.state);
    expect(restored.stateRevision).toBe(original.stateRevision);
  });

  it('rejects tampered or mismatched runtime snapshots', async () => {
    const runtime = await MatchRuntime.create({
      matchId: 'match-8',
      seats: seats(),
      seed: SEED,
      dealLimit: 1,
      now: () => 1_000,
    });
    const snapshot = runtime.exportSnapshot();

    const tampered = structuredClone(snapshot);
    (tampered as { revision: number }).revision += 1;
    expect(() => MatchRuntime.restore(tampered, { seats: seats() })).toThrow(/hash/i);

    const mismatched = seats().map((seat) =>
      seat.seat === 'S' ? { ...seat, principalId: 'someone-else' } : seat,
    );
    expect(() => MatchRuntime.restore(snapshot, { seats: mismatched })).toThrow(
      /Principal binding mismatch/,
    );
  });
});
