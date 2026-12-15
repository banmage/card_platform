import { describe, expect, it } from 'vitest';
import { MatchController, encodeCard, type CardCode, type Seat } from '@card-platform/pig-domain';
import { assertNoPrivateMatchFields, projectMatchView } from '../src';

const SEED = '0'.repeat(63) + '1';

async function lightingState() {
  return MatchController.create({ mode: 'HUMAN_SOUTH', seed: SEED });
}

describe('projectMatchView information isolation', () => {
  it('only gives the viewer seat its own hand', async () => {
    const controller = await lightingState();
    const hands: Record<Seat, readonly CardCode[]> = {
      S: controller.state.hand,
      E: [encodeCard('♠', 2)],
      N: [encodeCard('♠', 3)],
      W: [encodeCard('♠', 4)],
    };
    const state = controller.state;

    const south = projectMatchView({ state, hands }, { kind: 'SEAT', seat: 'S' });
    const east = projectMatchView({ state, hands }, { kind: 'SEAT', seat: 'E' });
    const observer = projectMatchView({ state, hands }, { kind: 'OBSERVER' });

    expect(south.hand).toEqual(controller.state.hand);
    expect(east.hand).toEqual([encodeCard('♠', 2)]);
    expect(observer.hand).toBeNull();
  });

  it('masks lighting submissions per viewer until the reveal', async () => {
    const controller = await MatchController.create({
      mode: 'MULTI_SEAT',
      seed: SEED,
      humanSeats: ['S', 'E'],
    });
    controller.submitLighting('S', []);
    const state = controller.state;
    expect(state.phase).toBe('LIGHTING');

    const south = projectMatchView(
      { state, lightingStatus: controller.lightingStatusFor('S') },
      { kind: 'SEAT', seat: 'S' },
    );
    const east = projectMatchView(
      { state, lightingStatus: controller.lightingStatusFor('E') },
      { kind: 'SEAT', seat: 'E' },
    );
    const observer = projectMatchView(
      { state, lightingStatus: controller.lightingStatusFor(null) },
      { kind: 'OBSERVER' },
    );

    expect(south.lightingStatus.find((entry) => entry.seat === 'S')?.submitted).toBe(true);
    expect(
      south.lightingStatus
        .filter((entry) => entry.seat !== 'S')
        .every((entry) => !entry.submitted && entry.count === 0),
    ).toBe(true);
    expect(
      east.lightingStatus.every((entry) => !entry.submitted && entry.count === 0),
    ).toBe(true);
    expect(
      observer.lightingStatus.every((entry) => !entry.submitted && entry.count === 0),
    ).toBe(true);
  });

  it('withholds original deal hands and deal seeds before match end', async () => {
    const controller = await lightingState();
    const view = projectMatchView(
      { state: controller.state, hands: { S: controller.state.hand, E: [], N: [], W: [] } },
      { kind: 'OBSERVER' },
    );

    expect(view.deals).toEqual([]);
    expect(() => assertNoPrivateMatchFields(view)).not.toThrow();
    expect(JSON.stringify(view)).not.toContain('dealSeed');
    expect(JSON.stringify(view)).not.toContain('originalHands');
  });

  it('reveals original deal hands only after the match ends', async () => {
    const controller = await MatchController.create({ mode: 'FOUR_AI', seed: SEED });
    await controller.automateMatch();
    const state = controller.state;
    expect(state.phase).toBe('MATCH_END');
    expect(state.deals.length).toBeGreaterThan(0);

    const view = projectMatchView({ state }, { kind: 'OBSERVER' });
    expect(view.deals[0]?.originalHands).toBeDefined();
    expect(view.hand).toBeNull();
    expect(() => assertNoPrivateMatchFields(view, { allowOriginalHands: true })).not.toThrow();
    expect(() => assertNoPrivateMatchFields(view)).toThrow(/originalHands/);
  });

  it('keeps public state fields and decision metadata for every viewer', async () => {
    const controller = await lightingState();
    const seatView = projectMatchView(
      { state: controller.state },
      { kind: 'SEAT', seat: 'S' },
    );
    const observerView = projectMatchView(
      { state: controller.state },
      { kind: 'OBSERVER' },
    );

    expect(seatView).toMatchObject({
      phase: controller.state.phase,
      roundNumber: controller.state.roundNumber,
      dealNumber: controller.state.dealNumber,
      turnSeat: controller.state.turnSeat,
      teamScores: controller.state.teamScores,
      totalPigHeads: controller.state.totalPigHeads,
      wins: controller.state.wins,
      strategyId: controller.state.strategyId,
    });
    expect(observerView).toMatchObject({
      phase: seatView.phase,
      roundNumber: seatView.roundNumber,
      turnSeat: seatView.turnSeat,
      strategyId: seatView.strategyId,
    });
  });
});
