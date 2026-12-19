import {
  KEY_CARDS,
  KEY_CARD_NAMES,
  SEATS,
  cardLabel,
  encodeCard,
  settleRoundAfterDeal,
  slamRoundScores,
  teamForSeat,
  teamStatuses,
  type CardCode,
  type PlayDecisionContext,
  type RoundSettlement,
  type Seat,
  type Team,
  type TeamStatus,
  type TeamStatuses,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  isTeammate,
  knownPlayedSet,
  projectTrickWinner,
  projectedSeatScore,
} from './v15/evaluate';

/** All hearts are needed to detect a full-red collection or a slam. */
const HEARTS: readonly CardCode[] = Array.from(
  { length: 13 },
  (_, index) => encodeCard('♥', index + 2),
);

export type ValueObjective =
  | 'BALANCED'
  | 'MAX_GAIN'
  | 'MIN_LOSS'
  | 'BANKRUPT_OPPONENT';

export interface ValueJudgmentConfig {
  /** Weight of the raw final-score margin (own minus opponent). */
  readonly scoreWeight: number;
  /** Penalty per pig-head behind (own heads minus opponent heads). */
  readonly pigHeadWeight: number;
  /** Bonus for winning the round settlement. */
  readonly winBonus: number;
  /** Penalty for losing the round settlement. */
  readonly lossPenalty: number;
  /** Bonus when our team reaches +1000 (成仙). */
  readonly immortalBonus: number;
  /** Penalty when our team reaches -1000 (破产). */
  readonly bankruptPenalty: number;
  /** Bonus when the opponent reaches -1000 (破产). */
  readonly opponentBankruptBonus: number;
  /** Penalty when the opponent reaches +1000 (成仙). */
  readonly opponentImmortalPenalty: number;
  /** Extra penalty for overshooting a ±1000 boundary. */
  readonly riskAversion: number;
}

export const DEFAULT_VALUE_JUDGMENT_CONFIG: ValueJudgmentConfig = Object.freeze({
  scoreWeight: 1,
  pigHeadWeight: 100,
  winBonus: 300,
  lossPenalty: 300,
  immortalBonus: 1_000,
  bankruptPenalty: 1_000,
  opponentBankruptBonus: 1_000,
  opponentImmortalPenalty: 1_000,
  riskAversion: 0.5,
});

export interface ScoreProjectionOptions {
  /** Deal limit used for the final DEAL_LIMIT check. Defaults to 20. */
  readonly dealLimit?: number;
  /** Deal number used for the final DEAL_LIMIT check. */
  readonly dealNumber?: number;
}

export interface ValueJudgmentOptions extends ScoreProjectionOptions {
  readonly config?: Partial<ValueJudgmentConfig>;
}

/** Team-level scoring projection if the deal ended with the given captures. */
export interface ScoreOutlook {
  readonly scoresBefore: TeamValues;
  /** This deal's small score. Zero for a slam, matching `DealScore.teams`. */
  readonly dealScores: TeamValues;
  /** Cumulative team scores after this deal (or slam replacement scores). */
  readonly teamScores: TeamValues;
  readonly status: TeamStatuses;
  readonly settlement: RoundSettlement | null;
  readonly result: RoundSettlement['result'] | 'UNSETTLED';
  readonly pigHeads: TeamValues;
  readonly slamSeat: Seat | null;
  readonly slamAllLit: boolean;
}

export interface ValueJudgment {
  readonly outlook: ScoreOutlook;
  readonly team: Team;
  readonly scoreMargin: number;
  readonly pigHeadMargin: number;
  readonly ownStatus: TeamStatus;
  readonly opponentStatus: TeamStatus;
  readonly utility: number;
  readonly labels: readonly string[];
}

export interface KeyCardTradeoff {
  readonly card: CardCode;
  readonly label: string;
  /** Current captured owner, or null when the card is still unresolved. */
  readonly currentOwner: Seat | null;
  readonly ifWeCapture: ValueJudgment;
  readonly captureSeat: Seat;
  /** Our value when the opponent captures the card with its best seat. */
  readonly ifTheyCapture: ValueJudgment;
  readonly opponentSeat: Seat;
  /** Positive means we prefer our team to capture it; negative means let it go. */
  readonly swingForUs: number;
  /** Capturing the card can push the opponent to -1000. */
  readonly bankruptsOpponent: boolean;
  /** Capturing the card can push our team to -1000. */
  readonly bankruptsSelf: boolean;
}

