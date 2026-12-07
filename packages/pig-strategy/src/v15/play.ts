import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  cardLabel,
  cardRank,
  cardSuit,
  isScoringCard,
  type CardCode,
  type PlayDecision,
  type PlayDecisionContext,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import { assertDecisionIsLegal } from '@card-platform/pig-domain';
import {
  PLAY_PARAMETER_VERSION,
  PLAY_SCORE,
  POSTURE_WEIGHT,
} from './constants';
import {
  isHighestRemaining,
  isSheepCaptureControl,
  isTeammate,
  knownPlayedSet,
  knownTrickWinner,
  projectTrickWinner,
  suitLength,
  trickRawValue,
  trickTeamValue,
} from './evaluate';
import { evaluateLightingPosture, type LightingPosture } from './posture';
import {
  evaluateCandidateWithLookahead,
  shouldUseLookahead,
  type PolicyChooser,
} from './lookahead';
import { evaluateCardWithTaskPlan } from './planner';
import { collectSignalLogsV15, type SignalLogEntry } from './signals';
import { buildTaskPlan, formatTaskPlan } from './tasks';

export interface PlayTrace {
  readonly decision: PlayDecision;
  readonly signals: readonly SignalLogEntry[];
}

interface Candidate {
  readonly card: CardCode;
  readonly score: number;
  readonly reasons: readonly string[];
}

/**
 * Phase 1 requires the full public observation so the play core never guesses
 * from a partial context. Missing fields make the session fall back to baseline.
 */
export function hasV15PlayFields(context: PlayDecisionContext): boolean {
  return context.teamScores !== undefined &&
    context.totalPigHeads !== undefined &&
    context.wins !== undefined &&
    context.roundNumber !== undefined &&
    context.dealNumber !== undefined &&
    context.trickNumber !== undefined &&
    context.firstLedSuitStatus !== undefined &&
    context.playedCards !== undefined &&
    context.handCounts !== undefined &&
    context.leaderSeat !== undefined &&
    context.lightingStatus !== undefined;
}

function assertUnique<T>(values: readonly T[], name: string): void {
  if (new Set(values).size !== values.length) throw new Error(`${name} contains duplicates`);
}

function assertCards(cards: readonly CardCode[], name: string): void {
  for (const card of cards) cardRank(card);
  assertUnique(cards, name);
}

function assertContext(context: PlayDecisionContext): void {
  const { seat, hand, legalCards, currentTrick } = context;
  if (legalCards.length === 0) throw new Error('Cannot choose from an empty legal set');
  assertCards(hand, 'Hand');
  assertCards(legalCards, 'Legal card set');
  const owned = new Set(hand);
  if (legalCards.some((card) => !owned.has(card))) {
    throw new Error('Legal card set contains a card not held by the acting seat');
  }
  assertUnique(currentTrick.map(({ seat: playedSeat }) => playedSeat), 'Current trick seats');
  assertUnique(currentTrick.map(({ card }) => card), 'Current trick cards');
  if (currentTrick.some(({ seat: playedSeat }) => playedSeat === seat)) {
    throw new Error('Acting seat has already played in the current trick');
  }
  if (currentTrick.length > 3) throw new Error('Current trick already has four cards');
  assertCards(context.litCards, 'Lit card set');
  for (const capturedSeat of ['S', 'E', 'N', 'W'] as const) {
    assertCards(context.capturedCards[capturedSeat], `Captured cards for ${capturedSeat}`);
  }
}

function isMiddle(rank: number): boolean {
  return rank >= 6 && rank <= 10;
}

function isEndgame(context: PlayDecisionContext): boolean {
  return context.hand.length <= 5;
}

function addReason(reasons: string[], condition: boolean, text: string): void {
  if (condition) reasons.push(text);
}

