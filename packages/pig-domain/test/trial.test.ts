import { describe, expect, it } from 'vitest';
import { SEATS, type CardCode, type Seat } from '../src/cards';
import { MatchController, type TrialDealSetup } from '../src/game';

const SEED = '101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f';

async function playOneDeal(controller: MatchController): Promise<void> {
  while (controller.state.phase === 'PLAYING') {
    if (controller.state.currentTrick.length === 4) {
      await controller.settleCurrentTrick();
    } else {
      await controller.advanceAi();
    }
  }
}

function setupFrom(
  source: Awaited<ReturnType<typeof MatchController.create>>,
  index: number,
  scoresBefore: { A: number; B: number },
): TrialDealSetup {
  const deal = source.state.deals[index];
  if (!deal) throw new Error(`Missing source deal ${index}`);
  return {
    roundNumber: deal.roundNumber,
    dealNumber: deal.dealNumber,
    hands: deal.originalHands,
    leaderSeat: deal.playedCards[0]?.seat as Seat,
    litCards: deal.litCards,
    scoresBefore,
    playedCards: deal.playedCards,
  };
}

async function createSource(): Promise<MatchController> {
  const source = await MatchController.create({ mode: 'FOUR_AI', seed: SEED });
  await source.automateMatch();
  return source;
}