export interface CandidateValue {
  readonly card: CardCode;
  readonly label: string;
  readonly expectedUtility: number;
  readonly expectedTeamScore: number;
  readonly expectedOpponentScore: number;
  readonly ownBankruptProbability: number;
  readonly opponentBankruptProbability: number;
  readonly ownImmortalProbability: number;
  readonly opponentImmortalProbability: number;
  readonly winnerProbabilities: Readonly<Record<Seat, number>>;
  readonly byWinner: Readonly<Partial<Record<Seat, ValueJudgment>>>;
  readonly bestCase: ValueJudgment;
  readonly worstCase: ValueJudgment;
}

export interface CandidateValueOptions extends ValueJudgmentOptions {
  readonly objective?: ValueObjective;
}

export interface KeyCardTradeoffOptions extends ValueJudgmentOptions {
  /** Defaults to every unresolved key card. */
  readonly cards?: readonly CardCode[];
}

function otherTeam(team: Team): Team {
  return team === 'A' ? 'B' : 'A';
}

function isSlamCapture(cards: readonly CardCode[]): boolean {
  return KEY_CARDS.every((card) => cards.includes(card)) &&
    HEARTS.every((card) => cards.includes(card));
}

function emptyTeamValues(): TeamValues {
  return { A: 0, B: 0 };
}

function addScores(left: TeamValues, right: TeamValues): TeamValues {
  return { A: left.A + right.A, B: left.B + right.B };
}

function copyCaptures(
  captures: Readonly<Record<Seat, readonly CardCode[]>>,
): Record<Seat, CardCode[]> {
  return {
    S: [...captures.S],
    E: [...captures.E],
    N: [...captures.N],
    W: [...captures.W],
  };
}

function capturesWithCard(
  captures: Readonly<Record<Seat, readonly CardCode[]>>,
  card: CardCode,
  seat: Seat,
): Record<Seat, CardCode[]> {
  const result = copyCaptures(captures);
  for (const holder of SEATS) {
    result[holder] = result[holder].filter((held) => held !== card);
  }
  if (!result[seat].includes(card)) result[seat].push(card);
  return result;
}

function capturesWithTrick(
  captures: Readonly<Record<Seat, readonly CardCode[]>>,
  trick: readonly TrickPlay[],
  winner: Seat,
): Record<Seat, CardCode[]> {
  const result = copyCaptures(captures);
  for (const play of trick) {
    if (!result[winner].includes(play.card)) result[winner].push(play.card);
  }
  return result;
}

function maxBy<T>(values: readonly T[], score: (value: T) => number): T {
  if (values.length === 0) throw new RangeError('Cannot take max of an empty list');
  return values.reduce((best, value) => (score(value) > score(best) ? value : best));
}

function minBy<T>(values: readonly T[], score: (value: T) => number): T {
  if (values.length === 0) throw new RangeError('Cannot take min of an empty list');
  return values.reduce((best, value) => (score(value) < score(best) ? value : best));
}

/**
 * Projects the final team scores and the round settlement from the known
 * captured cards.
 *
 * This mirrors `finishDeal`:
 * - a slam replaces the round small score with +990/-1200 or +1600/-990 before settlement;
 * - otherwise the projected deal score is added to the score before the deal;
 * - a threshold or deal-limit settlement then distributes pig heads.
 *
 * The per-seat projection intentionally reuses `projectedSeatScore`, so it
 * shares that helper's public-information assumption: the conditional
 * pig-lighter -200 adjustment cannot be derived for other seats before the
 * deal is complete.
 */