function scoreLead(
  card: CardCode,
  context: PlayDecisionContext,
  posture: LightingPosture,
  knownPlayed: ReadonlySet<CardCode>,
  reasons: string[],
): number {
  const { hand, litCards, trickNumber } = context;
  const lit = new Set(litCards);
  const rank = cardRank(card);
  const suit = cardSuit(card);
  const firstTrick = (trickNumber ?? 1) === 1;
  const ownDanger = posture.kind === 'OWN_DANGER';
  const ownBuffer = posture.kind === 'OWN_BUFFER';
  const ownSurge = posture.kind === 'OWN_SURGE';
  const pigIsLitElsewhere = lit.has(PIG) && !hand.includes(PIG);
  const otherLights = [SHEEP, TRANSFORMER, HEART_A].some(
    (keyCard) => lit.has(keyCard) && !hand.includes(keyCard),
  );
  const noLights = lit.size === 0;
  const hasPig = hand.includes(PIG);
  const spadeCount = suitLength(hand, '♠');
  const spadePenCount = hand.filter(
    (held) => cardSuit(held) === '♠' && cardRank(held) >= 13,
  ).length;
  /**
   * P-01 branch A / S-01 only apply to a genuinely "no pig / no pig pen"
   * spade lead. A single pig pen is acceptable only with a fourth spade;
   * otherwise opening spades can gift the pig to the acting team.
   */
  const spadeLeadShowsNoDifficulty =
    !hasPig && (spadePenCount === 0 || (spadePenCount === 1 && spadeCount >= 4));
  const pigUnlanded = !knownPlayed.has(PIG);
  /**
   * P-04/P-57: an opponent's lit pig invites a spade-pen lead to run the pen.
   * Only the holder can light a card, so a lit pig outside our hand is not our
   * own problem and must not be suppressed by the S-01/P-01 guard below.
   */
  const runningOpponentPigPen = lit.has(PIG) && !hasPig;
  let score = 0;

  if (firstTrick) {
    const branchC = ownDanger || ownBuffer || pigIsLitElsewhere;
    if (branchC) {
      const safeExit = !isScoringCard(card) && suit !== '♥';
      if (safeExit) {
        score += PLAY_SCORE.SHORT_SUIT_EXIT;
        reasons.push('P-01 分支C：危险/敌方亮猪，改领安全短套');
      }
      if (suit === '♥') {
        score += PLAY_SCORE.EARLY_HEART_LEAD;
        reasons.push('P-01 分支C：避免主动领红桃');
      }
    } else if (noLights && spadeLeadShowsNoDifficulty) {
      if (suit === '♠' && !isScoringCard(card)) {
        score += PLAY_SCORE.EARLY_SPADE_LEAD;
        reasons.push('P-01 分支A：无猪/无猪圈，非猪黑桃首引，示 S 无困难');
        if (rank === 14) {
          score += PLAY_SCORE.EARLY_SPADE_ACE;
          reasons.push('P-01 分支A：合法则兑现♠A');
        } else if (rank <= 5) {
          score += PLAY_SCORE.EARLY_SMALL_SPADE;
          reasons.push('P-01 分支A：优先小♠等待首引解除');
        }
      }
      if (suit === '♥') {
        score += PLAY_SCORE.EARLY_HEART_LEAD;
        reasons.push('P-01 分支A：首墩不主动领红桃');
      }
    }
    if (otherLights && suit === '♥') {
      score += PLAY_SCORE.EARLY_HEART_LEAD;
      reasons.push('P-01：有亮牌时首墩避免送红桃');
    }
  }

  if (
    suit === '♠' &&
    pigUnlanded &&
    !spadeLeadShowsNoDifficulty &&
    !runningOpponentPigPen
  ) {
    if (hasPig) {
      score += PLAY_SCORE.SPADE_OWN_PIG_LEAD;
      reasons.push('P-01/P-35 自己持猪，不主动领黑桃，避免自收猪');
    } else {
      score += PLAY_SCORE.SPADE_PIG_PEN_LEAD;
      reasons.push('P-01 持猪圈但黑桃不足4张，不主动领黑桃');
    }
  }

  if (!isScoringCard(card)) {
    if (isMiddle(rank)) {
      score += PLAY_SCORE.MIDDLE_RANK + (rank - 6) * PLAY_SCORE.MIDDLE_RANK_HIGH_STEP;
      reasons.push('P-16 常规中间张：优先6–10，先大后小保留小牌脱手');
    } else if (rank === 11 || rank === 12) {
      score += PLAY_SCORE.JACK_QUEEN + (rank - 11) * PLAY_SCORE.JACK_QUEEN_HIGH_STEP;
      reasons.push('P-16/S-10 次选：J/Q，连张先大');
    } else if ((rank === 2 || rank === 3) && !isEndgame(context)) {
      score += PLAY_SCORE.LOW_EXIT;
      reasons.push('P-51 保留2/3脱手张');
    }
    if (suitLength(hand, suit) >= 4 && hand.some(
      (candidate) => cardSuit(candidate) === suit && (cardRank(candidate) === 14 || cardRank(candidate) === 13),
    )) {
      score += PLAY_SCORE.LONG_SUIT_ENTRY;
      reasons.push(`P-03 长套建立：${suit}${suitLength(hand, suit)}张且有上手张`);
    }
  }

  if (lit.has(card)) {
    score += PLAY_SCORE.LEAD_LIT_PENALTY;
    reasons.push('P-19 不主动领已亮牌');
  }

  if (card === SHEEP) {
    if (isHighestRemaining(SHEEP, hand, knownPlayed)) {
      score += PLAY_SCORE.SHEEP_HIGHEST;
      reasons.push('P-36 羊已是最大剩余方块，直接落');
    } else {
      score += PLAY_SCORE.SHEEP_NOT_HIGHEST;
      reasons.push('P-36 羊仍可能被更大方块压住，不主动送羊');
    }
  }

  if (
    suit === '♦' &&
    card !== SHEEP &&
    !knownPlayed.has(SHEEP) &&
    !lit.has(SHEEP) &&
    !hand.includes(SHEEP) &&
    !lit.has(PIG)
  ) {
    const diamondControls = hand.filter(
      (candidate) => cardSuit(candidate) === '♦' && cardRank(candidate) > cardRank(SHEEP),
    ).length;
    score += diamondControls === 0
      ? PLAY_SCORE.DIAMOND_UNKNOWN_SHEEP
      : PLAY_SCORE.DIAMOND_UNKNOWN_SHEEP_WITH_CONTROL;
    reasons.push(
      diamondControls === 0
        ? 'P-09 羊未亮且归属不明，不主动攻方片'
        : 'P-09 羊未亮，暂不主动动方片，避免把羊放跑',
    );
  }

  if (
    suit === '♠' &&
    rank >= 13 &&
    hand.includes(PIG) &&
    !knownPlayed.has(PIG) &&
    suitLength(hand, '♠') >= 4
  ) {
    score += PLAY_SCORE.PIG_PEN_LEAD;
    reasons.push('P-40 猪圈保护：持猪且黑桃≥4，不轻易下♠A/K');
  }

  if (card === PIG) {
    score -= 40;
    reasons.push('常规：不主动领猪，保留让对手自收的机会');
  }
  if (card === TRANSFORMER) {
    const solo = hand.every((candidate) => candidate === TRANSFORMER || !isScoringCard(candidate));
    score += solo ? 80 : -40;
    reasons.push(solo ? '独拿变结构，可领出' : '非独拿变，避免主动领出放大风险');
  }
  if (card === HEART_A) {
    score -= 40;
    reasons.push('P-11 不轻易领♥A，优先寻找垫牌路线');
  }

  if (ownDanger) {
    if (card === PIG) {
      score += PLAY_SCORE.OWN_DANGER_PIG;
      reasons.push('P-46 己方濒危：不主动领猪');
    }
    if (suit === '♥' && rank >= 11) {
      score += PLAY_SCORE.OWN_DANGER_HEART;
      reasons.push('P-46 己方濒危：不主动领大红桃');
    }
    if (card === SHEEP) {
      score += PLAY_SCORE.OWN_DANGER_SHEEP;
      reasons.push('P-46 己方濒危：正分牌小幅加权');
    }
  }
  if (ownSurge && card === SHEEP) {
    score += 20;
    reasons.push('P-37 己方冲线：正分牌加权');
  }

  if (isEndgame(context) && !isScoringCard(card) &&
    isHighestRemaining(card, hand, knownPlayed)) {
    score += PLAY_SCORE.ENDGAME_SHED;
    reasons.push('P-34 残局：优先脱手场最大非计分张');
  }

  return score * POSTURE_WEIGHT[posture.kind];
}

