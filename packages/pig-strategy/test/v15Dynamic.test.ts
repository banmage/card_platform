import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardSuit,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import {
  DYNAMIC_MODEL_VERSION,
  analyzeDynamicPlay,
  analyzeHand,
  buildCandidateFeatures,
  buildEvidenceLog,
  conventionReliability,
  dynamicLightingBias,
  estimateFinalSheepShares,
  sampleWorlds,
  weightWorld,
  type EvidenceLog,
} from '../src/v15/dynamic';
import { DYNAMIC_SCORE } from '../src/v15/constants';

const C = encodeCard;

function context(overrides: Partial<PlayDecisionContext> & {
  readonly seat: Seat;
  readonly hand: readonly CardCode[];
  readonly legalCards: readonly CardCode[];
}): PlayDecisionContext {
  return {
    currentTrick: [],
    capturedCards: { S: [], E: [], N: [], W: [] },
    litCards: [],
    redDoubled: false,
    teamScores: { A: 0, B: 0 },
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber: 1,
    trickNumber: 1,
    firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    playedCards: [],
    handCounts: { S: 13, E: 13, N: 13, W: 13 },
    leaderSeat: 'S',
    lightingStatus: [
      { seat: 'S', submitted: true, count: 0 },
      { seat: 'E', submitted: true, count: 0 },
      { seat: 'N', submitted: true, count: 0 },
      { seat: 'W', submitted: true, count: 0 },
    ],
    revealedLights: [],
    ...overrides,
  };
}

function emptyEvidence(): EvidenceLog {
  return {
    items: [],
    hardVoids: {
      '♠': new Set<Seat>(),
      '♥': new Set<Seat>(),
      '♦': new Set<Seat>(),
      '♣': new Set<Seat>(),
    },
    softActions: [],
    conventions: [],
    version: 0,
  };
}

describe('V1.4 dynamic hand analyser', () => {
  it('is deterministic and keeps every sub-feature inside its declared range', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 14), C('♠', 13), C('♥', 13), C('♦', 14), C('♣', 10)],
      legalCards: [C('♠', 14), C('♠', 13), C('♥', 13), C('♦', 14), C('♣', 10)],
      capturedCards: { S: [C('♥', 2)], E: [], N: [], W: [] },
    });
    const first = analyzeHand(ctx);
    const second = analyzeHand(ctx);

    expect(second).toEqual(first);
    expect(first.controlScore).toBeGreaterThanOrEqual(0);
    expect(first.controlScore).toBeLessThanOrEqual(100);
    expect(first.escapeFeatures.staticEscapeScore).toBeGreaterThanOrEqual(0);
    expect(first.escapeFeatures.staticEscapeScore).toBeLessThanOrEqual(100);
    expect(first.trapFeatures.trapDanger).toBeGreaterThanOrEqual(0);
    expect(first.trapFeatures.trapDanger).toBeLessThanOrEqual(1);
    expect(first.routes.flexibilityScore).toBeGreaterThanOrEqual(0);
    expect(first.routes.flexibilityScore).toBeLessThanOrEqual(1);
    for (const suit of ['♠', '♥', '♦', '♣'] as const) {
      const profile = first.suitProfiles[suit];
      const control = first.controlBySuit[suit];
      if (control !== null) {
        expect(control).toBeGreaterThanOrEqual(0);
        expect(control).toBeLessThanOrEqual(1);
      }
      for (const value of Object.values(profile.trapFeatures)) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it('returns null control/escape for a void suit and excludes it from the mean', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 14), C('♠', 13), C('♠', 2)],
      legalCards: [C('♠', 14), C('♠', 13), C('♠', 2)],
    });
    const features = analyzeHand(ctx);
    const hearts = features.suitProfiles['♥'];
    expect(hearts.isVoid).toBe(true);
    expect(hearts.controlFeatures).toBeNull();
    expect(hearts.escapeFeatures).toBeNull();
    expect(features.controlBySuit['♥']).toBeNull();
  });

  it('does not award a perfect static escape score without low cards or voids', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 14), C('♠', 13), C('♥', 14), C('♦', 14), C('♣', 14)],
      legalCards: [C('♠', 14), C('♠', 13), C('♥', 14), C('♦', 14), C('♣', 14)],
    });
    const features = analyzeHand(ctx);
    expect(features.escapeFeatures.staticEscapeScore).toBeLessThan(100);
  });

  it('measures the consecutive chain from the current top, not any low run', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 9), C('♠', 8), C('♠', 7), C('♠', 6)],
      legalCards: [C('♠', 9), C('♠', 8), C('♠', 7), C('♠', 6)],
    });
    const features = analyzeHand(ctx);
    expect(features.suitProfiles['♠'].controlFeatures?.consecutiveControl).toBe(0);
  });

  it('does not block a non-lit high card because a lower card was lit', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♦', 14), C('♦', 11)],
      legalCards: [C('♦', 14), C('♦', 11)],
      litCards: [SHEEP],
      firstLedSuitStatus: { '♠': 'NOT_LED', '♥': 'NOT_LED', '♦': 'NOT_LED', '♣': 'NOT_LED' },
    });
    const features = analyzeHand(ctx);
    expect(features.suitProfiles['♦'].controlFeatures?.activeEntryControl).toBe(1);
  });

  it('isolates dark lights: a lit card outside my hand is not attributed to me', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♣', 14), C('♣', 13)],
      legalCards: [C('♣', 14), C('♣', 13)],
      litCards: [PIG, SHEEP, TRANSFORMER, HEART_A],
      revealedLights: [],
    });
    const features = analyzeHand(ctx);
    expect(features.keyCardFeatures.litHighCardsBySuit['♠']).toBeUndefined();
    expect(features.keyCardFeatures.keyCards.PIG_SQ.isHeldByMe).toBe(false);
    expect(features.keyCardFeatures.keyCards.PIG_SQ.revealedBy).toBeNull();
  });
});