export function projectScoreOutlook(
  context: PlayDecisionContext,
  capturedCards: Readonly<Record<Seat, readonly CardCode[]>>,
  options: ScoreProjectionOptions = {},
): ScoreOutlook {
  const scoresBefore = context.teamScores
    ? { ...context.teamScores }
    : emptyTeamValues();
  const lit = new Set(context.litCards);
  const slamSeat = SEATS.find((seat) => isSlamCapture(capturedCards[seat])) ?? null;
  const slamAllLit = KEY_CARDS.every((card) => lit.has(card));

  const projectedDealScores = emptyTeamValues();
  for (const seat of SEATS) {
    projectedDealScores[teamForSeat(seat)] += projectedSeatScore(
      capturedCards[seat],
      lit,
      context.redDoubled,
    );
  }

  const dealScores = slamSeat ? emptyTeamValues() : projectedDealScores;
  const teamScores = slamSeat
    ? slamRoundScores(slamSeat, slamAllLit)
    : addScores(scoresBefore, projectedDealScores);
  const dealNumber = options.dealNumber ?? context.dealNumber ?? 1;
  const dealLimit = options.dealLimit ?? 20;
  const settlement = settleRoundAfterDeal(
    teamScores,
    slamSeat,
    slamAllLit,
    dealNumber,
    dealLimit,
  );

  return {
    scoresBefore,
    dealScores,
    teamScores,
    status: settlement ? settlement.status : teamStatuses(teamScores),
    settlement,
    result: settlement ? settlement.result : 'UNSETTLED',
    pigHeads: settlement ? { ...settlement.pigHeads } : emptyTeamValues(),
    slamSeat,
    slamAllLit,
  };
}

function resultForTeam(
  outlook: ScoreOutlook,
  team: Team,
): 'WIN' | 'LOSS' | 'DRAW' | 'UNSETTLED' {
  if (outlook.result === 'UNSETTLED') return 'UNSETTLED';
  if (outlook.result === 'DRAW') return 'DRAW';
  return outlook.result === `${team}_WIN` ? 'WIN' : 'LOSS';
}

/**
 * Converts a score outlook into a scalar utility plus readable labels.
 *
 * The default weights follow the match rules: raw score margin dominates,
 * pig heads are a secondary penalty, and crossing ±1000 is a large swing.
 * They are engineering defaults, not game rules; callers can override them.
 */
export function judgeOutlook(
  outlook: ScoreOutlook,
  team: Team,
  options: { readonly config?: Partial<ValueJudgmentConfig> } = {},
): ValueJudgment {
  const config = { ...DEFAULT_VALUE_JUDGMENT_CONFIG, ...options.config };
  const opponent = otherTeam(team);
  const ownScore = outlook.teamScores[team];
  const opponentScore = outlook.teamScores[opponent];
  const scoreMargin = ownScore - opponentScore;
  const pigHeadMargin = outlook.pigHeads[team] - outlook.pigHeads[opponent];
  const ownStatus = outlook.status[team];
  const opponentStatus = outlook.status[opponent];

  let utility = config.scoreWeight * scoreMargin;
  if (ownStatus === 'IMMORTAL') utility += config.immortalBonus;
  if (ownStatus === 'BANKRUPT') utility -= config.bankruptPenalty;
  if (opponentStatus === 'BANKRUPT') utility += config.opponentBankruptBonus;
  if (opponentStatus === 'IMMORTAL') utility -= config.opponentImmortalPenalty;

  const result = resultForTeam(outlook, team);
  if (result === 'WIN') utility += config.winBonus;
  if (result === 'LOSS') utility -= config.lossPenalty;

  // Fewer pig heads is better, so own-minus-opponent is a penalty when positive.
  utility -= config.pigHeadWeight * pigHeadMargin;

  // A team can cross a threshold and still have a huge raw margin; make the
  // overshoot itself expensive so the scorer avoids "win by 1 point over the
  // line" lines that are fragile to one extra negative card.
  const downside =
    Math.max(0, -1_000 - ownScore) +
    Math.max(0, opponentScore - 1_000);
  utility -= config.riskAversion * downside;

  const labels: string[] = [];
  if (ownStatus === 'BANKRUPT') labels.push('己方破产');
  if (ownStatus === 'IMMORTAL') labels.push('己方成仙');
  if (opponentStatus === 'BANKRUPT') labels.push('对手破产');
  if (opponentStatus === 'IMMORTAL') labels.push('对手成仙');
  if (result === 'WIN') labels.push('本局胜');
  if (result === 'LOSS') labels.push('本局负');
  if (result === 'DRAW') labels.push('本局平');
  if (pigHeadMargin < 0) labels.push(`猪头领先${-pigHeadMargin}`);
  if (pigHeadMargin > 0) labels.push(`猪头落后${pigHeadMargin}`);
  if (scoreMargin > 0) labels.push(`分差+${scoreMargin}`);
  if (scoreMargin < 0) labels.push(`分差${scoreMargin}`);

  return {
    outlook,
    team,
    scoreMargin,
    pigHeadMargin,
    ownStatus,
    opponentStatus,
    utility,
    labels,
  };
}

