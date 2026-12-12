import { describe, expect, it } from 'vitest';
import {
  ALL_CARDS,
  PIG,
  SHEEP,
  SEATS,
  TRANSFORMER,
  calculateDealScore,
  cardLabel,
  encodeCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  compareCandidateValues,
  evaluateCandidateCards,
  evaluateKeyCardTradeoffs,
  formatKeyCardTradeoff,
  formatValueJudgment,
  judgeOutlook,
  projectScoreOutlook,
  type CandidateValue,
} from '../src/valueJudgment';

const C = encodeCard;
const HEARTS = Array.from({ length: 13 }, (_, index) => C('♥', index + 2));
/** Ranks 5..A: -200 points without triggering the full-red +200 adjustment. */
const NEGATIVE_HEARTS = HEARTS.slice(3);
const NON_SCORING = ALL_CARDS.filter((card) =>
  !HEARTS.includes(card) && card !== PIG && card !== SHEEP && card !== TRANSFORMER
);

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
    ...overrides,
  };
}

function dealCaptures(): Record<Seat, CardCode[]> {
  /*
   * A non-slam, non-threshold distribution of the whole deck:
   * - S: every heart and the pig, plus the transformer (so it multiplies
   *   rather than scoring as a solo transformer);
   * - E: the sheep;
   * - N/W: only plain cards.
   */
  const captures: Record<Seat, CardCode[]> = {
    S: [...HEARTS, PIG, TRANSFORMER],
    E: [SHEEP],
    N: [],
    W: [...NON_SCORING],
  };
  while (captures.N.length < captures.W.length) {
    const card = captures.W.pop();
    if (card === undefined) throw new Error('Test deck exhausted');
    captures.N.push(card);
  }
  return captures;
}

function captureDistinctCards(captures: Record<Seat, CardCode[]>): void {
  const seen = new Set<CardCode>();
  for (const seat of SEATS) {
    for (const card of captures[seat]) {
      if (seen.has(card)) throw new Error(`Duplicate test card ${cardLabel(card)}`);
      seen.add(card);
    }
  }
  if (seen.size !== ALL_CARDS.length) throw new Error('Test capture distribution is not a full deck');
}

function candidate(overrides: Partial<CandidateValue>): CandidateValue {
  const fallback = judgeOutlook(
    projectScoreOutlook(context({
      seat: 'N',
      hand: [C('♦', 2)],
      legalCards: [C('♦', 2)],
    }), { S: [], E: [], N: [], W: [] }),
    'A',
  );
  return {
    card: C('♦', 2),
    label: '♦2',
    expectedUtility: 0,
    expectedTeamScore: 0,
    expectedOpponentScore: 0,
    ownBankruptProbability: 0,
    opponentBankruptProbability: 0,
    ownImmortalProbability: 0,
    opponentImmortalProbability: 0,
    winnerProbabilities: { S: 0, E: 0, N: 1, W: 0 },
    byWinner: {},
    bestCase: fallback,
    worstCase: fallback,
    ...overrides,
  };
}