describe('V1.4 evidence and world weighting', () => {
  it('turns a public void into HARD evidence and rejects contradicting worlds', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 2), C('♠', 3), C('♠', 4)],
      legalCards: [C('♠', 2), C('♠', 3), C('♠', 4)],
      playedCards: [
        { seat: 'S', card: C('♥', 2) },
        { seat: 'E', card: C('♠', 5) },
        { seat: 'N', card: C('♥', 3) },
        { seat: 'W', card: C('♥', 4) },
      ],
      currentTrick: [],
    });
    const evidence = buildEvidenceLog(ctx);
    expect(evidence.hardVoids['♥'].has('E')).toBe(true);

    const contradicting = {
      hands: { S: [C('♠', 2)], E: [C('♥', 9)], N: [], W: [] },
      hardConsistent: true,
    };
    const weighted = weightWorld(contradicting, evidence);
    expect(weighted.hardConsistent).toBe(false);
    expect(weighted.likelihoodWeight).toBe(0);
  });

  it('pins a revealed key card to the seat that lit it until it is played', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 2), C('♥', 2), C('♦', 2), C('♣', 2)],
      legalCards: [C('♠', 2), C('♥', 2), C('♦', 2), C('♣', 2)],
      litCards: [PIG],
      revealedLights: [{ card: PIG, seat: 'E', isAuto: false }],
      handCounts: { S: 4, E: 12, N: 12, W: 12 },
    });
    const evidence = buildEvidenceLog(ctx);
    const worlds = sampleWorlds(ctx, evidence, { sampleCount: 8 });
    for (const entry of worlds) {
      if (!entry.world.hardConsistent) continue;
      expect(entry.world.hands.E).toContain(PIG);
      expect(entry.world.hands.N).not.toContain(PIG);
      expect(entry.world.hands.W).not.toContain(PIG);
      expect(entry.world.hands.S).not.toContain(PIG);
    }
  });

  it('sampling is deterministic and never lets a hard-void seat keep that suit', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 2), C('♠', 3), C('♠', 4)],
      legalCards: [C('♠', 2), C('♠', 3), C('♠', 4)],
      playedCards: [
        { seat: 'S', card: C('♥', 2) },
        { seat: 'E', card: C('♠', 5) },
        { seat: 'N', card: C('♥', 3) },
        { seat: 'W', card: C('♥', 4) },
      ],
      handCounts: { S: 3, E: 12, N: 12, W: 12 },
    });
    const evidence = buildEvidenceLog(ctx);
    const first = sampleWorlds(ctx, evidence, { sampleCount: 6 });
    const second = sampleWorlds(ctx, evidence, { sampleCount: 6 });
    expect(second).toEqual(first);
    for (const weighted of first) {
      if (!weighted.world.hardConsistent) continue;
      expect(weighted.world.hands.E.some((card) => cardSuit(card) === '♥')).toBe(false);
    }
  });

  it('keeps a soft likelihood above the configured floor', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 2), C('♠', 3)],
      legalCards: [C('♠', 2), C('♠', 3)],
    });
    const evidence = buildEvidenceLog(ctx);
    const world = {
      hands: { S: [C('♠', 2), C('♠', 3)], E: [C('♥', 2)], N: [], W: [] },
      hardConsistent: true,
    };
    const withSoft: EvidenceLog = {
      ...evidence,
      items: [{
        evidenceId: 'soft-1',
        level: 'SOFT',
        sourceAction: {
          actionId: 'a1',
          trickIndex: 0,
          playerId: 'E',
          card: C('♥', 2),
          leadSuit: '♥',
          actionKind: 'LEAD',
          trick: [{ seat: 'E', card: C('♥', 2) }],
          scoreContext: ctx,
        },
        claim: 'soft lead',
        prior: 0.5,
        likelihoodModel: 'test',
        revocable: true,
        revokeCondition: 'test',
      }],
    };
    const weighted = weightWorld(world, withSoft);
    expect(weighted.hardConsistent).toBe(true);
    expect(weighted.likelihoodWeight).toBeGreaterThan(0);
  });

  it('does not score a convention below the 0.5 reliability gate', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♠', 2)],
      legalCards: [C('♠', 2)],
    });
    const evidence = buildEvidenceLog(ctx);
    expect(conventionReliability({
      conventionId: 'test',
      name: 'test',
      inferredContent: 'x',
      prior: 0.2,
      reliability: { alpha: 2, beta: 3 },
      applicablePlayerTypes: ['UNKNOWN'],
    })).toBeLessThan(0.5);

    const world = {
      hands: { S: [C('♠', 2)], E: [], N: [], W: [] },
      hardConsistent: true,
    };
    const action = {
      actionId: 'conv-action',
      trickIndex: 0,
      playerId: 'E' as const,
      card: C('♣', 2),
      leadSuit: '♣' as const,
      actionKind: 'LEAD' as const,
      trick: [{ seat: 'E' as const, card: C('♣', 2) }],
      scoreContext: ctx,
    };
    const withConvention: EvidenceLog = {
      ...evidence,
      conventions: [{
        conventionId: 'c1',
        name: 'c1',
        inferredContent: 'x',
        reliability: 0.4,
        sourceAction: action,
        claim: 'x',
      }],
      items: [{
        evidenceId: 'conv-1',
        level: 'CONVENTION',
        sourceAction: action,
        claim: 'x',
        prior: 0.2,
        likelihoodModel: 'test',
        revocable: true,
        revokeCondition: 'test',
        explanationSetId: 'c1',
      }],
    };
    const weighted = weightWorld(world, withConvention);
    expect(weighted.likelihoodWeight).toBe(1);
  });
});

