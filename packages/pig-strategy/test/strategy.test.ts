import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
} from '@card-platform/pig-domain';
import {
  chooseLighting,
  choosePlay,
  type PlayDecisionContext,
} from '../src/baselineStrategy';
import {
  parseStrategyExtensionProfile,
} from '../src/strategyProfile';
import { createStrategySession } from '../src/strategySession';

const EMPTY_PROFILE_JSON = JSON.stringify({
  schemaVersion: 1,
  id: 'test-extension',
  name: 'Test extension',
  version: '1.0.0',
  description: 'Test-only bounded preferences.',
});

function profileWith(overrides: Record<string, unknown>) {
  return parseStrategyExtensionProfile(JSON.stringify({
    schemaVersion: 1,
    id: 'test-extension',
    name: 'Test extension',
    version: '1.0.0',
    description: 'Test-only bounded preferences.',
    ...overrides,
  }));
}

function playContext(
  currentTrick: PlayDecisionContext['currentTrick'],
  legalCards: readonly number[],
  seat: PlayDecisionContext['seat'],
  signals?: PlayDecisionContext['signals'],
): PlayDecisionContext {
  return {
    seat,
    hand: [...legalCards],
    legalCards,
    currentTrick,
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [],
    redDoubled: false,
    signals,
  };
}

describe('baseline lighting and play strategy', () => {
  it('lights only held key cards supported by the basic hand-structure checks', () => {
    const hand = [
      PIG,
      SHEEP,
      HEART_A,
      encodeCard('♦', 12),
      encodeCard('♦', 13),
      encodeCard('♥', 3),
      encodeCard('♣', 2),
      encodeCard('♣', 3),
      encodeCard('♣', 4),
      encodeCard('♣', 5),
      encodeCard('♣', 6),
      encodeCard('♣', 7),
      encodeCard('♣', 8),
    ];
    const decision = chooseLighting(hand);
    expect(decision.cards).toEqual([PIG, SHEEP, HEART_A]);
    expect(decision.reasons).toHaveLength(3);
    expect(decision.cards).not.toContain(TRANSFORMER);
  });

  it('lets a selected extension add a light without suppressing core recommendations', () => {
    const hand = [TRANSFORMER, encodeCard('♣', 2), encodeCard('♣', 3)];
    const extension = profileWith({ lightingBias: { [TRANSFORMER]: 1 } });
    expect(chooseLighting(hand).cards).toEqual([]);
    expect(chooseLighting(hand, extension).cards).toEqual([TRANSFORMER]);
  });

  it('preserves a teammate who is winning when no direct team benefit is known', () => {
    const context = playContext(
      [
        { seat: 'S', card: encodeCard('♠', 8) },
        { seat: 'E', card: encodeCard('♠', 11) },
        { seat: 'N', card: encodeCard('♠', 9) },
      ],
      [encodeCard('♠', 10), encodeCard('♠', 13)],
      'W',
    );
    expect(choosePlay(context).card).toBe(encodeCard('♠', 10));
  });

  it('uses the final-player hard outcome to route a negative card to opponents', () => {
    const context = playContext(
      [
        { seat: 'S', card: encodeCard('♠', 13) },
        { seat: 'E', card: encodeCard('♠', 4) },
        { seat: 'N', card: PIG },
      ],
      [encodeCard('♠', 2), encodeCard('♠', 14)],
      'W',
    );
    expect(choosePlay(context).card).toBe(encodeCard('♠', 2));
  });

  it('captures an available positive card when last to act and doing so benefits the team', () => {
    const context = playContext(
      [
        { seat: 'S', card: encodeCard('♠', 13) },
        { seat: 'E', card: encodeCard('♠', 4) },
        { seat: 'N', card: SHEEP },
      ],
      [encodeCard('♠', 2), encodeCard('♠', 14)],
      'W',
    );
    expect(choosePlay(context).card).toBe(encodeCard('♠', 14));
  });

  it('recognizes the public full-red result when the last heart is resolved', () => {
    const collectedHearts = Array.from({ length: 12 }, (_, index) => encodeCard('♥', index + 2));
    const context: PlayDecisionContext = {
      ...playContext(
        [
          { seat: 'S', card: encodeCard('♠', 13) },
          { seat: 'E', card: encodeCard('♠', 4) },
          { seat: 'N', card: HEART_A },
        ],
        [encodeCard('♠', 2), encodeCard('♠', 14)],
        'W',
      ),
      capturedCards: {
        S: collectedHearts,
        E: [],
        N: [],
        W: [],
      },
    };
    expect(choosePlay(context).card).toBe(encodeCard('♠', 14));
  });

  it('uses extension signals only as bounded tie-break evidence', () => {
    const low = encodeCard('♠', 2);
    const next = encodeCard('♠', 3);
    const extension = profileWith({ signalBias: { 'public-test': 5 } });
    const context = playContext([], [low, next], 'S', [{
      signalId: 'public-test',
      confidence: 1,
      publicBasis: 'A prior public play provides a weak preference.',
      cardBias: { [next]: 1 },
    }]);
    expect(choosePlay(context, extension).card).toBe(next);

    const partnerWinning = playContext(
      [
        { seat: 'S', card: encodeCard('♠', 8) },
        { seat: 'E', card: encodeCard('♠', 11) },
        { seat: 'N', card: encodeCard('♠', 9) },
      ],
      [encodeCard('♠', 10), encodeCard('♠', 13)],
      'W',
      [{
        signalId: 'public-test',
        confidence: 1,
        publicBasis: 'A prior public play provides a weak preference.',
        cardBias: { [encodeCard('♠', 13)]: 1 },
      }],
    );
    expect(choosePlay(partnerWinning, extension).card).toBe(encodeCard('♠', 10));
  });

  it('locks the selected extension in an immutable strategy session snapshot', async () => {
    const extension = parseStrategyExtensionProfile(EMPTY_PROFILE_JSON);
    const session = await createStrategySession(extension);
    expect(session.strategyId).toBe('v15-core+test-extension');
    expect(session.configurationHash).toMatch(/^[a-f\d]{64}$/);
    expect(Object.isFrozen(session.extension)).toBe(true);
    expect(Object.isFrozen(session.extension?.playBias)).toBe(true);
  });

  it('creates a normalized configuration fingerprint independent of JSON key order', async () => {
    const left = profileWith({ signalBias: { 'public.z': 1, 'public.a': 2 } });
    const right = profileWith({ signalBias: { 'public.a': 2, 'public.z': 1 } });
    const leftSession = await createStrategySession(left);
    const rightSession = await createStrategySession(right);
    expect(leftSession.configurationHash).toBe(rightSession.configurationHash);
  });
});

