import { describe, expect, it } from 'vitest';
import {
  EMPTY_FIRST_LED_STATUS,
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  getLegalCards,
  type CardCode,
  type FirstLedStatus,
  type PlayDecisionContext,
  type RevealedLight,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  choosePlayV2WithTrace,
  defaultV2ParameterValues,
  evaluatePlans,
  orderedPlanProposals,
  policyObservationFromContext,
  primaryPlan,
} from '../src/v2';

const c = (suit: '♠' | '♥' | '♦' | '♣', rank: number): CardCode =>
  encodeCard(suit, rank);

function contextWith(options: {
  hand: readonly CardCode[];
  litCards?: readonly CardCode[];
  revealedLights?: readonly RevealedLight[];
  currentTrick?: readonly TrickPlay[];
  playedCards?: readonly TrickPlay[];
  capturedCards?: Partial<Record<Seat, readonly CardCode[]>>;
  firstLedSuitStatus?: Partial<FirstLedStatus>;
  seat?: Seat;
}): PlayDecisionContext {
  const seat = options.seat ?? 'S';
  const hand = [...options.hand];
  const currentTrick = [...(options.currentTrick ?? [])];
  const litCards = [...(options.litCards ?? [])];
  const firstLedSuitStatus: FirstLedStatus = {
    ...EMPTY_FIRST_LED_STATUS,
    ...(options.firstLedSuitStatus ?? {}),
  };
  return {
    seat,
    hand,
    legalCards: getLegalCards(hand, currentTrick, litCards, firstLedSuitStatus),
    currentTrick,
    capturedCards: {
      S: [...(options.capturedCards?.S ?? [])],
      E: [...(options.capturedCards?.E ?? [])],
      N: [...(options.capturedCards?.N ?? [])],
      W: [...(options.capturedCards?.W ?? [])],
    },
    litCards,
    redDoubled: litCards.includes(HEART_A),
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 1,
    firstLedSuitStatus,
    playedCards: [...(options.playedCards ?? [])],
    handCounts: { S: hand.length, E: 5, N: 5, W: 5 },
    revealedLights: [...(options.revealedLights ?? [])],
  };
}

function lit(card: CardCode, seat: Seat): RevealedLight {
  return { card, seat, isAuto: false };
}

function planById(context: PlayDecisionContext, planId: string) {
  const observation = policyObservationFromContext(context);
  const plans = evaluatePlans(observation, defaultV2ParameterValues());
  return plans.find((plan) => plan.planId === planId);
}