/**
 * Values each unresolved key card by the final-score swing between our team
 * and the opponent capturing it.
 *
 * `swingForUs > 0` means securing the card is worth a fight; `< 0` means the
 * card is a liability and we should prefer the opponent to take it. The
 * `bankruptsOpponent` flag is the explicit "let them take it and finish them"
 * signal used by the bankruptcy objective.
 */
export function evaluateKeyCardTradeoffs(
  context: PlayDecisionContext,
  options: KeyCardTradeoffOptions = {},
): readonly KeyCardTradeoff[] {
  const team = teamForSeat(context.seat);
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const cards = options.cards ?? KEY_CARDS.filter((card) => !knownPlayed.has(card));

  const tradeoffs = cards.map((card): KeyCardTradeoff => {
    const judgments = SEATS.map((seat) => {
      const captures = capturesWithCard(context.capturedCards, card, seat);
      const outlook = projectScoreOutlook(context, captures, options);
      return { seat, judgment: judgeOutlook(outlook, team, options) };
    });
    const ourJudgments = judgments.filter(({ seat }) =>
      isTeammate(context.seat, seat)
    );
    const opponentJudgments = judgments.filter(({ seat }) =>
      !isTeammate(context.seat, seat)
    );
    const ourBest = maxBy(ourJudgments, ({ judgment }) => judgment.utility);
    const opponentBest = minBy(opponentJudgments, ({ judgment }) => judgment.utility);
    return {
      card,
      label: `${KEY_CARD_NAMES[card] ?? cardLabel(card)} ${cardLabel(card)}`,
      currentOwner:
        SEATS.find((seat) => context.capturedCards[seat].includes(card)) ?? null,
      ifWeCapture: ourBest.judgment,
      captureSeat: ourBest.seat,
      ifTheyCapture: opponentBest.judgment,
      opponentSeat: opponentBest.seat,
      swingForUs: ourBest.judgment.utility - opponentBest.judgment.utility,
      bankruptsOpponent: opponentJudgments.some(({ judgment }) =>
        judgment.opponentStatus === 'BANKRUPT'
      ),
      bankruptsSelf: ourJudgments.some(({ judgment }) =>
        judgment.ownStatus === 'BANKRUPT'
      ),
    };
  });

  return tradeoffs.sort((left, right) =>
    Math.abs(right.swingForUs) - Math.abs(left.swingForUs)
  );
}

function candidateValueFor(
  context: PlayDecisionContext,
  card: CardCode,
  team: Team,
  knownPlayed: ReadonlySet<CardCode>,
  options: CandidateValueOptions,
): CandidateValue {
  const trick: readonly TrickPlay[] = [
    ...context.currentTrick,
    { seat: context.seat, card },
  ];
  const projection = projectTrickWinner(context, trick, knownPlayed);
  const byWinner: Partial<Record<Seat, ValueJudgment>> = {};
  const paths: { seat: Seat; probability: number; judgment: ValueJudgment }[] = [];
  let expectedUtility = 0;
  let expectedTeamScore = 0;
  let expectedOpponentScore = 0;
  let ownBankruptProbability = 0;
  let opponentBankruptProbability = 0;
  let ownImmortalProbability = 0;
  let opponentImmortalProbability = 0;

  for (const seat of SEATS) {
    const probability = projection.probabilities[seat] ?? 0;
    if (probability <= 0) continue;
    const captures = capturesWithTrick(context.capturedCards, trick, seat);
    const outlook = projectScoreOutlook(context, captures, options);
    const judgment = judgeOutlook(outlook, team, options);
    byWinner[seat] = judgment;
    paths.push({ seat, probability, judgment });

    expectedUtility += probability * judgment.utility;
    expectedTeamScore += probability * outlook.teamScores[team];
    expectedOpponentScore += probability * outlook.teamScores[otherTeam(team)];
    if (judgment.ownStatus === 'BANKRUPT') ownBankruptProbability += probability;
    if (judgment.opponentStatus === 'BANKRUPT') {
      opponentBankruptProbability += probability;
    }
    if (judgment.ownStatus === 'IMMORTAL') ownImmortalProbability += probability;
    if (judgment.opponentStatus === 'IMMORTAL') {
      opponentImmortalProbability += probability;
    }
  }

  if (paths.length === 0) {
    throw new Error(`No possible winner for candidate ${cardLabel(card)}`);
  }
  const bestCase = maxBy(paths, ({ judgment }) => judgment.utility).judgment;
  const worstCase = minBy(paths, ({ judgment }) => judgment.utility).judgment;

  return {
    card,
    label: cardLabel(card),
    expectedUtility,
    expectedTeamScore,
    expectedOpponentScore,
    ownBankruptProbability,
    opponentBankruptProbability,
    ownImmortalProbability,
    opponentImmortalProbability,
    winnerProbabilities: { ...projection.probabilities },
    byWinner,
    bestCase,
    worstCase,
  };
}