function scoreFollow(
  card: CardCode,
  context: PlayDecisionContext,
  posture: LightingPosture,
  knownPlayed: ReadonlySet<CardCode>,
  reasons: string[],
): number {
  const { seat, hand, currentTrick, capturedCards, litCards, redDoubled } = context;
  const lit = new Set(litCards);
  const leadSuit = cardSuit(currentTrick[0].card);
  const existingWinner = knownTrickWinner(currentTrick);
  const finalPlayer = currentTrick.length === 3;
  const baselineValue = trickTeamValue(
    currentTrick,
    existingWinner,
    seat,
    capturedCards,
    lit,
    redDoubled,
  );
  const candidateTrick: readonly TrickPlay[] = [...currentTrick, { seat, card }];
  /*
   * The current partial-trick leader is only the final winner when this is the
   * last play. Otherwise a pending opponent may still beat it; use the public
   * projection so the immediate value reflects the likely winner.
   */
  const winner = projectTrickWinner(context, candidateTrick, knownPlayed).winner;
  const immediate = trickTeamValue(
    candidateTrick,
    winner,
    seat,
    capturedCards,
    lit,
    redDoubled,
  );
  const raw = trickRawValue(candidateTrick, lit, redDoubled);
  const partnerWinning = existingWinner !== seat && isTeammate(seat, existingWinner);
  const opponentWinning = !isTeammate(seat, existingWinner);
  const weWin = isTeammate(seat, winner);
  const projectedOpponentWins = !isTeammate(seat, winner);
  const takesPartnerLead = partnerWinning && weWin && winner !== existingWinner;
  const followingSuit = cardSuit(card) === leadSuit;
  const ownsLeadSuit = hand.some((candidate) => cardSuit(candidate) === leadSuit);
  const holdsSheep = hand.includes(SHEEP);
  const rank = cardRank(card);
  const ownDanger = posture.kind === 'OWN_DANGER';
  const firstHeartCover =
    finalPlayer &&
    leadSuit === '♥' &&
    context.firstLedSuitStatus?.['♥'] === 'NOT_LED' &&
    opponentWinning &&
    weWin &&
    cardSuit(card) === '♥';

  let score = immediate;
  if (finalPlayer) {
    score += immediate;
    reasons.push('P-25 末家确定：按本墩实际收益选择');
  }

  if (takesPartnerLead) {
    if (finalPlayer && immediate > baselineValue + 10) {
      score += 10;
      reasons.push('P-20 同伴赢墩，但本墩收益明确更高时抢回');
    } else {
      score += finalPlayer
        ? PLAY_SCORE.PARTNER_TAKE_PENALTY
        : PLAY_SCORE.PARTNER_TAKE_SOFT_PENALTY;
      reasons.push('P-20 同伴当前赢墩，让墩');
    }
  }

  if (opponentWinning && weWin) {
    if (raw < 0 && !firstHeartCover) {
      score += PLAY_SCORE.WIN_NEGATIVE_PENALTY;
      reasons.push('P-23 对手赢墩且本墩为负分，不抢');
    } else if (raw > 0) {
      score += PLAY_SCORE.WIN_POSITIVE_BONUS;
      reasons.push('P-23 对手赢墩且本墩为正分，能赢则争');
    }
  }

  // Holding the sheep and letting an opponent win a safe trick is how the
  // sheep gets captured later. Win the trick back with a non-sheep card when
  // it costs no negative points (P-36/P-55).
  if (
    holdsSheep &&
    opponentWinning &&
    weWin &&
    card !== SHEEP &&
    !isScoringCard(card) &&
    immediate >= 0
  ) {
    score += PLAY_SCORE.PROTECT_SHEEP_WIN;
    reasons.push('P-55 持羊且对手当前赢墩：用非羊牌夺回，避免羊被擒');
  }

  if (!weWin && projectedOpponentWins) {
    if (card === SHEEP) {
      score += PLAY_SCORE.DISCARD_SHEEP_TO_OPPONENT;
      reasons.push('P-26 不把羊垫给对手');
    }
    if (card === HEART_A && leadSuit !== '♥') {
      score += PLAY_SCORE.DISCARD_HEART_A_PROTECT;
      reasons.push('P-55 敌方赢墩时不轻易弃♥A');
    }
    if (card === PIG) {
      reasons.push('P-24 缺门时把猪垫给敌方赢墩');
    }
  }

  if (raw === 0 && followingSuit && suitLength(hand, leadSuit) >= 3 && !isScoringCard(card)) {
    if (isMiddle(rank)) {
      score += PLAY_SCORE.MIDDLE_RANK + (rank - 6) * PLAY_SCORE.MIDDLE_RANK_HIGH_STEP;
      reasons.push('P-28/P-51 跟牌中间张：先大后小，保留小牌安全垫');
    } else if (rank === 2 || rank === 3) {
      score += PLAY_SCORE.LOW_EXIT;
      reasons.push('P-51 跟牌保留2/3安全垫');
    } else if (rank === 11 || rank === 12) {
      score += PLAY_SCORE.JACK_QUEEN + (rank - 11) * PLAY_SCORE.JACK_QUEEN_HIGH_STEP;
      reasons.push('P-28/S-10 跟牌J/Q次选，连张先大');
    }
  }

  if (firstHeartCover) {
    score += PLAY_SCORE.FIRST_HEART_COVER + (rank - 2);
    reasons.push('P-59 本副首次红桃领出墩，末家盖红');
  }

  if (ownDanger) {
    if (weWin && raw < 0) {
      score += PLAY_SCORE.WIN_NEGATIVE_PENALTY;
      reasons.push('P-46 己方濒危：不收负分墩');
    }
    if (weWin && raw > 0) {
      score += PLAY_SCORE.OWN_DANGER_SHEEP;
      reasons.push('P-46 己方濒危：正分墩小幅加权');
    }
  }

  if (!followingSuit && !ownsLeadSuit) {
    reasons.push('P-24 缺门垫牌：按收墩方选择垫牌');
  }

  if (isEndgame(context)) {
    const alreadyLost =
      existingWinner !== null &&
      !isTeammate(seat, existingWinner) &&
      winner === existingWinner;
    if (!isScoringCard(card) && isSheepCaptureControl(card, context, knownPlayed)) {
      /*
       * When the trick is already gone, dumping the boss diamond looks like
       * "shedding" but actually throws away the only card that can overtake a
       * lit sheep later. Keep it and shed a small card instead.
       */
      if (alreadyLost) {
        score += PLAY_SCORE.SHEEP_CONTROL_WASTE;
        reasons.push('P-34 残局：本墩已失，保留可擒亮羊的♦控制张');
      }
    } else if (!isScoringCard(card) && isHighestRemaining(card, hand, knownPlayed)) {
      score += PLAY_SCORE.ENDGAME_SHED;
      reasons.push('P-34 残局：优先脱手场最大非计分张');
    }
  }

  return score * POSTURE_WEIGHT[posture.kind];
}

