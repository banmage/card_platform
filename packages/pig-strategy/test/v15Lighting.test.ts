import { describe, expect, it } from 'vitest';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  encodeCard,
  type CardCode,
  type LightingContext,
  type TeamValues,
} from '@card-platform/pig-domain';
import { chooseLightingV15 } from '../src/v15/lighting';
import { evaluateLightingPosture } from '../src/v15/posture';
import { createStrategySession } from '../src/strategySession';
import { MatchController } from '@card-platform/pig-domain';

const C = encodeCard;

/** V1.8 §8.7 five-card convention is OFF by default; tests opt in explicitly. */
const FIVE_CARD = { fiveCardConvention: true } as const;

function ctx(
  scores: TeamValues = { A: 0, B: 0 },
  seat: LightingContext['seat'] = 'S',
  dealNumber = 1,
): LightingContext {
  return {
    seat,
    teamScores: scores,
    totalPigHeads: { A: 0, B: 0 },
    wins: { A: 0, B: 0 },
    roundNumber: 1,
    dealNumber,
    lightingStatus: [],
  };
}

function cards(codes: ReadonlyArray<readonly [Parameters<typeof C>[0], number]>): CardCode[] {
  return codes.map(([suit, rank]) => C(suit, rank));
}

describe('V1.5-lite posture', () => {
  it('covers every score band and applies the fixed merge order', () => {
    expect(evaluateLightingPosture({ A: -800, B: 0 }, 'S', 1).kind).toBe('OWN_DANGER');
    expect(evaluateLightingPosture({ A: -700, B: 0 }, 'S', 1).kind).toBe('OWN_BUFFER');
    expect(evaluateLightingPosture({ A: -600, B: 0 }, 'S', 1).kind).toBe('OWN_BUFFER');
    expect(evaluateLightingPosture({ A: 0, B: 900 }, 'S', 1).kind).toBe('OPP_SURGE');
    expect(evaluateLightingPosture({ A: 0, B: -600 }, 'S', 1).kind).toBe('OPP_BUFFER');
    expect(evaluateLightingPosture({ A: 900, B: 0 }, 'S', 1).kind).toBe('OWN_SURGE');
    expect(evaluateLightingPosture({ A: 0, B: -900 }, 'S', 1).kind).toBe('OPP_DANGER');
    expect(evaluateLightingPosture({ A: 600, B: 0 }, 'S', 1).kind).toBe('OWN_SAFE');
    expect(evaluateLightingPosture({ A: 600, B: 0 }, 'E', 1).kind).toBe('OPP_SAFE');
    expect(evaluateLightingPosture({ A: 0, B: 0 }, 'S', 1).kind).toBe('EVEN');
    expect(evaluateLightingPosture({ A: 0, B: 0 }, 'E', 1).kind).toBe('EVEN');
  });

  it('marks deal 18+ as late-deal risk', () => {
    expect(evaluateLightingPosture({ A: 0, B: 0 }, 'S', 17).lateDeal).toBe(false);
    expect(evaluateLightingPosture({ A: 0, B: 0 }, 'S', 18).lateDeal).toBe(true);
  });
});

