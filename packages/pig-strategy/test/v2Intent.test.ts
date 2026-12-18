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
  type PlayDecisionContext,
  type RevealedLight,
} from '@card-platform/pig-domain';
import {
  DEFAULT_V2_PACKAGE,
  defaultV2ParameterValues,
  detectConventions,
  inferPartnerIntent,
  policyObservationFromContext,
  validateV2ParameterValues,
} from '../src/v2';

function lit(card: CardCode, seat: 'S' | 'E' | 'N' | 'W'): RevealedLight {
  return { card, seat, isAuto: false };
}

function contextWith(options: {
  hand: readonly CardCode[];
  litCards?: readonly CardCode[];
  revealedLights?: readonly RevealedLight[];
  playedCards?: readonly { seat: 'S' | 'E' | 'N' | 'W'; card: CardCode }[];
  capturedCards?: Partial<Record<'S' | 'E' | 'N' | 'W', readonly CardCode[]>>;
  firstLedSuitStatus?: Partial<Record<'♠' | '♥' | '♦' | '♣', 'NOT_LED' | 'LED'>>;
}): PlayDecisionContext {
  const hand = [...options.hand];
  const litCards = [...(options.litCards ?? [])];
  const firstLedSuitStatus = {
    ...EMPTY_FIRST_LED_STATUS,
    ...(options.firstLedSuitStatus ?? {}),
  };
  return {
    seat: 'S',
    hand,
    legalCards: getLegalCards(hand, [], litCards, firstLedSuitStatus),
    currentTrick: [],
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

describe('V2 partner intent and conventions (P3)', () => {
  it('weights partner lit evidence deterministically against the unknown prior', () => {
    const context = contextWith({
      hand: [encodeCard('♠', 14), encodeCard('♦', 3)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'N')],
    });
    const parameters = defaultV2ParameterValues();
    const intents = inferPartnerIntent(policyObservationFromContext(context), parameters);
    expect(intents.length).toBe(2);
    expect(intents[0]?.hypothesisId).toBe('OWN_PIG_EXIT');
    expect(intents[0]?.confidence).toBeCloseTo(
      0.75 / (0.75 + 0.5),
      12,
    );
    expect(intents[1]?.hypothesisId).toBe('UNKNOWN_ROUTE');
    expect(intents[0]?.publicBasis).toContain('partner=N');
    expect(intents[0]?.evidence).toContain('PARTNER_LIT:PIG');
  });

  it('caps hypotheses with intent.maxHypotheses', () => {
    const context = contextWith({
      hand: [encodeCard('♠', 14)],
      litCards: [PIG, SHEEP, TRANSFORMER, HEART_A],
      revealedLights: [
        lit(PIG, 'N'),
        lit(SHEEP, 'N'),
        lit(TRANSFORMER, 'N'),
        lit(HEART_A, 'N'),
      ],
    });
    const parameters = validateV2ParameterValues({ 'intent.maxHypotheses': 2 });
    const intents = inferPartnerIntent(policyObservationFromContext(context), parameters);
    expect(intents.length).toBe(2);
  });

  it('skips resolved lit cards and falls back to UNKNOWN_ROUTE', () => {
    const context = contextWith({
      hand: [encodeCard('♠', 14)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'N')],
      playedCards: [{ seat: 'E', card: PIG }],
    });
    const intents = inferPartnerIntent(
      policyObservationFromContext(context),
      defaultV2ParameterValues(),
    );
    expect(intents.map((entry) => entry.hypothesisId)).toEqual(['UNKNOWN_ROUTE']);
    expect(intents[0]?.confidence).toBe(1);
  });

  it('ignores opponent lights and never reads hidden hands', () => {
    const context = contextWith({
      hand: [encodeCard('♠', 14), encodeCard('♦', 3)],
      litCards: [PIG],
      revealedLights: [lit(PIG, 'E')],
    });
    const polluted = {
      ...context,
      hiddenHands: { N: [PIG] },
      teammateHand: [PIG],
    } as PlayDecisionContext;
    const parameters = defaultV2ParameterValues();
    const cleanIntents = inferPartnerIntent(
      policyObservationFromContext(context),
      parameters,
    );
    expect(cleanIntents.map((entry) => entry.hypothesisId)).toEqual(['UNKNOWN_ROUTE']);
    expect(
      inferPartnerIntent(policyObservationFromContext(polluted), parameters),
    ).toEqual(cleanIntents);
  });

  it('labels SHEEP_ADD and S-24/S-11B from public facts only', () => {
    const conventions = DEFAULT_V2_PACKAGE.conventions;
    const parameters = defaultV2ParameterValues();
    const helper = (conventionId: string, labels: readonly { conventionId: string; status: string; evidence?: readonly string[] }[]) =>
      labels.find((entry) => entry.conventionId === conventionId);

    const sheepAddCandidate = detectConventions(
      policyObservationFromContext(contextWith({
        hand: [encodeCard('♠', 14), encodeCard('♦', 3)],
        litCards: [SHEEP],
        revealedLights: [lit(SHEEP, 'N')],
      })),
      conventions,
      parameters,
    );
    expect(helper('SHEEP_ADD', sheepAddCandidate)?.status).toBe('CANDIDATE');

    const sheepAddApplied = detectConventions(
      policyObservationFromContext(contextWith({
        hand: [encodeCard('♠', 14), encodeCard('♦', 3)],
        litCards: [SHEEP],
        revealedLights: [lit(SHEEP, 'N')],
        playedCards: [{ seat: 'N', card: SHEEP }],
      })),
      conventions,
      parameters,
    );
    expect(helper('SHEEP_ADD', sheepAddApplied)?.status).toBe('APPLIED');

    const s24Applied = detectConventions(
      policyObservationFromContext(contextWith({
        hand: [encodeCard('♠', 14), encodeCard('♥', 4)],
        litCards: [SHEEP],
        revealedLights: [lit(SHEEP, 'N')],
        playedCards: [{ seat: 'N', card: encodeCard('♦', 14) }],
      })),
      conventions,
      parameters,
    );
    expect(helper('S-24', s24Applied)?.status).toBe('APPLIED');

    const s11bApplied = detectConventions(
      policyObservationFromContext(contextWith({
        hand: [encodeCard('♠', 14), encodeCard('♥', 4)],
        litCards: [SHEEP],
        revealedLights: [lit(SHEEP, 'N')],
        firstLedSuitStatus: { '♦': 'LED' },
      })),
      conventions,
      parameters,
    );
    expect(helper('S-11B', s11bApplied)?.status).toBe('APPLIED');
  });

  it('returns IDLE labels when no public evidence exists', () => {
    const labels = detectConventions(
      policyObservationFromContext(contextWith({
        hand: [encodeCard('♠', 14), encodeCard('♦', 3)],
      })),
      DEFAULT_V2_PACKAGE.conventions,
      defaultV2ParameterValues(),
    );
    expect(labels.length).toBe(DEFAULT_V2_PACKAGE.conventions.length);
    expect(labels.every((label) => label.status === 'IDLE')).toBe(true);
  });
});