function dedupeReasons(reasons: readonly string[]): string[] {
  return [...new Set(reasons)];
}

/** Weight of the 2-trick tactical rollout relative to the heuristic score. */
const LOOKAHEAD_WEIGHT = 70;

function buildCandidates(
  context: PlayDecisionContext,
  posture: LightingPosture,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  leading: boolean,
): Candidate[] {
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const candidates = context.legalCards.map((card): Candidate => {
    const reasons: string[] = [];
    const baseScore = leading
      ? scoreLead(card, context, posture, knownPlayed, reasons)
      : scoreFollow(card, context, posture, knownPlayed, reasons);
    const taskEvaluation = evaluateCardWithTaskPlan(context, card, taskPlan, leading);
    return {
      card,
      score: baseScore + taskEvaluation.score,
      reasons: [...reasons, ...taskEvaluation.reasons],
    };
  });
  candidates.sort((left, right) => right.score - left.score || left.card - right.card);
  return candidates;
}

/**
 * Heuristic policy used for the *other* seats inside the lookahead. It must
 * never call the lookahead again, otherwise the rollout would recurse.
 */
const choosePolicyCard: PolicyChooser = (context) => {
  const posture = evaluateLightingPosture(
    context.teamScores ?? { A: 0, B: 0 },
    context.seat,
    context.dealNumber ?? context.roundNumber ?? 1,
  );
  const taskPlan = buildTaskPlan(context);
  const leading = context.currentTrick.length === 0;
  const [best] = buildCandidates(context, posture, taskPlan, leading);
  if (best === undefined) throw new Error('Lookahead policy produced no candidate');
  return best.card;
};