describe('V1.4 probability and candidate features', () => {
  it('keeps probability estimates inside 0..1 and respects the slam bound', () => {
    const ctx = context({
      seat: 'S',
      hand: [C('♥', 14), C('♥', 13), C('♥', 11), C('♠', 2), C('♣', 3)],
      legalCards: [C('♥', 14), C('♥', 13), C('♥', 11), C('♠', 2), C('♣', 3)],
      handCounts: { S: 5, E: 12, N: 12, W: 12 },
    });
    const analysis = analyzeDynamicPlay(ctx, { sampleCount: 8 });
    expect(analysis.probabilities.modelVersion).toBe(DYNAMIC_MODEL_VERSION);
    expect(analysis.probabilities.pSelfSlam.value).toBeLessThanOrEqual(
      analysis.probabilities.pSelfFullHearts.value,
    );
    for (const estimate of [
      analysis.probabilities.pSelfFullHearts,
      analysis.probabilities.pSelfCapturesPig,
      analysis.probabilities.pSelfCapturesSheep,
      analysis.probabilities.pAnyOpponentFullHearts,
      analysis.probabilities.pTeammateFullHearts,
    ]) {
      expect(estimate.value).toBeGreaterThanOrEqual(0);
      expect(estimate.value).toBeLessThanOrEqual(1);
      expect(estimate.ci95[0]).toBeGreaterThanOrEqual(0);
      expect(estimate.ci95[1]).toBeLessThanOrEqual(1);
    }
  });

  it('estimates the lit sheep final owner from sampled diamond control and lengths', () => {
    const handWithAce = [
      C('♥', 13), C('♥', 12), C('♥', 11),
      C('♦', 14), C('♦', 12), C('♦', 7), C('♦', 4),
      C('♠', 2), C('♠', 3), C('♣', 2), C('♣', 3), C('♣', 4), C('♣', 5),
    ];
    const ctx = context({
      seat: 'S',
      hand: handWithAce,
      legalCards: handWithAce,
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    });
    const analysis = analyzeDynamicPlay(ctx, { sampleCount: 48 });
    expect(analysis.probabilities.pSelfCapturesSheep.value).toBeGreaterThan(0.95);
    expect(analysis.probabilities.pSelfCapturesSheep.value).toBeLessThanOrEqual(1);

    const shares = estimateFinalSheepShares(ctx, analysis.worlds);
    expect(shares.S).toBeCloseTo(
      analysis.probabilities.pSelfCapturesSheep.value,
      6,
    );
    expect(shares.S).toBeGreaterThan(0.95);
    expect(Object.values(shares).reduce((sum, value) => sum + value, 0)).toBeCloseTo(
      1,
      9,
    );

    const handWithKing = [...handWithAce];
    handWithKing[3] = C('♦', 13);
    const weakerCtx = context({
      seat: 'S',
      hand: handWithKing,
      legalCards: handWithKing,
      handCounts: { S: 13, E: 13, N: 13, W: 13 },
      litCards: [SHEEP],
      revealedLights: [{ card: SHEEP, seat: 'N', isAuto: false }],
    });
    const weaker = analyzeDynamicPlay(weakerCtx, { sampleCount: 48 });
    expect(weaker.probabilities.pSelfCapturesSheep.value).toBeLessThan(
      analysis.probabilities.pSelfCapturesSheep.value,
    );
    expect(weaker.probabilities.pSelfCapturesSheep.value).toBeGreaterThan(0);
    expect(weaker.probabilities.pSelfCapturesSheep.value).toBeLessThanOrEqual(1);
  });

  it('returns candidate features only for the legal set and marks hard-safe discards', () => {
    const ctx = context({
      seat: 'N',
      hand: [C('♠', 2), C('♦', 3), C('♣', 9)],
      legalCards: [C('♠', 2), C('♦', 3), C('♣', 9)],
      currentTrick: [
        { seat: 'S', card: C('♥', 6) },
        { seat: 'E', card: C('♥', 8) },
        { seat: 'W', card: C('♥', 10) },
      ],
      handCounts: { S: 10, E: 10, N: 3, W: 10 },
    });
    const features = analyzeHand(ctx);
    const candidates = buildCandidateFeatures(ctx, features);
    expect(new Set(candidates.map((candidate) => candidate.card))).toEqual(
      new Set(ctx.legalCards),
    );
    for (const candidate of candidates) {
      expect(candidate.exitSafetyClass).toBe('HARD_SAFE');
      expect(candidate.safetyBasis).toBe('DISCARD_CANNOT_WIN');
    }
    expect(DYNAMIC_SCORE.MIN).toBeLessThan(DYNAMIC_SCORE.MAX);
  });

  it('builds a bounded lighting bias from the same hand features', () => {
    const strongHeart = context({
      seat: 'S',
      hand: [C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♥', 2)],
      legalCards: [C('♥', 14), C('♥', 13), C('♥', 12), C('♥', 11), C('♥', 2)],
    });
    const heartFeatures = analyzeHand(strongHeart);
    expect(dynamicLightingBias(HEART_A, heartFeatures)).toBeGreaterThan(0);

    const controlContext = context({
      seat: 'S',
      hand: [C('♦', 14), C('♦', 13), C('♦', 12), C('♦', 11), C('♦', 2)],
      legalCards: [C('♦', 14), C('♦', 13), C('♦', 12), C('♦', 11), C('♦', 2)],
    });
    const controlFeatures = analyzeHand(controlContext);
    expect(dynamicLightingBias(SHEEP, controlFeatures)).toBeLessThan(0);
  });
});