describe('trial match mode', () => {
  it('starts each imported deal from its own scoresBefore without carrying results forward', async () => {
    const source = await createSource();
    const firstBefore = { A: 120, B: -120 };
    const secondBefore = { A: -45, B: 45 };
    const setups = [
      setupFrom(source, 0, firstBefore),
      setupFrom(source, 1, secondBefore),
    ];

    const trial = await MatchController.create({
      mode: 'FOUR_AI',
      trial: { deals: setups, startIndex: 0 },
    });

    expect(trial.trialMode).toBe(true);
    expect(trial.trialDealIndex).toBe(0);
    expect(trial.state.teamScores).toEqual(firstBefore);
    expect(trial.handFor('S')).toEqual(setups[0]!.hands.S);
    expect(
      new Set(trial.state.litCards.map(({ seat, card }) => `${seat}:${card}`)),
    ).toEqual(new Set(setups[0]!.litCards.map(({ seat, card }) => `${seat}:${card}`)));
    expect(trial.canAdvanceDeal()).toBe(false);

    await playOneDeal(trial);
    expect(trial.state.phase).toBe('DEAL_END');
    expect(trial.state.deals[0]?.scoresBefore).toEqual(firstBefore);
    expect(trial.canAdvanceDeal()).toBe(true);

    const second = await trial.advanceToNextDeal();
    expect(second.teamScores).toEqual(secondBefore);
    expect(trial.handFor('S')).toEqual(setups[1]!.hands.S);
    expect(second.dealNumber).toBe(setups[1]!.dealNumber);

    await playOneDeal(trial);
    expect(trial.state.phase).toBe('DEAL_END');
    expect(trial.canAdvanceDeal()).toBe(false);
    // The last imported deal is terminal: asking for another deal is a no-op.
    const stillLast = await trial.advanceToNextDeal();
    expect(stillLast.phase).toBe('DEAL_END');
    expect(stillLast.dealNumber).toBe(setups[1]!.dealNumber);
  });

  it('can start from any imported deal and continues in file order', async () => {
    const source = await createSource();
    const setups = [
      setupFrom(source, 0, { A: 10, B: -10 }),
      setupFrom(source, 1, { A: 20, B: -20 }),
      setupFrom(source, 2, { A: 30, B: -30 }),
    ];

    const trial = await MatchController.create({
      mode: 'FOUR_AI',
      trial: { deals: setups, startIndex: 2 },
    });

    expect(trial.trialDealIndex).toBe(2);
    expect(trial.state.teamScores).toEqual(setups[2]!.scoresBefore);
    for (const seat of SEATS) {
      expect(trial.handFor(seat)).toEqual(setups[2]!.hands[seat]);
    }
    expect(trial.canAdvanceDeal()).toBe(false);
  });

  it('reproduces the imported human hand and original lighting choices', async () => {
    const source = await createSource();
    const setup = setupFrom(source, 0, { A: 0, B: 0 });
    const humanSeat: Seat = 'S';

    const trial = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      humanSeats: [humanSeat],
      trial: { deals: [setup] },
    });

    expect(trial.state.phase).toBe('LIGHTING');
    expect(trial.trialLightingCards(humanSeat)).toEqual(
      setup.litCards.filter(({ seat }) => seat === humanSeat).map(({ card }) => card),
    );
    const hand: readonly CardCode[] = trial.handFor(humanSeat);
    expect(hand).toEqual(setup.hands[humanSeat]);
  });

  it('restarts the current deal at the lighting phase and replays the original order', async () => {
    const source = await createSource();
    const setup = setupFrom(source, 0, { A: 30, B: -30 });
    const originalLights = setup.litCards.map(({ seat, card }) => ({ seat, card }));
    const trial = await MatchController.create({
      mode: 'FOUR_AI',
      autoCompleteFastFinish: false,
      trial: { deals: [setup] },
    });

    trial.restartTrialDeal();
    expect(trial.state.phase).toBe('PLAYING');
    expect(trial.state.playedCards).toHaveLength(0);
    expect(trial.state.currentTrick).toHaveLength(0);
    expect(trial.state.teamScores).toEqual({ A: 30, B: -30 });
    expect(trial.state.litCards.map(({ seat, card }) => ({ seat, card }))).toEqual(originalLights);
    expect(trial.trialReplayAvailable).toBe(true);

    while (trial.state.phase === 'PLAYING') {
      if (trial.state.currentTrick.length === 4) {
        await trial.settleCurrentTrick();
      } else {
        await trial.replayTrialNextPlay();
      }
    }

    expect(trial.state.phase).toBe('DEAL_END');
    const replayed = trial.state.deals.at(-1);
    expect(replayed?.playedCards).toEqual(setup.playedCards);
    expect(replayed?.litCards.map(({ seat, card }) => ({ seat, card }))).toEqual(originalLights);
  });

  it('seeks forward and backward through the imported play order deterministically', async () => {
    const source = await createSource();
    const setup = setupFrom(source, 0, { A: 10, B: -10 });
    const plays = setup.playedCards ?? [];
    const trial = await MatchController.create({
      mode: 'FOUR_AI',
      autoCompleteFastFinish: false,
      trial: { deals: [setup] },
    });

    const atTen = await trial.seekTrialReplay(10);
    expect(atTen.playedCards).toEqual(plays.slice(0, 10));
    expect(atTen.currentTrick).toEqual(plays.slice(8, 10));

    const atFive = await trial.seekTrialReplay(5);
    expect(atFive.playedCards).toEqual(plays.slice(0, 5));
    expect(atFive.currentTrick).toEqual(plays.slice(4, 5));

    const atStart = await trial.seekTrialReplay(0);
    expect(atStart.phase).toBe('PLAYING');
    expect(atStart.playedCards).toHaveLength(0);
    expect(atStart.currentTrick).toHaveLength(0);
    expect(atStart.turnSeat).toBe(setup.leaderSeat);

    const atEnd = await trial.seekTrialReplay(plays.length);
    expect(atEnd.phase).toBe('DEAL_END');
    expect(atEnd.deals.at(-1)?.playedCards).toEqual(plays);
  });

  it('keeps a human trial deal at lighting after restart until the human submits again', async () => {
    const source = await createSource();
    const setup = setupFrom(source, 0, { A: 0, B: 0 });
    const trial = await MatchController.create({
      mode: 'HUMAN_SOUTH',
      humanSeats: ['S'],
      trial: { deals: [setup] },
    });

    trial.restartTrialDeal();
    expect(trial.state.phase).toBe('LIGHTING');
    expect(trial.state.playedCards).toHaveLength(0);
    expect(
      trial.state.lightingStatus.find(({ seat }) => seat === 'S')?.submitted,
    ).toBe(false);

    trial.submitHumanLighting(trial.trialLightingCards('S'));
    expect(trial.state.phase).toBe('PLAYING');
    expect(trial.state.litCards.map(({ seat, card }) => ({ seat, card }))).toEqual(
      setup.litCards.map(({ seat, card }) => ({ seat, card })),
    );
  });
});