describe('strategy extension lighting policy', () => {
  it('defaults the five-card convention off and keeps the policy immutable', () => {
    const extension = profileWith({
      lightingPolicy: { fiveCardConvention: true, maxRecommendedCount: 3 },
    });
    expect(extension.lightingPolicy).toEqual({
      fiveCardConvention: true,
      maxRecommendedCount: 3,
    });
    expect(Object.isFrozen(extension.lightingPolicy)).toBe(true);

    const defaults = profileWith({});
    expect(defaults.lightingPolicy).toBeUndefined();
  });

  it('rejects unsupported or out-of-range lighting policy values', () => {
    expect(() => profileWith({ lightingPolicy: { fiveCardConvention: 'yes' } }))
      .toThrow('fiveCardConvention must be a boolean');
    expect(() => profileWith({ lightingPolicy: { maxRecommendedCount: 0 } }))
      .toThrow('maxRecommendedCount must be an integer from 1 to 4');
    expect(() => profileWith({ lightingPolicy: { maxRecommendedCount: 4.5 } }))
      .toThrow('maxRecommendedCount must be an integer from 1 to 4');
    expect(() => profileWith({ lightingPolicy: { maxRecommendedCount: 5 } }))
      .toThrow('maxRecommendedCount must be an integer from 1 to 4');
    expect(() => profileWith({ lightingPolicy: { sixCardConvention: true } }))
      .toThrow('Unsupported lightingPolicy field');
  });

  it('passes the policy into the v15 lighting session', async () => {
    const hand = [
      SHEEP,
      encodeCard('♦', 14),
      encodeCard('♦', 2),
      encodeCard('♦', 3),
      encodeCard('♦', 4),
      ...Array.from({ length: 3 }, (_, index) => encodeCard('♠', index + 2)),
      ...Array.from({ length: 3 }, (_, index) => encodeCard('♥', index + 2)),
      ...Array.from({ length: 2 }, (_, index) => encodeCard('♣', index + 2)),
    ];
    const context = {
      seat: 'S' as const,
      teamScores: { A: 0, B: 0 },
      totalPigHeads: { A: 0, B: 0 },
      wins: { A: 0, B: 0 },
      roundNumber: 1,
      dealNumber: 1,
      lightingStatus: [],
    };
    const off = await createStrategySession(profileWith({}), 'v15-core');
    expect(off.chooseLighting(hand, context).cards).toEqual([]);

    const on = await createStrategySession(
      profileWith({ lightingPolicy: { fiveCardConvention: true } }),
      'v15-core',
    );
    const decision = on.chooseLighting(hand, context);
    expect(decision.cards).toEqual([SHEEP]);
    expect(decision.evaluation?.recommendation).toBe('force');
    expect(decision.reasons.join('\n')).toContain('五张套约定=开');
  });
});

describe('strategy extension profile validation', () => {
  it('rejects executable-like or unsupported fields and unsafe weights', () => {
    expect(() => parseStrategyExtensionProfile('{')).toThrow('Invalid strategy extension JSON');
    expect(() => profileWith({ script: 'return hand[0]' })).toThrow('Unsupported');
    expect(() => profileWith({ lightingBias: { [TRANSFORMER]: -1 } })).toThrow('must not suppress');
    expect(() => profileWith({ signalBias: { hidden: 6 } })).toThrow('between -5 and 5');
    expect(() => profileWith({ schemaVersion: 2 })).toThrow('Unsupported strategy extension schemaVersion');
    expect(() => profileWith({ id: 'baseline' })).toThrow('Strategy extension id');
    expect(() => parseStrategyExtensionProfile(' '.repeat(65_537))).toThrow('exceeds 64 KiB');
  });
});
