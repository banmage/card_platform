import { describe, expect, it } from 'vitest';
import {
  EMPTY_FIRST_LED_STATUS,
  HEART_A,
  PIG,
  SHEEP,
  cardSuit,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
} from '@card-platform/pig-domain';
import {
  defaultV2ParameterValues,
  policyActionDistribution,
  policyObservationFromContext,
  policyObservationFromState,
  validateV2ParameterValues,
  type DealSimState,
  type V2PolicyObservation,
} from '../src/v2';
import { initialContext, simulateFirstLegalUntilHands } from './v2TestFixtures';

function midgameState(): DealSimState {
  return simulateFirstLegalUntilHands(4);
}

function reverseHands(state: DealSimState): DealSimState {
  return {
    ...state,
    hands: {
      S: [...state.hands.S].reverse(),
      E: [...state.hands.E].reverse(),
      N: [...state.hands.N].reverse(),
      W: [...state.hands.W].reverse(),
    },
  };
}

describe('V2 public policy models (P2)', () => {
  it('projects only the acting hand and public facts into the observation', () => {
    const state = midgameState();
    const observation = policyObservationFromState(state);
    expect(observation.seat).toBe(state.turnSeat);
    expect(observation.hand).toEqual(
      [...state.hands[state.turnSeat]].sort((left, right) => left - right),
    );
    expect(observation.handCounts).toEqual({
      S: state.hands.S.length,
      E: state.hands.E.length,
      N: state.hands.N.length,
      W: state.hands.W.length,
    });
    expect(Object.keys(observation)).not.toContain('hands');
    const serialized = JSON.stringify(observation);
    for (const seat of ['S', 'E', 'N', 'W'] as const) {
      if (seat === observation.seat) continue;
      const hidden = state.hands[seat].find(
        (card) => !observation.playedCards.some((play) => play.card === card) &&
          !observation.capturedCards[seat].includes(card),
      );
      if (hidden !== undefined) {
        expect(serialized).not.toContain(`"hands":{"${seat}"`);
      }
    }
  });

  it('returns deterministic normalized top-k legal distributions', () => {
    const observation = policyObservationFromState(midgameState());
    const single = policyActionDistribution(
      observation,
      'SAME_PACKAGE',
      defaultV2ParameterValues(),
    );
    expect(single.length).toBe(1);
    expect(single[0]!.probability).toBe(1);
    expect(single[0]!.modelId).toBe('SAME_PACKAGE');
    expect(observation.legalCards).toContain(single[0]!.card);

    const parameters = validateV2ParameterValues({
      'policy.branching': 2,
      'policy.altActionWeight': 0.25,
    });
    const pair = policyActionDistribution(observation, 'MIXED_BASELINE', parameters);
    expect(pair.length).toBe(Math.min(2, observation.legalCards.length));
    expect(pair.reduce((sum, action) => sum + action.probability, 0)).toBeCloseTo(1, 12);
    expect(pair[0]!.probability).toBeCloseTo(0.8, 12);
    if (pair.length === 2) {
      expect(pair[1]!.probability).toBeCloseTo(0.2, 12);
      expect(pair[1]!.card).not.toBe(pair[0]!.card);
    }
    expect(pair.every((action) => action.modelId === 'MIXED_BASELINE')).toBe(true);
    expect(policyActionDistribution(observation, 'MIXED_BASELINE', parameters)).toEqual(pair);

    const noAlt = policyActionDistribution(
      observation,
      'SAME_PACKAGE',
      validateV2ParameterValues({
        'policy.branching': 3,
        'policy.altActionWeight': 0,
      }),
    );
    expect(noAlt.length).toBe(1);
    expect(noAlt[0]!.probability).toBe(1);
  });

  it('is invariant to hidden hand assignment and own hand ordering', () => {
    const state = midgameState();
    const parameters = validateV2ParameterValues({
      'policy.branching': 2,
      'policy.altActionWeight': 0.4,
    });
    const observation = policyObservationFromState(state);
    const original = policyActionDistribution(observation, 'SAME_PACKAGE', parameters);
    const reversed = policyActionDistribution(
      policyObservationFromState(reverseHands(state)),
      'SAME_PACKAGE',
      parameters,
    );
    expect(reversed).toEqual(original);
    const shuffledLegal = {
      ...observation,
      legalCards: [...observation.legalCards].reverse(),
      hand: [...observation.hand].reverse(),
    };
    expect(
      policyActionDistribution(shuffledLegal, 'SAME_PACKAGE', parameters),
    ).toEqual(original);
  });

  it('uses plan preference only as a same-score ordering tie-break', () => {
    const low = encodeCard('♠', 3);
    const high = encodeCard('♠', 4);
    const observation = {
      seat: 'S' as const,
      hand: [low, high],
      legalCards: [low, high],
      currentTrick: [],
      playedCards: [],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [],
      revealedLights: [],
      firstLedSuitStatus: { ...EMPTY_FIRST_LED_STATUS },
    };
    const parameters = validateV2ParameterValues({ 'policy.branching': 2 });
    const normal = policyActionDistribution(observation, 'SAME_PACKAGE', parameters);
    const preferred = policyActionDistribution(
      observation,
      'SAME_PACKAGE',
      parameters,
      [high],
    );
    expect(normal.length).toBe(2);
    expect(normal[0]!.heuristicScore).toBe(normal[1]!.heuristicScore);
    expect(normal[0]!.card).toBe(low);
    expect(preferred[0]!.card).toBe(high);
    expect(preferred.reduce((sum, action) => sum + action.probability, 0)).toBeCloseTo(1, 12);
  });

  it('projects a decision context without inventing optional public facts', () => {
    const hands = { S: [encodeCard('♠', 3)], E: [], N: [], W: [] };
    const context = initialContext(hands, 'S');
    const observation = policyObservationFromContext(context);
    expect(observation.seat).toBe('S');
    expect(observation.hand).toEqual([encodeCard('♠', 3)]);
    expect(observation.firstLedSuitStatus).toEqual(EMPTY_FIRST_LED_STATUS);
    const minimal = {
      ...context,
      teamScores: undefined,
      totalPigHeads: undefined,
      wins: undefined,
      roundNumber: undefined,
      dealNumber: undefined,
      trickNumber: undefined,
      handCounts: undefined,
      playedCards: undefined,
      firstLedSuitStatus: undefined,
      revealedLights: undefined,
    };
    const minimalObservation = policyObservationFromContext(minimal);
    expect('teamScores' in minimalObservation).toBe(false);
    expect('handCounts' in minimalObservation).toBe(false);
    expect('roundNumber' in minimalObservation).toBe(false);
    expect(minimalObservation.playedCards).toEqual([]);
    expect(minimalObservation.revealedLights).toEqual([]);
  });

  it('preserves West’s last heart stopper on the 1_1_1 trick-4 public rule', () => {
    const C = encodeCard;
    const t4 = (overrides: Partial<V2PolicyObservation> = {}): V2PolicyObservation => {
      const currentTrick = [
        { seat: 'S' as const, card: C('♥', 14) },
        { seat: 'E' as const, card: C('♠', 5) },
        { seat: 'N' as const, card: C('♥', 10) },
      ];
      return {
        seat: 'W',
        hand: [
          C('♥', 13), C('♥', 4), C('♥', 3), C('♠', 10), C('♣', 14),
          C('♠', 8), C('♣', 4), C('♦', 11), C('♦', 6), C('♦', 14),
        ],
        legalCards: [C('♥', 13), C('♥', 4), C('♥', 3)],
        currentTrick,
        playedCards: currentTrick,
        capturedCards: {
          S: [C('♥', 8), C('♥', 11), C('♥', 6), C('♥', 12)],
          E: [C('♠', 13), PIG, SHEEP],
          N: [],
          W: [],
        },
        litCards: [HEART_A],
        revealedLights: [{ card: HEART_A, seat: 'S', isAuto: false }],
        firstLedSuitStatus: {
          '♠': 'LED', '♥': 'LED', '♦': 'NOT_LED', '♣': 'LED',
        },
        teamScores: { A: 0, B: 0 },
        ...overrides,
      };
    };
    const parameters = defaultV2ParameterValues();
    const base = policyActionDistribution(t4(), 'SAME_PACKAGE', parameters);
    expect(base[0]!.card).toBe(C('♥', 3));

    const withTen = policyActionDistribution(t4({
      hand: [
        C('♥', 13), C('♥', 10), C('♥', 3), C('♠', 10), C('♣', 14),
        C('♠', 8), C('♣', 4), C('♦', 11), C('♦', 6), C('♦', 14),
      ],
      legalCards: [C('♥', 13), C('♥', 10), C('♥', 3)],
    }), 'SAME_PACKAGE', parameters);
    expect(withTen[0]!.card).toBe(C('♥', 10));

    const dangerous = policyActionDistribution(t4({
      teamScores: { A: 0, B: -800 },
    }), 'SAME_PACKAGE', parameters);
    expect(dangerous[0]!.card).toBe(C('♥', 13));
  });

  it('syncs the enemy-lit-sheep opening diamond gate with docs 7.1', () => {
    const C = encodeCard;
    const parameters = defaultV2ParameterValues();
    const observation = (
      seat: Seat,
      hand: readonly CardCode[],
    ): V2PolicyObservation => ({
      seat,
      hand,
      legalCards: hand,
      currentTrick: [],
      playedCards: [],
      capturedCards: { S: [], E: [], N: [], W: [] },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'E', isAuto: false }],
      firstLedSuitStatus: { ...EMPTY_FIRST_LED_STATUS },
      teamScores: { A: 0, B: 0 },
    });

    const upper = policyActionDistribution(
      observation('S', [
        C('♦', 9), C('♦', 8), C('♠', 5), C('♣', 6), C('♥', 5), C('♥', 8),
      ]),
      'SAME_PACKAGE',
      parameters,
    );
    expect(upper[0]!.card).toBeDefined();
    expect(cardSuit(upper[0]!.card)).toBe('♦');

    const lowerBlocked = policyActionDistribution(
      observation('N', [
        C('♦', 9), C('♦', 8), C('♠', 5), C('♣', 6), C('♥', 5), C('♥', 8),
      ]),
      'SAME_PACKAGE',
      parameters,
    );
    expect(cardSuit(lowerBlocked[0]!.card)).not.toBe('♦');

    const lowerAllowed = policyActionDistribution(
      observation('N', [
        C('♦', 14), C('♦', 9), C('♦', 8), C('♦', 7), C('♠', 5), C('♣', 6),
      ]),
      'SAME_PACKAGE',
      parameters,
    );
    expect(cardSuit(lowerAllowed[0]!.card)).toBe('♦');
  });

  it('syncs own-lit-pig short-suit high-first and forced ♠Q public biases', () => {
    const C = encodeCard;
    const parameters = defaultV2ParameterValues();
    const followT4 = (): V2PolicyObservation => {
      const currentTrick = [
        { seat: 'W' as const, card: C('♥', 7) },
        { seat: 'S' as const, card: C('♥', 9) },
        { seat: 'E' as const, card: C('♥', 5) },
      ];
      return {
        seat: 'N',
        hand: [
          C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9),
          C('♥', 11), C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4),
        ],
        legalCards: [C('♥', 11), C('♥', 10)],
        currentTrick,
        playedCards: currentTrick,
        capturedCards: {
          S: [], E: [], N: [],
          W: [C('♠', 3), C('♠', 12), C('♠', 14), C('♦', 7)],
        },
        litCards: [PIG],
        revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
        firstLedSuitStatus: {
          '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'NOT_LED',
        },
        teamScores: { A: -520, B: -200 },
      };
    };
    const follow = policyActionDistribution(
      followT4(),
      'SAME_PACKAGE',
      parameters,
    );
    expect(follow[0]!.card).toBe(C('♥', 11));

    const leadT5 = policyActionDistribution({
      ...followT4(),
      currentTrick: [],
      hand: [
        C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9),
        C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4),
      ],
      legalCards: [
        C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9),
        C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4),
      ],
      playedCards: [],
      firstLedSuitStatus: {
        '♠': 'LED', '♥': 'LED', '♦': 'LED', '♣': 'NOT_LED',
      },
    }, 'SAME_PACKAGE', parameters);
    expect(leadT5[0]!.card).toBe(C('♥', 10));

    const t3Spade: V2PolicyObservation = {
      seat: 'N',
      hand: [
        C('♠', 6), C('♦', 6), C('♣', 4), C('♣', 13), C('♦', 9),
        C('♥', 11), C('♦', 13), C('♣', 2), C('♥', 10), C('♠', 4),
        PIG,
      ],
      legalCards: [C('♠', 6), C('♠', 4), PIG],
      currentTrick: [{ seat: 'E', card: C('♠', 3) }],
      playedCards: [
        { seat: 'E', card: C('♠', 8) }, { seat: 'N', card: C('♠', 10) },
        { seat: 'W', card: C('♠', 13) }, { seat: 'S', card: C('♠', 5) },
        { seat: 'W', card: C('♠', 7) }, { seat: 'S', card: C('♠', 2) },
        { seat: 'E', card: C('♠', 11) }, { seat: 'N', card: C('♠', 9) },
        { seat: 'E', card: C('♠', 3) },
      ],
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5)],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      firstLedSuitStatus: {
        '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED',
      },
      handCounts: { S: 10, E: 10, N: 11, W: 10 },
      teamScores: { A: -520, B: -200 },
    };
    const forcedQ = policyActionDistribution(t3Spade, 'SAME_PACKAGE', parameters);
    expect(forcedQ[0]!.card).toBe(PIG);
    expect(forcedQ[0]!.heuristicScore).toBeGreaterThan(
      Math.max(
        ...forcedQ.slice(1).map((action) => action.heuristicScore),
        -Infinity,
      ) + 20,
    );

    const lastSeat = policyActionDistribution({
      ...t3Spade,
      currentTrick: [
        { seat: 'W', card: C('♠', 7) },
        { seat: 'S', card: C('♠', 5) },
        { seat: 'E', card: C('♠', 3) },
      ],
      legalCards: [C('♠', 6), C('♠', 4), PIG],
      handCounts: { S: 10, E: 10, N: 11, W: 10 },
    }, 'SAME_PACKAGE', parameters);
    expect(lastSeat[0]!.card).not.toBe(PIG);
  });

  it('penalizes off-suit heart discards into an opponent winner on 1_1_2 T3', () => {
    const C = encodeCard;
    const parameters = defaultV2ParameterValues();
    const currentTrick = [
      { seat: 'E' as const, card: C('♠', 3) },
      { seat: 'N' as const, card: PIG },
      { seat: 'W' as const, card: C('♠', 14) },
    ];
    const observation: V2PolicyObservation = {
      seat: 'S',
      hand: [
        C('♦', 10), C('♦', 8), C('♣', 9), C('♣', 8), C('♦', 7),
        C('♥', 9), C('♦', 12), C('♣', 7), C('♥', 6), C('♣', 12),
        C('♣', 5),
      ],
      legalCards: [
        C('♦', 10), C('♦', 8), C('♣', 9), C('♣', 8), C('♦', 7),
        C('♥', 9), C('♦', 12), C('♣', 7), C('♥', 6), C('♣', 12),
        C('♣', 5),
      ],
      currentTrick,
      playedCards: [
        { seat: 'E', card: C('♠', 8) }, { seat: 'N', card: C('♠', 10) },
        { seat: 'W', card: C('♠', 13) }, { seat: 'S', card: C('♠', 5) },
        { seat: 'W', card: C('♠', 7) }, { seat: 'S', card: C('♠', 2) },
        { seat: 'E', card: C('♠', 11) }, { seat: 'N', card: C('♠', 9) },
        ...currentTrick,
      ],
      capturedCards: {
        S: [],
        E: [C('♠', 7), C('♠', 2), C('♠', 11), C('♠', 9)],
        N: [],
        W: [C('♠', 8), C('♠', 10), C('♠', 13), C('♠', 5)],
      },
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'N', isAuto: false }],
      firstLedSuitStatus: {
        '♠': 'LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED',
      },
      handCounts: { S: 11, E: 10, N: 11, W: 10 },
      teamScores: { A: -520, B: -200 },
    };
    const actions = policyActionDistribution(observation, 'SAME_PACKAGE', parameters);
    expect(actions[0]!.card).toBeDefined();
    expect(cardSuit(actions[0]!.card)).not.toBe('♥');
    for (const action of actions) {
      if (cardSuit(action.card) === '♥') {
        expect(action.heuristicScore).toBeLessThan(actions[0]!.heuristicScore - 20);
      }
    }
  });

  it('rejects illegal observations', () => {
    const observation = policyObservationFromState(midgameState());
    const bad = {
      ...observation,
      hand: observation.hand.slice(1),
    };
    expect(() =>
      policyActionDistribution(bad, 'SAME_PACKAGE', defaultV2ParameterValues()),
    ).toThrow();
  });
});