describe('V2 plan library lifecycle (P3)', () => {
  it('activates OWN_PIG_EXIT while holding the pig and proposes the pig first', () => {
    const context = contextWith({ hand: [PIG, c('♠', 14), c('♠', 13), c('♦', 3), c('♥', 4)] });
    const plan = planById(context, 'OWN_PIG_EXIT');
    expect(plan?.status).toBe('ACTIVE');
    expect(plan?.stepId).toBe('SELL_PIG');
    expect(plan?.proposalCards[0]).toBe(PIG);
    expect(plan?.proposalCards.every((card) => context.legalCards.includes(card))).toBe(true);
  });

  it('suspends OWN_PIG_EXIT when the pig is not legal in the current trick', () => {
    const context = contextWith({
      hand: [PIG, c('♠', 14), c('♥', 3), c('♦', 4)],
      currentTrick: [{ seat: 'W', card: c('♥', 7) }],
      firstLedSuitStatus: { '♥': 'LED' },
    });
    const plan = planById(context, 'OWN_PIG_EXIT');
    expect(plan?.status).toBe('SUSPENDED');
    expect(plan?.stepId).toBe('CLEAR_SPADE_ENTRY');
    expect(plan?.evidence).toContain('PIG_NOT_LEGAL_THIS_TRICK');
  });

  it('completes OWN_PIG_EXIT once the pig is resolved', () => {
    const context = contextWith({
      hand: [c('♠', 14), c('♦', 3)],
      capturedCards: { S: [PIG] },
    });
    const plan = planById(context, 'OWN_PIG_EXIT');
    expect(plan?.status).toBe('COMPLETED');
    expect(plan?.proposalCards).toEqual([]);
  });

  it('keeps PARTNER_PIG_SELL active only while the lead is retained', () => {
    const active = contextWith({
      hand: [c('♠', 14), c('♦', 3), c('♥', 4)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'N')],
    });
    expect(planById(active, 'PARTNER_PIG_SELL')?.status).toBe('ACTIVE');
    expect(planById(active, 'PARTNER_PIG_SELL')?.stepId).toBe('CREATE_WINDOW');

    const suspended = contextWith({
      hand: [c('♠', 14), c('♦', 3), c('♥', 4)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'N')],
      currentTrick: [{ seat: 'E', card: c('♦', 7) }],
      firstLedSuitStatus: { '♦': 'LED' },
    });
    expect(planById(suspended, 'PARTNER_PIG_SELL')?.status).toBe('SUSPENDED');
    expect(planById(suspended, 'PARTNER_PIG_SELL')?.stepId).toBe('WAIT_LEAD');
  });

  it('activates ENEMY_PIG_CAPTURE only for an enemy-lit pig and a high spade', () => {
    const active = contextWith({
      hand: [c('♠', 14), c('♠', 13), c('♦', 3)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'E')],
    });
    const plan = planById(active, 'ENEMY_PIG_CAPTURE');
    expect(plan?.status).toBe('ACTIVE');
    expect(plan?.stepId).toBe('CAPTURE_PIG');
    expect(plan?.proposalCards).toEqual([c('♠', 14), c('♠', 13)]);

    const noHighSpade = contextWith({
      hand: [c('♠', 9), c('♦', 3)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'E')],
    });
    expect(planById(noHighSpade, 'ENEMY_PIG_CAPTURE')?.status).toBe('CANCELLED');
  });

  it('keeps cancelled plan lifecycle entries in the decision trace for explanation', () => {
    const context = contextWith({
      hand: [c('♠', 9), c('♦', 3)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'E')],
    });
    const result = choosePlayV2WithTrace(context, { worlds: 1 });
    const cancelled = result.trace.plans.find(
      (plan) => plan.planId === 'ENEMY_PIG_CAPTURE',
    );
    expect(cancelled?.status).toBe('CANCELLED');
    expect((cancelled?.reason ?? '').length).toBeGreaterThan(0);
  });

  it('shows the diamond ace on the first diamond lead, then cashes it', () => {
    const show = contextWith({
      hand: [c('♦', 14), c('♦', 3), c('♥', 4)],
      litCards: [SHEEP],
      revealedLights: [lit(SHEEP, 'N')],
    });
    const showPlan = planById(show, 'PARTNER_SHEEP_ACQUIRE');
    expect(showPlan?.status).toBe('ACTIVE');
    expect(showPlan?.stepId).toBe('SHOW_DIAMOND_A');
    expect(showPlan?.proposalCards[0]).toBe(c('♦', 3));

    const cash = contextWith({
      hand: [c('♦', 14), c('♦', 3), c('♥', 4)],
      litCards: [SHEEP],
      revealedLights: [lit(SHEEP, 'N')],
      firstLedSuitStatus: { '♦': 'LED' },
    });
    const cashPlan = planById(cash, 'PARTNER_SHEEP_ACQUIRE');
    expect(cashPlan?.stepId).toBe('CASH_SHEEP');
    expect(cashPlan?.proposalCards[0]).toBe(c('♦', 14));
  });

  it('preserves partner hearts without proposing a heart', () => {
    const context = contextWith({
      hand: [c('♠', 2), c('♦', 3), c('♥', 5)],
      litCards: [HEART_A],
      revealedLights: [lit(HEART_A, 'N')],
    });
    const plan = planById(context, 'PRESERVE_PARTNER_HEART');
    expect(plan?.status).toBe('ACTIVE');
    expect(plan?.proposalCards.some((card) => card === c('♥', 5))).toBe(false);
  });

  it('marks an unknown lit owner as a low-confidence candidate', () => {
    const context = contextWith({
      hand: [c('♠', 14), c('♦', 3)],
      litCards: [PIG],
      revealedLights: [],
    });
    const plan = planById(context, 'ENEMY_PIG_CAPTURE');
    expect(plan?.status).toBe('CANDIDATE');
    expect(plan?.confidence).toBe(
      defaultV2ParameterValues()['plan.candidateConfidence'],
    );
  });

  it('never adds a score field and keeps proposals inside the legal set', () => {
    const context = contextWith({
      hand: [PIG, TRANSFORMER, c('♠', 14), c('♦', 3)],
    });
    const plans = evaluatePlans(
      policyObservationFromContext(context),
      defaultV2ParameterValues(),
    );
    expect(plans.length).toBeGreaterThan(0);
    for (const plan of plans) {
      expect('score' in plan).toBe(false);
      for (const card of plan.proposalCards) {
        expect(context.legalCards).toContain(card);
      }
    }
    expect(primaryPlan(plans)?.planId).toBe('OWN_PIG_EXIT');
    expect(orderedPlanProposals(plans).length).toBeGreaterThan(0);
  });

  it('is invariant to own-hand ordering and ignores extra hidden inputs', () => {
    const context = contextWith({ hand: [PIG, c('♠', 14), c('♦', 3)] });
    const reversed = { ...context, hand: [...context.hand].reverse() };
    const polluted = {
      ...context,
      hiddenHands: { S: [1], E: [2], N: [3], W: [4] },
      dealSeed: 'secret',
    } as PlayDecisionContext;
    const parameters = defaultV2ParameterValues();
    const expected = evaluatePlans(policyObservationFromContext(context), parameters);
    expect(evaluatePlans(policyObservationFromContext(reversed), parameters)).toEqual(expected);
    expect(evaluatePlans(policyObservationFromContext(polluted), parameters)).toEqual(expected);
  });

  it('records PLAN_CONFLICT when two active plans propose different first cards', () => {
    const context = contextWith({
      hand: [c('♠', 14), c('♦', 13), c('♦', 12), c('♥', 4)],
      litCards: [PIG, SHEEP],
      revealedLights: [lit(PIG, 'N'), lit(SHEEP, 'E')],
    });
    const result = choosePlayV2WithTrace(context, { worlds: 1 });
    const planIds = result.trace.plans
      .filter((plan) => plan.status === 'ACTIVE')
      .map((plan) => plan.planId);
    expect(planIds).toContain('PARTNER_PIG_SELL');
    expect(planIds).toContain('ENEMY_SHEEP_DEFENSE');
    expect(result.trace.conflicts.some((conflict) => conflict.code === 'PLAN_CONFLICT')).toBe(true);
    expect(result.trace.conflicts.some((conflict) => conflict.code === 'PLAN_DEVIATION')).toBe(
      result.trace.plans
        .filter((plan) => plan.status === 'ACTIVE')
        .flatMap((plan) => plan.proposalCards ?? [])
        .includes(result.decision.card) === false,
    );
  });
});
