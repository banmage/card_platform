import { describe, expect, it } from 'vitest';
import {
  createFallbackStrategySession,
  getLegalCards,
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

async function runToEnd(runtime: MatchRuntime): Promise<MatchGameState> {
  let guard = 0;
  while (runtime.state.phase !== 'MATCH_END') {
    if (guard++ > 4_000) throw new Error('runtime match did not terminate');
    const state = runtime.state;
    if (state.phase === 'LIGHTING') {
      for (const seat of runtime.humanSeats) {
        const submitted = state.lightingStatus.find((entry) => entry.seat === seat)?.submitted;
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
    runtime.tick(4_000);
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
    runtime.tick(61_000);
    expect(runtime.controlSnapshot.find((seat) => seat.seat === 'E')?.kind).toBe('PERMANENT_AI');
    const hand = runtime.viewForSeat('E').hand;
    await expect(runtime.playCard('p-e', hand![0]!)).rejects.toThrow(/permanently controlled/);
    expect(() => runtime.markConnected('p-e', 62_000)).toThrow(/permanently controlled/);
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
    runtime.tick(4_000);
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
    expect(runtime.state.deals).toHaveLength(5);
  });
});