function applyLookahead(
  context: PlayDecisionContext,
  taskPlan: ReturnType<typeof buildTaskPlan>,
  candidates: readonly Candidate[],
): Candidate[] {
  if (!shouldUseLookahead(context, { firstLead: taskPlan.firstLead })) {
    return [...candidates];
  }

  const values = new Map<CardCode, number>();
  let scale = 0;
  for (const candidate of candidates) {
    const result = evaluateCandidateWithLookahead(context, candidate.card, choosePolicyCard, {
      depthTricks: 2,
      worlds: 2,
    });
    values.set(candidate.card, result.value);
    scale = Math.max(scale, Math.abs(result.value));
  }
  if (scale === 0) return [...candidates];

  const leading = context.currentTrick.length === 0;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  /*
   * Use the projected final winner of the *current* trick as well. A partner
   * temporarily leading with a low card is not "winning" if a pending
   * opponent is likely to beat it; protecting that phantom lead would suppress
   * a good take-over.
   */
  const projectedExisting = leading
    ? null
    : projectTrickWinner(context, context.currentTrick, knownPlayed).winner;
  const partnerWinning =
    projectedExisting !== null &&
    projectedExisting !== context.seat &&
    isTeammate(context.seat, projectedExisting);
  const sheepInTrick = context.currentTrick.some((play) => play.card === SHEEP);

  return candidates.map((candidate) => {
    const value = values.get(candidate.card) ?? 0;
    const normalized = value / scale;
    let bonus = normalized * LOOKAHEAD_WEIGHT;
    if (partnerWinning && !sheepInTrick) {
      const candidateTrick = [
        ...context.currentTrick,
        { seat: context.seat, card: candidate.card },
      ];
      const candidateWinner = projectTrickWinner(context, candidateTrick, knownPlayed).winner;
      const overtakesPartner =
        candidateWinner !== projectedExisting &&
        isTeammate(context.seat, candidateWinner);
      /*
       * A two-trick rollout loves the immediate sheep capture, but when
       * partner is already winning and the sheep is not in this trick, using a
       * control to overtake now is usually worse than keeping it for a later
       * shed route. Let partner keep the lead and absorb the pig: our
       * transformer pile then stays positive, so a later lit-sheep capture is
       * doubled cleanly instead of being cancelled by the pig's negative
       * points. Keep a soft cap rather than a hard veto so an immediate sheep
       * capture (sheep in this trick) or taking the lead from an opponent can
       * still win.
       */
      if (overtakesPartner) bonus = Math.min(0, bonus);
    }
    const reasons = [...candidate.reasons];
    if (value > 0 && bonus > 0) {
      reasons.push(`固定深度推演：2墩后预计团队收益+${Math.round(value)}`);
    }
    return {
      card: candidate.card,
      score: candidate.score + bonus,
      reasons,
    };
  });
}