/**
 * Compares two candidate values for a stated objective.
 *
 * The objectives are intentionally lexicographic, not additional hidden
 * weights:
 * - MAX_GAIN: higher own expected final score first;
 * - MIN_LOSS: avoid own bankruptcy, then avoid opponent 成仙;
 * - BANKRUPT_OPPONENT: maximize the chance the opponent reaches -1000.
 */
export function compareCandidateValues(
  left: CandidateValue,
  right: CandidateValue,
  objective: ValueObjective = 'BALANCED',
): number {
  if (objective === 'MAX_GAIN') {
    return right.expectedTeamScore - left.expectedTeamScore ||
      right.expectedUtility - left.expectedUtility ||
      right.opponentBankruptProbability - left.opponentBankruptProbability;
  }
  if (objective === 'MIN_LOSS') {
    return left.ownBankruptProbability - right.ownBankruptProbability ||
      left.opponentImmortalProbability - right.opponentImmortalProbability ||
      right.expectedUtility - left.expectedUtility;
  }
  if (objective === 'BANKRUPT_OPPONENT') {
    return right.opponentBankruptProbability - left.opponentBankruptProbability ||
      left.ownBankruptProbability - right.ownBankruptProbability ||
      right.expectedUtility - left.expectedUtility;
  }
  return right.expectedUtility - left.expectedUtility;
}

export function rankCandidateValues(
  values: readonly CandidateValue[],
  objective: ValueObjective = 'BALANCED',
): readonly CandidateValue[] {
  return [...values].sort((left, right) =>
    compareCandidateValues(left, right, objective)
  );
}

/**
 * Ranks every legal card by the public expected value of the resulting trick.
 *
 * Each possible current-trick winner is weighted by `projectTrickWinner`, then
 * the projected final settlement is scored for the acting seat's team. This is
 * a one-trick projection: it does not search future tricks, so it is a value
 * judgment layer, not a replacement for the full play planner.
 */
export function evaluateCandidateCards(
  context: PlayDecisionContext,
  options: CandidateValueOptions = {},
): readonly CandidateValue[] {
  const team = teamForSeat(context.seat);
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const values = context.legalCards.map((card) =>
    candidateValueFor(context, card, team, knownPlayed, options)
  );
  return rankCandidateValues(values, options.objective ?? 'BALANCED');
}

export function formatValueJudgment(judgment: ValueJudgment): string {
  const parts = [
    `效用 ${judgment.utility.toFixed(1)}`,
    ...judgment.labels,
  ];
  return parts.join(' · ');
}

export function formatKeyCardTradeoff(tradeoff: KeyCardTradeoff): string {
  return [
    tradeoff.label,
    `我方拿：${formatValueJudgment(tradeoff.ifWeCapture)}`,
    `对方拿：${formatValueJudgment(tradeoff.ifTheyCapture)}`,
    `取舍 ${tradeoff.swingForUs >= 0 ? '+' : ''}${tradeoff.swingForUs.toFixed(1)}`,
    tradeoff.bankruptsOpponent ? '可致对方破产' : '',
    tradeoff.bankruptsSelf ? '会致己方破产' : '',
  ].filter((part) => part.length > 0).join(' | ');
}
