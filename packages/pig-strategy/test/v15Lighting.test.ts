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

  it('lights a transfer-only transformer on a no-honour hand with a singleton side suit', () => {
    /*
     * Deal 1_4_3: North holds ♠2345 ♥3578 ♦9 ♣3 7 9 10. There is no A/K/Q/J
     * anywhere, so North can never be forced onto the lead and can shed ♣10
     * onto the first diamond trick won by an opponent (singleton ♦9 creates
     * the void). Low hearts are not blockers for this transfer-only route;
     * keeping the transformer dark gives up a free ×4 donation to East.
     */
    const hand = cards([
      ['♠', 2], ['♠', 3], ['♠', 4], ['♠', 5],
      ['♥', 3], ['♥', 5], ['♥', 7], ['♥', 8],
      ['♦', 9],
      ['♣', 3], ['♣', 7], ['♣', 9], ['♣', 10],
    ]);
    const decision = chooseLightingV15(hand, ctx({ A: -190, B: -130 }, 'N', 3));
    expect(decision.cards).toEqual([TRANSFORMER]);
    expect(decision.reasons.join('\n')).toContain('转出路线');
  });

  it('lights the 1_3_2 transformer with low hearts and a four-card club suit', () => {
    /*
     * Deal 1_3_2: North holds ♠27 ♥458 ♦378Q ♣56 10 Q, team scores A=-40,
     * B=-520. The old veto counted two low hearts as "negative difficulties"
     * and passed the light. Those hearts are only -10 each and North has no A/K,
     * so a worst-case self-capture is bounded; the four-card club suit headed
     * by ♣Q gives a transfer route and turns any opponent capture into ×4.
     */
    const hand = cards([
      ['♠', 2], ['♠', 7],
      ['♥', 4], ['♥', 5], ['♥', 8],
      ['♦', 3], ['♦', 7], ['♦', 8], ['♦', 12],
      ['♣', 5], ['♣', 6], ['♣', 10], ['♣', 12],
    ]);
    const decision = chooseLightingV15(hand, ctx({ A: -40, B: -520 }, 'N', 2));
    expect(decision.cards).toEqual([TRANSFORMER]);
    expect(decision.reasons.join('\n')).toContain('梅花4~5张含变帽');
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
    expect(decision.reasons.join('\n')).toContain('两门旁门≤2张且均含A/K控制');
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
      C('♦', 14),
      C('♦', 13),
      C('♦', 12),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
      ...cards([['♣', 2], ['♣', 3]]),
    ];
    // Neither suit reaches five cards, so both are ordinary B/S candidates and
    // the generic combination review keeps only the stronger sheep.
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

describe('V1.5-lite five-card suit conventions', () => {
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
    expect(chooseLightingV15(hand, ctx()).cards).toEqual([SHEEP]);
    const surge = chooseLightingV15(hand, ctx({ A: 0, B: 900 }));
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
    expect(chooseLightingV15(hand, ctx()).cards).toEqual([TRANSFORMER]);
    expect(chooseLightingV15(hand, ctx({ A: 0, B: 900 })).cards).toEqual([TRANSFORMER]);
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
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual([]);
    expect(decision.reasons.join('\n')).toContain('5332');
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
    const decision = chooseLightingV15(hand, ctx());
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
    expect(chooseLightingV15(hand, ctx({ A: -800, B: 0 })).cards).toEqual([]);
    expect(chooseLightingV15(hand, ctx({ A: -600, B: 0 })).cards).toEqual([PIG]);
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
    expect(chooseLightingV15(hand, ctx()).cards).toEqual([HEART_A]);
    expect(chooseLightingV15(hand, ctx({ A: -800, B: 0 })).cards).toEqual([]);
  });

  it('keeps two mandatory five-card lights through combination review', () => {
    const hand = [
      PIG,
      SHEEP,
      ...cards([['♠', 14], ['♠', 2], ['♠', 3], ['♠', 4]]),
      ...cards([['♦', 14], ['♦', 2], ['♦', 3], ['♦', 4]]),
      ...cards([['♥', 2], ['♥', 3], ['♥', 4]]),
    ];
    const decision = chooseLightingV15(hand, ctx());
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
    const decision = chooseLightingV15(hand, ctx());
    expect(decision.cards).toEqual(expect.arrayContaining([PIG, HEART_A]));
    expect(decision.reasons.join('\n')).toContain('猪+红均为五张套强制亮');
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
    expect(decision.reasons.join('\n')).toContain('V1.5-lite');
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