/**
 * Deterministic V1.5-lite play core. The rule engine has already produced the
 * legal set; this function only orders those cards and records signal logs.
 * Signal entries are trace-only and never feed back into selection.
 */
export function choosePlayV15WithTrace(context: PlayDecisionContext): PlayTrace {
  assertContext(context);
  if (context.legalCards.length === 1) {
    const [card] = context.legalCards;
    return {
      decision: { card, reason: 'V1.5-lite 出牌：唯一合法牌' },
      signals: [],
    };
  }

  const posture = evaluateLightingPosture(
    context.teamScores ?? { A: 0, B: 0 },
    context.seat,
    context.dealNumber ?? context.roundNumber ?? 1,
  );
  const leading = context.currentTrick.length === 0;
  const taskPlan = buildTaskPlan(context);

  const scored = applyLookahead(
    context,
    taskPlan,
    buildCandidates(context, posture, taskPlan, leading),
  );
  scored.sort((left, right) => right.score - left.score || left.card - right.card);

  const selected = scored[0];
  if (!selected) throw new Error('No legal play candidate was produced');

  const reasons = dedupeReasons(selected.reasons);
  const baseReason = [
    `V1.5-lite 出牌：姿态=${posture.kind}，${leading ? '领出' : '跟牌'}，选择${cardLabel(selected.card)}`,
    `任务计划：${formatTaskPlan(taskPlan)}`,
    ...(reasons.length > 0 ? reasons : ['P-51 常规：保留控制与安全脱手张']),
    `参数版本：${PLAY_PARAMETER_VERSION}`,
  ].join('；');

  const signals = collectSignalLogsV15(context, { card: selected.card, reason: baseReason });
  const reason = signals.length === 0
    ? baseReason
    : `${baseReason}；信号日志（仅记录，λ_sig=0）：${signals.map(({ signalId }) => signalId).join('、')}`;

  const decision: PlayDecision = { card: selected.card, reason };
  assertDecisionIsLegal(decision, context.legalCards);
  return { decision, signals };
}

/**
 * Contract-preserving entry point. Signal logs are attached to the decision
 * reason while `PlayDecision` stays `{ card, reason }`.
 */
export function choosePlayV15(context: PlayDecisionContext): PlayDecision {
  return choosePlayV15WithTrace(context).decision;
}