describe('value judgment', () => {
  it('reconstructs an ordinary deal score from the captured piles', () => {
    const captures = dealCaptures();
    captureDistinctCards(captures);
    const originalHands: Record<Seat, CardCode[]> = { S: [], E: [], N: [], W: [] };
    SEATS.forEach((seat, index) => {
      originalHands[seat].push(...ALL_CARDS.slice(index * 13, (index + 1) * 13));
    });
    const expected = calculateDealScore(captures, originalHands, []);
    expect(expected.isSlam).toBe(false);

    const outlook = projectScoreOutlook(
      context({
        seat: 'S',
        hand: [C('♦', 2)],
        legalCards: [C('♦', 2)],
        teamScores: { A: 120, B: -40 },
      }),
      captures,
    );

    expect(outlook.dealScores).toEqual(expected.teams);
    expect(outlook.teamScores).toEqual({
      A: 120 + expected.teams.A,
      B: -40 + expected.teams.B,
    });
    expect(outlook.settlement).toBeNull();
    expect(outlook.result).toBe('UNSETTLED');
  });

  it('detects a threshold bankruptcy and scores it from the acting team', () => {
    const captures: Record<Seat, CardCode[]> = {
      S: [...NEGATIVE_HEARTS, PIG, TRANSFORMER],
      E: [SHEEP],
      N: [],
      W: [],
    };
    const outlook = projectScoreOutlook(
      context({
        seat: 'S',
        hand: [C('♦', 2)],
        legalCards: [C('♦', 2)],
        teamScores: { A: -400, B: 0 },
      }),
      captures,
    );

    expect(outlook.teamScores.A).toBe(-1_000);
    expect(outlook.status.A).toBe('BANKRUPT');
    expect(outlook.settlement?.reason).toBe('THRESHOLD');
    expect(outlook.settlement?.status.A).toBe('BANKRUPT');
    expect(outlook.settlement?.pigHeads).toEqual({ A: 1, B: 0 });
    expect(outlook.result).toBe('B_WIN');

    const judgment = judgeOutlook(outlook, 'A');
    expect(judgment.ownStatus).toBe('BANKRUPT');
    // Team B holds the sheep, so the margin is -1000 - 100 = -1100.
    expect(judgment.scoreMargin).toBe(-1_100);
    expect(judgment.pigHeadMargin).toBe(1);
    expect(judgment.labels).toContain('己方破产');
    expect(judgment.labels).toContain('本局负');
    expect(judgment.labels).toContain('猪头落后1');
    expect(judgment.utility).toBe(-2_500);
  });

  it('replaces the small score with slam scores and marks the slam settlement', () => {
    const captures: Record<Seat, CardCode[]> = {
      S: [...HEARTS, PIG, SHEEP, TRANSFORMER],
      E: [],
      N: [],
      W: [],
    };
    const outlook = projectScoreOutlook(
      context({
        seat: 'S',
        hand: [C('♦', 2)],
        legalCards: [C('♦', 2)],
        teamScores: { A: 500, B: 500 },
      }),
      captures,
    );

    expect(outlook.slamSeat).toBe('S');
    expect(outlook.dealScores).toEqual({ A: 0, B: 0 });
    expect(outlook.teamScores).toEqual({ A: 990, B: -1_000 });
    expect(outlook.status).toEqual({ A: null, B: 'BANKRUPT' });
    expect(outlook.settlement?.reason).toBe('SLAM');
    expect(outlook.settlement?.result).toBe('A_WIN');
    expect(outlook.settlement?.pigHeads).toEqual({ A: 0, B: 1 });
    expect(outlook.result).toBe('A_WIN');
  });

  it('values the sheep as worth fighting for and the pig as a liability', () => {
    const base = context({
      seat: 'N',
      hand: [C('♦', 2)],
      legalCards: [C('♦', 2)],
    });
    const tradeoffs = evaluateKeyCardTradeoffs(base, { cards: [SHEEP, PIG] });
    const sheep = tradeoffs.find((tradeoff) => tradeoff.card === SHEEP);
    const pig = tradeoffs.find((tradeoff) => tradeoff.card === PIG);

    expect(sheep).toBeDefined();
    expect(pig).toBeDefined();
    expect(sheep?.swingForUs).toBeGreaterThan(0);
    expect(pig?.swingForUs).toBeLessThan(0);
    expect(sheep?.ifWeCapture.team).toBe('A');
    expect(sheep?.ifTheyCapture.team).toBe('A');
    expect(sheep?.captureSeat === 'N' || sheep?.captureSeat === 'S').toBe(true);
    expect(sheep?.opponentSeat === 'E' || sheep?.opponentSeat === 'W').toBe(true);
  });

  it('flags when letting the opponent take a key card can bankrupt them', () => {
    const captures: Record<Seat, CardCode[]> = {
      S: [],
      E: [...NEGATIVE_HEARTS],
      N: [],
      W: [],
    };
    const [tradeoff] = evaluateKeyCardTradeoffs(
      context({
        seat: 'N',
        hand: [C('♦', 2)],
        legalCards: [C('♦', 2)],
        capturedCards: captures,
        teamScores: { A: 0, B: -700 },
      }),
      { cards: [PIG] },
    );

    expect(tradeoff.bankruptsOpponent).toBe(true);
    expect(tradeoff.bankruptsSelf).toBe(false);
    expect(tradeoff.ifTheyCapture.opponentStatus).toBe('BANKRUPT');
  });

  it('flags when taking a key card would bankrupt our own team', () => {
    const captures: Record<Seat, CardCode[]> = {
      S: [...NEGATIVE_HEARTS],
      E: [],
      N: [],
      W: [],
    };
    const [tradeoff] = evaluateKeyCardTradeoffs(
      context({
        seat: 'N',
        hand: [C('♦', 2)],
        legalCards: [C('♦', 2)],
        capturedCards: captures,
        teamScores: { A: -700, B: 0 },
      }),
      { cards: [PIG] },
    );

    expect(tradeoff.bankruptsSelf).toBe(true);
    expect(tradeoff.bankruptsOpponent).toBe(false);
    expect(tradeoff.ifWeCapture.ownStatus).toBe('BANKRUPT');
  });

  it('ranks taking the sheep above ducking when the opponent is winning the trick', () => {
    const ctx = context({
      seat: 'N',
      hand: [C('♦', 14), C('♦', 3)],
      legalCards: [C('♦', 14), C('♦', 3)],
      currentTrick: [
        { seat: 'E', card: SHEEP } satisfies TrickPlay,
        { seat: 'S', card: C('♦', 2) } satisfies TrickPlay,
      ],
      handCounts: { S: 1, E: 1, N: 2, W: 1 },
      playedCards: [
        { seat: 'E', card: SHEEP },
        { seat: 'S', card: C('♦', 2) },
      ],
    });
    const values = evaluateCandidateCards(ctx, { objective: 'MAX_GAIN' });
    const ace = values.find((value) => value.card === C('♦', 14));
    const low = values.find((value) => value.card === C('♦', 3));

    expect(values[0].card).toBe(C('♦', 14));
    expect(ace?.expectedTeamScore).toBe(100);
    expect(low?.expectedTeamScore).toBe(0);
    expect(ace?.expectedUtility).toBeGreaterThan(low?.expectedUtility ?? 0);
  });

  it('applies objectives lexicographically', () => {
    const highScore = candidate({ expectedTeamScore: 900, expectedUtility: 100 });
    const lowScore = candidate({ expectedTeamScore: 500, expectedUtility: 900 });
    expect(compareCandidateValues(highScore, lowScore, 'MAX_GAIN')).toBeLessThan(0);
    expect(compareCandidateValues(highScore, lowScore, 'BALANCED')).toBeGreaterThan(0);

    const safe = candidate({ ownBankruptProbability: 0.05, expectedUtility: -100 });
    const risky = candidate({ ownBankruptProbability: 0.4, expectedUtility: 1_000 });
    expect(compareCandidateValues(safe, risky, 'MIN_LOSS')).toBeLessThan(0);
    expect(compareCandidateValues(risky, safe, 'MIN_LOSS')).toBeGreaterThan(0);

    const pressure = candidate({ opponentBankruptProbability: 0.3 });
    const passive = candidate({ opponentBankruptProbability: 0.1 });
    expect(compareCandidateValues(pressure, passive, 'BANKRUPT_OPPONENT')).toBeLessThan(0);
    expect(compareCandidateValues(passive, pressure, 'BANKRUPT_OPPONENT')).toBeGreaterThan(0);
  });

  it('formats judgments and tradeoffs for reports', () => {
    const outlook = projectScoreOutlook(
      context({
        seat: 'S',
        hand: [C('♦', 2)],
        legalCards: [C('♦', 2)],
        teamScores: { A: 100, B: 0 },
      }),
      { S: [SHEEP], E: [], N: [], W: [] },
    );
    const judgmentText = formatValueJudgment(judgeOutlook(outlook, 'A'));
    expect(judgmentText).toContain('效用');
    expect(judgmentText).toContain('分差+200');

    const [tradeoff] = evaluateKeyCardTradeoffs(
      context({ seat: 'N', hand: [C('♦', 2)], legalCards: [C('♦', 2)] }),
      { cards: [SHEEP] },
    );
    const tradeoffText = formatKeyCardTradeoff(tradeoff);
    expect(tradeoffText).toContain('羊');
    expect(tradeoffText).toContain('我方拿');
    expect(tradeoffText).toContain('对方拿');
  });
});