describe('V1.5-lite lighting golden vectors', () => {
  it('lights a full-control sheep as S', () => {
    const hand = [
      SHEEP,
      C('♦', 14),
      C('♦', 13),
      C('♦', 12),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([SHEEP]);
    expect(decision.reasons.join('\n')).toContain('档位S');
  });

  it('vetoes a sheep with a two-card diamond suit', () => {
    const hand = [
      SHEEP,
      C('♦', 2),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5], ['♠', 6]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      ...cards([['♣', 2], ['♣', 3], ['♣', 4]]),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('策略否决');
  });

  it('lights AKQJ five-card hearts as S', () => {
    const hand = [
      HEART_A,
      C('♥', 13),
      C('♥', 12),
      C('♥', 11),
      C('♥', 2),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4]]),
      C('♣', 2),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([HEART_A]);
  });

  it('vetoes AKQ-without-J when hearts are exactly four', () => {
    const hand = [
      HEART_A,
      C('♥', 13),
      C('♥', 12),
      C('♥', 2),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('♥AKQ缺J');
  });

  it('lights a solo transformer with side control and a short exit suit', () => {
    const hand = [
      TRANSFORMER,
      C('♣', 2),
      C('♣', 3),
      C('♦', 14),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5], ['♦', 6], ['♦', 7], ['♦', 8]]),
      C('♠', 2),
      C('♠', 3),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([TRANSFORMER]);
  });

  it('vetoes a transfer-only transformer with ♥5+ negative hearts (V1.8 T1/T2)', () => {
    /*
     * Deal 1_4_3: North holds ♠2345 ♥3578 ♦9 ♣3 7 9 10. V1.8 §8.5 opens only
     * two transformer routes: T1 (no difficulties and clubs <= 3) and T2
     * (clubs >= 5). ♥5/♥7/♥8 are negative hearts, so neither route applies and
     * the route veto is V even though the old transfer-only heuristic lit it.
     */
    const hand = cards([
      ['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5],
      ['♥', 3], ['♥', 5], ['♥', 7], ['♥', 8],
      ['♦', 9],
      ['♣', 3], ['♣', 7], ['♣', 9], ['♣', 10],
    ]);
    const decision = chooseLightingV15(hand, ctx({ A: -190, B: -130 }, 'N', 3));
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('负分困难张');
    expect(decision.reasons.join('\n')).toContain('TRANSFORMER_NEGATIVE_HEART_VETO');
  });

  it('vetoes the four-card club transformer route with low hearts (V1.8 T1/T2)', () => {
    /*
     * Deal 1_3_2: North holds ♠27 ♥458 ♦378Q ♣56 10 Q. V1.8 T2 needs clubs
     * >= 5; four-card clubs with negative hearts is not a transformer route,
     * so the V1.5-lite low-negative exception is retired.
     */
    const hand = cards([
      ['♠', 2], ['♠', 7],
      ['♥', 4], ['♥', 5], ['♥', 8],
      ['♦', 3], ['♦', 7], ['♦', 8], ['♦', 12],
      ['♣', 5], ['♣', 6], ['♣', 10], ['♣', 12],
    ]);
    const decision = chooseLightingV15(hand, ctx({ A: -40, B: -520 }, 'N', 2));
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('负分困难张');
  });

  it('vetoes a transformer that carries other scoring cards and no club top', () => {
    const hand = [
      PIG,
      TRANSFORMER,
      C('♣', 2),
      C('♣', 3),
      ...cards([['♠', 2], ['♠', 3]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5], ['♦', 6], ['♦', 7], ['♦', 8]]),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('负分困难张');
  });

  it('vetoes a short transformer suit without a club top even with no negative goods', () => {
    const hand = [
      TRANSFORMER,
      C('♣', 2),
      C('♣', 3),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5]]),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('梅花≤3');
  });

  it('does not force a five-card transformer that carries pig and heart difficulties', () => {
    /*
     * ♠Q86 ♥A95 ♣KJ1074 ♦82: the five-card club convention used to force
     * this light. It cannot satisfy the self-drop hard condition (no negative
     * goods and clubs <= 3), so lighting would invite a ×4 capture on the pig
     * and hearts. The hand must stay dark in every score window.
     */
    const hand = cards([
      ['♠', 12], ['♠', 8], ['♠', 6],
      ['♥', 14], ['♥', 9], ['♥', 5],
      ['♣', 13], ['♣', 11], ['♣', 10], ['♣', 7], ['♣', 4],
      ['♦', 8], ['♦', 2],
    ]);
    for (const scores of [{ A: 0, B: 0 }, { A: 900, B: 0 }, { A: 0, B: -900 }]) {
      const decision = chooseLightingV15(hand, ctx(scores));
      expect(decision.cards).not.toContain(TRANSFORMER);
      expect(decision.reasons.join('\n')).toContain('亮变自己落硬条件');
    }
  });

  it('lights a long weak spade suit as S', () => {
    const hand = [
      PIG,
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5], ['♠', 6]]),
      C('♦', 14),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5], ['♦', 6]]),
      C('♣', 2),
    ];
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([PIG]);
  });

  it('lights a long-spade pig with two controlled short minors as S', () => {
    /*
     * Deal-4 shape: six spades including the pig, plus ♣AK and ♦A8 in two-card
     * suits. The side controls are tempo for emptying the short suits, not
     * liabilities, so an even score window must still allow the light.
     */
    const hand = [
      PIG,
      C('♠', 13),
      C('♠', 9),
      C('♠', 8),
      C('♠', 6),
      C('♠', 3),
      C('♣', 14),
      C('♣', 13),
      C('♦', 14),
      C('♦', 8),
      C('♥', 12),
      C('♥', 10),
      C('♥', 2),
    ];
    const decision = chooseLightingV15(hand, ctx({ A: -320, B: -410 }, 'N', 4));
    expect(decision.cards).toEqual([PIG]);
    expect(decision.reasons.join('\n')).toContain('先清短套再卖猪');
  });

  it('lights a five-spade pig with two controlled short side suits as A', () => {
    /*
     * Deal 2 shape: ♠QT532, ♥K7, ♦AJ, ♣A982. Five spades cannot use the
     * six-spade S template, and four low side exits miss the classic A
     * template. Two two-card side suits with A/K controls give a concrete
     * clear-then-sell route, so this must still light in an even window.
     */
    const hand = cards([
      ['♠', 12], ['♠', 10], ['♠', 5], ['♠', 3], ['♠', 2],
      ['♥', 13], ['♥', 7],
      ['♦', 14], ['♦', 11],
      ['♣', 14], ['♣', 9], ['♣', 8], ['♣', 2],
    ]);
    const decision = chooseLightingV15(hand, ctx({ A: -20, B: -210 }, 'N', 2));
    expect(decision.cards).toEqual([PIG]);
    expect(decision.reasons.join('\n')).toContain('两门旁门≤2张且含A/K控制');
  });

  it('vetoes a non-single pig when own side is in danger', () => {
    const hand = [
      PIG,
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5], ['♠', 6]]),
      C('♦', 14),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5], ['♦', 6]]),
      C('♣', 2),
    ];
    const decision = chooseLightingV15(hand, ctx({ A: -800, B: 0 }));
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('禁自我放大');
  });

  it('forbids lighting sheep when the opponent is surging', () => {
    const hand = [
      SHEEP,
      C('♦', 14),
      C('♦', 13),
      C('♦', 12),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    const decision = chooseLightingV15(hand, ctx({ A: 0, B: 900 }));
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('禁亮羊');
  });

  it('keeps the stronger of pig and sheep when both clear the gate', () => {
    const hand = [
      PIG,
      SHEEP,
      C('♠', 14),
      C('♠', 5),
      C('♠', 4),
      C('♠', 3),
      C('♦', 14),
      C('♦', 13),
      C('♦', 12),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      ...cards([['♣', 2], ['♣', 3]]),
    ];
    // Five spades with a side control grade B; the full-control sheep is S.
    // The generic combination review keeps only the stronger sheep.
    const decision = chooseLightingV15(hand, ctx({ A: 900, B: 0 }));
    expect(decision.cards).toHaveLength(1);
    expect(decision.cards).toEqual([SHEEP]);
    expect(decision.reasons.join('\n')).toContain('猪+羊默认不同亮');
  });

  it('keeps ordinary B-grade hearts and pigs out of an even score window', () => {
    // Four-card B structures are not covered by the five-card mandatory
    // convention, so they still need a favourable score window.
    const heartB = [
      HEART_A,
      C('♥', 13),
      ...cards([['♥', 5], ['♥', 6]]),
      C('♠', 14),
      ...cards([['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3]]),
      ...cards([['♣', 2], ['♣', 3], ['♣', 4]]),
    ];
    const pigB = [
      PIG,
      C('♠', 14),
      C('♠', 5),
      C('♠', 4),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      ...cards([['♦', 14], ['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5]]),
      C('♣', 2),
    ];

    expect(chooseLightingV15(heartB, ctx()).cards).toEqual([]);
    expect(chooseLightingV15(pigB, ctx()).cards).toEqual([]);
    expect(chooseLightingV15(heartB, ctx({ A: 900, B: 0 })).cards).toEqual([HEART_A]);
    expect(chooseLightingV15(pigB, ctx({ A: 900, B: 0 })).cards).toEqual([PIG]);
  });

  it('is deterministic for the same public input', () => {
    const hand = [
      SHEEP,
      C('♦', 14),
      C('♦', 13),
      C('♦', 12),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    expect(chooseLightingV15(hand, ctx())).toEqual(chooseLightingV15(hand, ctx()));
  });
});

describe('V1.8 five-card suit conventions', () => {
  it('is off by default: a five-card sheep does not force a light', () => {
    const hand = [
      SHEEP,
      C('♦', 14),
      C('♦', 2),
      C('♦', 3),
      C('♦', 4),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      C('♣', 2),
    ];
    // One ring, no length edge: ordinary grading is C, and an even window
    // keeps C candidates unlit.
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([]);
    expect(decision.evaluation?.recommendation).toBe('not_recommended');
  });

  it('lights a five-card sheep even with only one ring and an opponent surge', () => {
    const hand = [
      SHEEP,
      C('♦', 14),
      C('♦', 2),
      C('♦', 3),
      C('♦', 4),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      C('♣', 2),
    ];
    expect(chooseLightingV15(hand, ctx(), null, FIVE_CARD).cards).toEqual([SHEEP]);
    const surge = chooseLightingV15(hand, ctx({ A: 0, B: 900 }), null, FIVE_CARD);
    expect(surge.cards).toEqual([SHEEP]);
    expect(surge.reasons.join('\n')).toContain('五张套约定');
  });

  it('lights a five-card transformer even with other scoring cards and no club top', () => {
    const hand = [
      TRANSFORMER,
      ...cards([['♣', 2], ['♣', 3], ['♣', 4], ['♣', 5]]),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3]]),
      ...cards([['♥', 2], ['♥', 3]]),
    ];
    expect(chooseLightingV15(hand, ctx(), null, FIVE_CARD).cards).toEqual([TRANSFORMER]);
    expect(
      chooseLightingV15(hand, ctx({ A: 0, B: 900 }), null, FIVE_CARD).cards,
    ).toEqual([TRANSFORMER]);
  });

  it('does not force a five-card transformer that carries pig and heart difficulties', () => {
    const hand = cards([
      ['♠', 12], ['♠', 8], ['♠', 6],
      ['♥', 14], ['♥', 9], ['♥', 5],
      ['♣', 13], ['♣', 11], ['♣', 10], ['♣', 7], ['♣', 4],
      ['♦', 8], ['♦', 2],
    ]);
    for (const scores of [{ A: 0, B: 0 }, { A: 900, B: 0 }, { A: 0, B: -900 }]) {
      const decision = chooseLightingV15(hand, ctx(scores), null, FIVE_CARD);
      expect(decision.cards).not.toContain(TRANSFORMER);
      expect(decision.reasons.join('\n')).toContain('亮变自己落硬条件');
    }
  });

  it('vetoes a 5-3-3-2 pig with fewer than four protected side exits', () => {
    const hand = [
      PIG,
      C('♠', 14),
      C('♠', 13),
      C('♠', 11),
      C('♠', 10),
      ...cards([['♥', 14], ['♥', 13], ['♥', 12]]),
      ...cards([['♦', 14], ['♦', 13], ['♦', 12]]),
      C('♣', 14),
      C('♣', 13),
    ];
    const decision = chooseLightingV15(hand, ctx(), null, FIVE_CARD);
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('5-3-3-2');
  });

  it('lights a 5-3-3-2 pig when it has enough protected side exits', () => {
    const hand = [
      PIG,
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    const decision = chooseLightingV15(hand, ctx(), null, FIVE_CARD);
    expect(decision.cards).toEqual([PIG]);
    expect(decision.reasons.join('\n')).toContain('五张套约定');
  });

  it('keeps a five-card pig out in own danger but allows it in own buffer', () => {
    const hand = [
      PIG,
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    expect(
      chooseLightingV15(hand, ctx({ A: -800, B: 0 }), null, FIVE_CARD).cards,
    ).toEqual([]);
    expect(
      chooseLightingV15(hand, ctx({ A: -600, B: 0 }), null, FIVE_CARD).cards,
    ).toEqual([PIG]);
  });

  it('lights five-card hearts in an even window but not in own danger', () => {
    const hand = [
      HEART_A,
      C('♥', 13),
      ...cards([['♥', 5], ['♥', 6], ['♥', 7]]),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3]]),
      ...cards([['♣', 2], ['♣', 3]]),
    ];
    expect(chooseLightingV15(hand, ctx(), null, FIVE_CARD).cards).toEqual([HEART_A]);
    expect(
      chooseLightingV15(hand, ctx({ A: -800, B: 0 }), null, FIVE_CARD).cards,
    ).toEqual([]);
  });

  it('keeps two mandatory five-card lights through combination review', () => {
    const hand = [
      PIG,
      SHEEP,
      ...cards([['♠', 14], ['♠', 2], ['♠', 3], ['♠', 4]]),
      ...cards([['♦', 14], ['♦', 2], ['♦', 3], ['♦', 4]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
    ];
    const decision = chooseLightingV15(hand, ctx(), null, FIVE_CARD);
    expect(decision.cards).toHaveLength(2);
    expect(decision.cards).toEqual(expect.arrayContaining([PIG, SHEEP]));
    expect(decision.reasons.join('\n')).toContain('保留双亮');
  });

  it('keeps mandatory five-card pig and hearts together', () => {
    const hand = [
      PIG,
      HEART_A,
      ...cards([['♠', 14], ['♠', 2], ['♠', 3], ['♠', 4]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4], ['♥', 5]]),
      ...cards([['♦', 2], ['♦', 3]]),
      C('♣', 2),
    ];
    const decision = chooseLightingV15(hand, ctx(), null, FIVE_CARD);
    expect(decision.cards).toEqual(expect.arrayContaining([PIG, HEART_A]));
    expect(decision.reasons.join('\n')).toContain('猪+红均为五张套强制亮');
  });
});

describe('V1.8 route, auto-reveal and guardrail behaviour', () => {
  it('falls through from route-one V to route-two sell ♥A (L-AC-16/G-11)', () => {
    const noSell = [
      HEART_A,
      C('♥', 13),
      C('♥', 12),
      C('♥', 2),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4]]),
      ...cards([['♣', 2], ['♣', 3]]),
    ];
    const noSellDecision = chooseLightingV15(noSell, ctx());
    expect(noSellDecision.cards).toEqual([]);
    expect(noSellDecision.reasons.join('\n')).toContain('♥AKQ缺J');

    const withSell = [
      HEART_A,
      C('♥', 13),
      C('♥', 12),
      C('♥', 2),
      C('♠', 14),
      ...cards([['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4]]),
      ...cards([['♣', 2], ['♣', 3]]),
    ];
    const withSellEvaluation = chooseLightingV15(withSell, ctx()).evaluation;
    const sellCandidate = withSellEvaluation?.candidates.find(({ card }) => card === HEART_A);
    expect(sellCandidate?.route).toBe('sellHeartAce');
    expect(sellCandidate?.grade).toBe('B');
    expect(
      chooseLightingV15(withSell, ctx({ A: 900, B: 0 })).cards,
    ).toEqual([HEART_A]);
  });

  it('marks the auto-reveal three states and exposes forced cards (L-AC-06~08)', () => {
    const hand = [SHEEP, PIG, C('♦', 14), C('♦', 13), C('♦', 12), C('♦', 2), C('♦', 3),
      C('♠', 2), C('♠', 3), C('♠', 4), C('♥', 2), C('♥', 3), C('♣', 2)];

    const autoCtx: LightingContext = {
      ...ctx(),
      lightingStatus: [
        { seat: 'S', submitted: false, count: 0 },
        { seat: 'E', submitted: true, count: 1 },
        { seat: 'N', submitted: true, count: 1 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    };
    const auto = chooseLightingV15(hand, autoCtx);
    expect(auto.evaluation?.autoReveal.certainty).toBe('CERTAIN_AUTO');
    expect(auto.evaluation?.autoReveal.forcedAutoCards).toEqual([PIG]);
    expect(auto.evaluation?.effectiveCards).toEqual(expect.arrayContaining([SHEEP, PIG]));

    const noAutoCtx: LightingContext = {
      ...ctx(),
      lightingStatus: [
        { seat: 'S', submitted: false, count: 0 },
        { seat: 'E', submitted: true, count: 0 },
        { seat: 'N', submitted: true, count: 0 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    };
    expect(chooseLightingV15(hand, noAutoCtx).evaluation?.autoReveal.certainty)
      .toBe('CERTAIN_NO_AUTO');

    const possibleCtx: LightingContext = {
      ...ctx(),
      lightingStatus: [
        { seat: 'S', submitted: false, count: 0 },
        { seat: 'E', submitted: true, count: 1 },
        { seat: 'N', submitted: false, count: 0 },
        { seat: 'W', submitted: true, count: 0 },
      ],
    };
    const possible = chooseLightingV15(hand, possibleCtx).evaluation?.autoReveal;
    expect(possible?.certainty).toBe('POSSIBLE');
    expect(possible?.autoRevealProbability).toBeUndefined();
    expect(possible?.ci).toEqual([0, 1]);
  });

  it('downgrades a single ♠Q in the second/third seat and keeps null un-downgraded', () => {
    const hand = [
      PIG,
      ...cards([['♥', 2], ['♥', 3], ['♥', 4], ['♥', 5]]),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5]]),
      ...cards([['♣', 2], ['♣', 3], ['♣', 4], ['♣', 5]]),
    ];
    const danger = ctx({ A: 0, B: -900 });
    const unknown = chooseLightingV15(hand, { ...danger, firstLeader: null, leadOrderPosition: null });
    expect(unknown.cards).toEqual([PIG]);
    expect(unknown.evaluation?.leaderUnknown).toBe(true);

    // Direct callers may omit the optional leader fields entirely. That is
    // still "unknown", not a silently known leader.
    const omitted = chooseLightingV15(hand, danger);
    expect(omitted.cards).toEqual([PIG]);
    expect(omitted.evaluation?.leaderUnknown).toBe(true);
    expect(omitted.reasons.join('\n')).toContain('首引者未知');

    const second = chooseLightingV15(hand, {
      ...danger,
      firstLeader: 'E',
      leadOrderPosition: 2,
    });
    expect(second.cards).toEqual([]);
    expect(second.reasons.join('\n')).toContain('顺位降档');
  });

  it('uses three recommended lights only in own danger and never cuts mandatory lights', () => {
    const hand = [SHEEP, PIG, HEART_A, TRANSFORMER,
      C('♦', 14), C('♦', 13), C('♦', 12), C('♦', 2), C('♦', 3), C('♦', 4),
      C('♠', 2), C('♠', 3), C('♥', 2)];
    const danger = chooseLightingV15(hand, ctx({ A: -900, B: 0 }), null, {
      fiveCardConvention: true,
    });
    expect(danger.evaluation?.maxRecommendedCount).toBe(3);
    const even = chooseLightingV15(hand, ctx(), null, { fiveCardConvention: true });
    expect(even.evaluation?.maxRecommendedCount).toBe(2);
  });

  it('splits transformer T1 and T2 routes (L-AC-23/G-12~14)', () => {
    const t1Solo = [TRANSFORMER, C('♣', 2), C('♣', 3), C('♦', 14),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5], ['♦', 6], ['♦', 7], ['♦', 8]]),
      C('♠', 2), C('♠', 3)];
    expect(chooseLightingV15(t1Solo, ctx()).cards).toEqual([TRANSFORMER]);

    const t1ZeroHearts = [TRANSFORMER, C('♣', 2), C('♣', 3),
      C('♥', 2), C('♥', 3), C('♦', 14),
      ...cards([['♦', 2], ['♦', 3], ['♦', 4], ['♦', 5], ['♦', 6]]),
      C('♠', 2), C('♠', 3)];
    expect(chooseLightingV15(t1ZeroHearts, ctx()).cards).toEqual([TRANSFORMER]);

    const t2 = [TRANSFORMER, C('♣', 14), C('♣', 13), C('♣', 2), C('♣', 3),
      C('♥', 2), C('♥', 3), C('♥', 4), C('♦', 2), C('♦', 3),
      C('♠', 14), C('♠', 2), C('♠', 3)];
    const t2Decision = chooseLightingV15(t2, ctx({ A: 900, B: 0 }));
    expect(t2Decision.cards).toEqual([TRANSFORMER]);
    expect(t2Decision.evaluation?.candidates.find(({ card }) => card === TRANSFORMER)?.route)
      .toBe('longTransformer');
  });
});

describe('v15-core session', () => {
  it('exposes implementation-specific identity and falls back without public context', async () => {
    const session = await createStrategySession(null, 'v15-core');
    expect(session.strategyId).toBe('v15-core');
    expect(session.strategyVersion).toBe('1.0.0');
    expect(session.configurationHash).toMatch(/^[a-f\d]{64}$/);

    const hand = [SHEEP, C('♦', 2)];
    const decision = session.chooseLighting(hand);
    expect(decision.reasons.join('\n')).toContain('v15-core 回退 baseline');
  });

  it('uses v15 lighting when public context is present', async () => {
    const session = await createStrategySession(null, 'v15-core');
    const hand = [
      SHEEP,
      C('♦', 14),
      C('♦', 13),
      C('♦', 12),
      ...cards([['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      C('♣', 2),
      C('♣', 3),
    ];
    const decision = session.chooseLighting(hand, ctx());
    expect(decision.cards).toEqual([SHEEP]);
    expect(decision.reasons.join('\n')).toContain('V1.8');
  });

  it('keeps baseline and v15 configuration hashes distinct', async () => {
    const baseline = await createStrategySession(null, 'baseline');
    const v15 = await createStrategySession(null, 'v15-core');
    expect(baseline.configurationHash).not.toBe(v15.configurationHash);
  });

  it('runs a full four-AI match without illegal lighting decisions', async () => {
    const session = await createStrategySession(null, 'v15-core');
    const match = await MatchController.create({
      mode: 'FOUR_AI',
      seed: '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
      dealLimit: 1,
      strategy: session,
    });
    const result = await match.automateMatch();
    expect(result.phase).toBe('MATCH_END');
    expect(result.strategyId).toBe('v15-core');
    expect(result.strategyVersion).toBe('1.0.0');
  }, 20_000);
});
