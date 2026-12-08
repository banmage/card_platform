import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardRank,
  cardSuit,
  encodeCard,
  teamForSeat,
  type CardCode,
  type PlayDecisionContext,
  type RevealedLight,
  type Seat,
  type Suit,
  type Team,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  isTeammate,
  knownPlayedSet,
  originalHandSpadeCount,
  projectTrickWinner,
  suitLength,
} from './evaluate';
import { evaluateLightingPosture, type PostureKind } from './posture';

/**
 * Seat-relative task list for the V1.5-lite play core.
 *
 * This module only reads public information plus the acting seat's own hand. It
 * turns the strategic goals from the design document (break an opponent's
 * all-red/slam, collect our own, sell goods, avoid pig/hearts, manage the
 * transformer) into an explicitly ranked list. A task is re-derived on every
 * decision and dropped as soon as public facts make it satisfied or impossible;
 * there is no hidden-hand memory and no mutating "ban" state.
 */

export type TaskKind =
  | 'BREAK_OPP_FULL_RED'
  | 'BREAK_OPP_SLAM'
  | 'OWN_FULL_RED'
  | 'OWN_SLAM'
  | 'HELP_PARTNER_FULL_RED'
  | 'HELP_PARTNER_SLAM'
  | 'SELL_OWN_GOODS'
  | 'HELP_PARTNER_SELL'
  | 'CLEAR_PIG_EXIT'
  | 'PUSH_PIG_TO_OPPONENT'
  | 'CAPTURE_OPP_SHEEP'
  | 'AVOID_PIG'
  | 'AVOID_HEARTS'
  | 'TRANSFORMER_MANAGEMENT'
  | 'DUMP_NEGATIVE';

export type TaskStatus = 'ACTIVE' | 'SATISFIED' | 'IMPOSSIBLE';

export interface PlanTask {
  readonly id: string;
  readonly kind: TaskKind;
  readonly target: Seat;
  readonly team: Team;
  readonly priority: number;
  readonly status: TaskStatus;
  readonly reason: string;
  /** Suits whose continuation advances this task; used for one-plan continuity. */
  readonly preferredSuits: readonly Suit[];
}

export interface TaskPlan {
  readonly seat: Seat;
  readonly partner: Seat;
  readonly opponents: readonly Seat[];
  /** Active tasks, highest priority first. */
  readonly tasks: readonly PlanTask[];
  /** Tasks that became satisfied/impossible this decision, for explanation. */
  readonly resolved: readonly PlanTask[];
  readonly top: PlanTask | null;
  readonly remainingTricks: number;
  readonly heartsBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly capturedBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly pigOwner: Seat | null;
  readonly sheepOwner: Seat | null;
  readonly transformerOwner: Seat | null;
  readonly firstLead: boolean;
  readonly ownLeadCount: number;
  readonly lastOwnLeadSuit: Suit | null;
}

export const TASK_PRIORITY = {
  BREAK_OPP_FULL_RED: 780,
  BREAK_OPP_SLAM: 820,
  OWN_FULL_RED: 720,
  OWN_SLAM: 760,
  HELP_PARTNER_FULL_RED: 700,
  HELP_PARTNER_SLAM: 740,
  SELL_OWN_GOODS: 600,
  HELP_PARTNER_SELL: 480,
  /**
   * Holding the pig in a long spade suit with two short minor suits is a
   * concrete sell route: cash the short-suit controls, empty those suits, then
   * discard the pig when partner (or an opponent) leads the void suit. It sits
   * above the generic sell/avoid tasks because the route must be driven as one
   * continuous plan; otherwise the base heuristic switches suits after one
   * control and the voids never get created.
   */
  CLEAR_PIG_EXIT: 610,
  PUSH_PIG_TO_OPPONENT: 420,
  CAPTURE_OPP_SHEEP: 400,
  AVOID_PIG: 520,
  /**
   * The pig lighter capturing its own lit pig is a 窝猪: -400 instead of the
   * usual -200 (single-spade hands keep the -200 exception). That is larger
   * than a full-red (+200) or sheep (+100/+200) swing, so the avoidance task
   * must outrank ordinary sell/clear tasks whenever the catastrophe is live.
   */
  AVOID_PIG_STUCK: 780,
  AVOID_HEARTS: 460,
  TRANSFORMER_MANAGEMENT: 500,
  DUMP_NEGATIVE: 260,
} as const;

export const TASK_RELEVANCE_THRESHOLD = 0.08;

const PARTNER: Readonly<Record<Seat, Seat>> = { S: 'N', N: 'S', E: 'W', W: 'E' };
const OPPONENTS: Readonly<Record<Seat, readonly Seat[]>> = {
  S: ['E', 'W'],
  N: ['E', 'W'],
  E: ['S', 'N'],
  W: ['S', 'N'],
};
const HEART_CARDS: readonly CardCode[] = Array.from(
  { length: 13 },
  (_, index) => encodeCard('♥', index + 2),
);
const KEY_CARDS = [PIG, SHEEP, TRANSFORMER] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function partnerOf(seat: Seat): Seat {
  return PARTNER[seat];
}

function completedTricks(context: PlayDecisionContext): readonly (readonly TrickPlay[])[] {
  const played = context.playedCards ?? [];
  const current = context.currentTrick;
  let completed = played;
  if (current.length > 0 && played.length >= current.length) {
    const tail = played.slice(played.length - current.length);
    const matchesCurrent = tail.every(
      (play, index) => play.seat === current[index].seat && play.card === current[index].card,
    );
    if (matchesCurrent) completed = played.slice(0, played.length - current.length);
  }
  const tricks: TrickPlay[][] = [];
  for (let index = 0; index + 3 < completed.length; index += 4) {
    tricks.push(completed.slice(index, index + 4));
  }
  return tricks;
}

function ownedBy(
  capturedBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
  card: CardCode,
): Seat | null {
  for (const seat of SEATS) {
    if (capturedBySeat[seat].includes(card)) return seat;
  }
  return null;
}

function remainingHearts(context: PlayDecisionContext): number {
  const captured = SEATS.reduce(
    (total, seat) => total + context.capturedCards[seat].filter((card) => cardSuit(card) === '♥').length,
    0,
  );
  const inTrick = context.currentTrick.filter(({ card }) => cardSuit(card) === '♥').length;
  return 13 - captured - inTrick;
}

/**
 * True when the acting seat lit the pig itself, still holds it, and did not
 * start with the single-spade exception. Capturing it now would score -400
 * (窝猪), so the avoidance task deserves the elevated priority.
 */
function selfStuckPigRisk(
  context: PlayDecisionContext,
  seat: Seat,
  lit: ReadonlySet<CardCode>,
  lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
): boolean {
  if (!lit.has(PIG) || !context.hand.includes(PIG)) return false;
  if (!lightsBySeat[seat].includes(PIG)) return false;
  return originalHandSpadeCount(context, seat) !== 1;
}

function ownLeadFacts(context: PlayDecisionContext): {
  readonly firstLead: boolean;
  readonly ownLeadCount: number;
  readonly lastOwnLeadSuit: Suit | null;
} {
  const leads = completedTricks(context)
    .filter((trick) => trick[0]?.seat === context.seat)
    .map((trick) => trick[0].card);
  const last = leads.length > 0 ? leads[leads.length - 1] : null;
  return {
    firstLead: context.currentTrick.length === 0 && leads.length === 0,
    ownLeadCount: leads.length,
    lastOwnLeadSuit: last === null ? null : cardSuit(last),
  };
}

export interface ClearPigExitStatus {
  readonly active: boolean;
  readonly pigInHand: boolean;
  readonly spadeLength: number;
  readonly shortMinorSuits: readonly Suit[];
  readonly controlledShortMinorSuits: readonly Suit[];
  readonly voidMinorSuits: readonly Suit[];
  readonly lowSideDitchCards: number;
}

/**
 * Public-shape recogniser for the "clear short suits, then sell the pig" plan.
 *
 * The hand must still hold the pig, have a long spade suit, and own at most two
 * short minor suits (♣/♦) that are either void or two cards or fewer. At least
 * one short minor must still carry an A/K control (the tempo to cash and empty
 * it) or one minor must already be void (the discard window is open). This is
 * intentionally stricter than a generic "has pig + short suit" test so it does
 * not fire on ordinary pig-pen hands where leading side suits would only
 * expose the pig.
 */
export function clearPigExitStatus(context: PlayDecisionContext): ClearPigExitStatus {
  const minors = (['♣', '♦'] as const).map((suit) => {
    const cards = context.hand.filter((card) => cardSuit(card) === suit);
    return { suit, cards, length: cards.length };
  });
  const pigInHand = context.hand.includes(PIG);
  const spadeLength = suitLength(context.hand, '♠');
  const shortMinorSuits = minors
    .filter(({ length }) => length > 0 && length <= 2)
    .map(({ suit }) => suit);
  const controlledShortMinorSuits = minors
    .filter(({ cards, length }) =>
      length > 0 && length <= 2 && cards.some((card) => cardRank(card) >= 13),
    )
    .map(({ suit }) => suit);
  const voidMinorSuits = minors
    .filter(({ length }) => length === 0)
    .map(({ suit }) => suit);
  const lowSideDitchCards = context.hand.filter(
    (card) => cardSuit(card) !== '♠' && cardRank(card) <= 10,
  ).length;

  const bothMinorsAccountedFor = shortMinorSuits.length + voidMinorSuits.length >= 2;
  const hasTempoOrWindow =
    controlledShortMinorSuits.length >= 1 || voidMinorSuits.length >= 1;
  const active = pigInHand &&
    spadeLength >= 6 &&
    bothMinorsAccountedFor &&
    hasTempoOrWindow &&
    (voidMinorSuits.length >= 1 || lowSideDitchCards >= 2);

  return {
    active,
    pigInHand,
    spadeLength,
    shortMinorSuits,
    controlledShortMinorSuits,
    voidMinorSuits,
    lowSideDitchCards,
  };
}

function postureFactor(kind: TaskKind, posture: PostureKind): number {
  const defensive =
    kind === 'AVOID_PIG' ||
    kind === 'AVOID_HEARTS' ||
    kind === 'TRANSFORMER_MANAGEMENT' ||
    kind === 'HELP_PARTNER_FULL_RED' ||
    kind === 'HELP_PARTNER_SLAM' ||
    kind === 'HELP_PARTNER_SELL' ||
    kind === 'CLEAR_PIG_EXIT';
  const breaking = kind === 'BREAK_OPP_FULL_RED' || kind === 'BREAK_OPP_SLAM';
  const collecting = kind === 'OWN_FULL_RED' || kind === 'OWN_SLAM';

  if (posture === 'OWN_DANGER') {
    if (defensive) return 1.25;
    if (collecting) return 0.8;
    if (breaking) return 0.9;
  }
  if (posture === 'OWN_BUFFER' && defensive) return 1.1;
  if ((posture === 'OPP_SURGE' || posture === 'OPP_DANGER') && (breaking || defensive)) {
    return 1.2;
  }
  if (posture === 'OWN_SURGE' && collecting) return 1.15;
  return 1;
}

function urgencyFactor(remainingTricks: number): number {
  return 1 + 0.5 * (1 - clamp(remainingTricks, 0, 13) / 13);
}

function makeTask(
  kind: TaskKind,
  target: Seat,
  seat: Seat,
  basePriority: number,
  relevance: number,
  remainingTricks: number,
  posture: PostureKind,
  status: TaskStatus,
  reason: string,
  preferredSuits: readonly Suit[] = [],
): PlanTask {
  const priority = status === 'ACTIVE'
    ? Math.round(
      basePriority *
      clamp(relevance, 0, 1) *
      urgencyFactor(remainingTricks) *
      postureFactor(kind, posture),
    )
    : 0;
  return {
    id: `${kind}:${target}`,
    kind,
    target,
    team: teamForSeat(target),
    priority,
    status,
    reason,
    preferredSuits,
  };
}

function fullRedFacts(
  target: Seat,
  seat: Seat,
  heartsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
  lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
  context: PlayDecisionContext,
): {
  readonly status: TaskStatus;
  readonly probability: number;
  readonly captured: number;
  readonly relevant: boolean;
  /**
   * The acting seat holds multiple high hearts that the target has not shown
   * it can beat. Feeding them would require the target to own even higher
   * unseen hearts, so a full red is not a credible primary plan.
   */
  readonly blockedByOwnHearts: boolean;
  /**
   * Broader credibility gate for a partner full-red. Four captured hearts with
   * seven still in the other hands is not a live plan just because no single
   * high-heart blocker exists.
   */
  readonly notCredible: boolean;
} {
  const captured = heartsBySeat[target].length;
  const otherHearts = SEATS
    .filter((other) => other !== target)
    .reduce((total, other) => total + heartsBySeat[other].length, 0);
  if (otherHearts > 0) {
    return {
      status: 'IMPOSSIBLE',
      probability: 0,
      captured,
      relevant: true,
      blockedByOwnHearts: false,
      notCredible: false,
    };
  }
  if (captured === 13) {
    return {
      status: 'SATISFIED',
      probability: 1,
      captured,
      relevant: true,
      blockedByOwnHearts: false,
      notCredible: false,
    };
  }

  const ownHandHearts = context.hand.filter((card) => cardSuit(card) === '♥');
  const litHeartA = lightsBySeat[target].includes(HEART_A);
  const controls = target === seat
    ? ownHandHearts.filter((card) => cardRank(card) >= 11).length
    : (litHeartA ? 1 : 0);
  const targetHighHearts =
    heartsBySeat[target].filter((card) => cardRank(card) >= 10).length +
    (litHeartA ? 1 : 0);
  const ownHighHearts = target === seat
    ? 0
    : ownHandHearts.filter((card) => cardRank(card) >= 10).length;
  /*
   * A partner full red is only blocked by our own high hearts when partner
   * would still have to win most of the remaining hearts from the opponents.
   * When almost every heart partner still needs is already in our hand, those
   * cards are exactly what we can shed onto partner's winning tricks: holding
   * them is the resource, not the obstacle. This is the recorded
   * `gongzhu-1_1_5` position where South has captured seven hearts and North
   * holds the other five (♥A/♥J/♥10/♥5/♥3); marking the partner plan
   * impossible made North dump ♥A to East and break the all-red.
   */
  const unseenHearts = 13 - captured - ownHandHearts.length;
  const ownHeartsAreFeedable =
    target !== seat &&
    isTeammate(seat, target) &&
    unseenHearts <= ownHandHearts.length;
  const blockedByOwnHearts =
    target !== seat &&
    ownHighHearts >= 2 &&
    targetHighHearts <= 1 &&
    !ownHeartsAreFeedable;

  /*
   * Counting only already-captured hearts overstates a partner full-red. In
   * `gongzhu-1_1_3` T7 South had captured four hearts while North still held
   * ♥A/♥8 and East/West held six more; the old code treated that as a live
   * plan because North had only one high heart. The bogus task led North to
   * keep ♥A and later win the trick on which South shed the lit pig.
   *
   * A partner plan is credible when most hearts are already under our combined
   * control (captured by partner, in our hand to feed, or in the current heart
   * trick partner is winning), or when partner has shown real heart control.
   * Opponents keep the older, more cautious treatment.
   */
  const heartsInCurrentTrick = context.currentTrick.filter(
    (play) => cardSuit(play.card) === '♥',
  ).length;
  const targetIsProjectedWinner =
    context.currentTrick.length > 0 &&
    projectTrickWinner(
      context,
      context.currentTrick,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ).winner === target;
  const projectedHearts = targetIsProjectedWinner ? heartsInCurrentTrick : 0;
  const controlledHearts = captured + ownHandHearts.length + projectedHearts;
  const currentTrickHighHeartByTarget = context.currentTrick.some(
    (play) =>
      play.seat === target &&
      cardSuit(play.card) === '♥' &&
      cardRank(play.card) >= 10,
  );
  const partnerFullRedNotCredible =
    target !== seat &&
    isTeammate(seat, target) &&
    !ownHeartsAreFeedable &&
    controlledHearts < 8 &&
    unseenHearts > 2 &&
    !litHeartA &&
    targetHighHearts < 2 &&
    !currentTrickHighHeartByTarget;
  const notCredible = blockedByOwnHearts || partnerFullRedNotCredible;

  const remaining = context.handCounts?.[seat] ?? context.hand.length;
  let probability = 0.03 + captured * 0.07 + controls * 0.05 + (litHeartA ? 0.12 : 0);
  if (remaining <= 5) probability += 0.05;
  if (target !== seat) probability *= 0.8;
  if (notCredible) probability = Math.min(probability, 0.02);
  probability = clamp(probability, 0, 0.9);

  const relevant = !notCredible && (
    captured > 0 ||
    litHeartA ||
    (target === seat && ownHandHearts.length >= 4)
  );
  return { status: 'ACTIVE', probability, captured, relevant, blockedByOwnHearts, notCredible };
}

function slamFacts(
  target: Seat,
  capturedBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
  heartsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
  seat: Seat,
  lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
  context: PlayDecisionContext,
): {
  readonly status: TaskStatus;
  readonly probability: number;
  readonly relevant: boolean;
} {
  const fullRed = fullRedFacts(target, seat, heartsBySeat, lightsBySeat, context);
  const required: readonly CardCode[] = [PIG, SHEEP, TRANSFORMER, ...HEART_CARDS];
  let capturedByTarget = 0;
  for (const card of required) {
    const owner = ownedBy(capturedBySeat, card);
    if (owner === target) {
      capturedByTarget += 1;
    } else if (owner !== null) {
      return { status: 'IMPOSSIBLE', probability: 0, relevant: true };
    }
  }
  if (capturedByTarget === required.length) {
    return { status: 'SATISFIED', probability: 1, relevant: true };
  }
  // A slam needs the full-red pile first; only surface it once that is done.
  if (fullRed.status !== 'SATISFIED') {
    return { status: fullRed.status, probability: 0, relevant: false };
  }
  const specials = capturedBySeat[target].filter(
    (card) => card === PIG || card === SHEEP || card === TRANSFORMER,
  ).length;
  return {
    status: 'ACTIVE',
    probability: clamp(0.25 + specials * 0.12, 0, 0.95),
    relevant: true,
  };
}

function taskRelevance(
  kind: TaskKind,
  probability: number,
  relevant: boolean,
): number {
  if (!relevant) return 0;
  switch (kind) {
    case 'OWN_FULL_RED':
    case 'HELP_PARTNER_FULL_RED':
      return clamp(0.6 + probability, 0.6, 1);
    case 'OWN_SLAM':
    case 'HELP_PARTNER_SLAM':
    case 'BREAK_OPP_SLAM':
      return clamp(0.8 + probability, 0.8, 1);
    case 'BREAK_OPP_FULL_RED':
      return clamp(0.65 + probability, 0.65, 1);
    default:
      return 1;
  }
}

/**
 * Builds the active, quantified, seat-relative task list for one decision.
 */
export function buildTaskPlan(context: PlayDecisionContext): TaskPlan {
  const seat = context.seat;
  const partner = partnerOf(seat);
  const opponents = OPPONENTS[seat];
  const remainingTricks = context.handCounts?.[seat] ?? context.hand.length;
  const posture = evaluateLightingPosture(
    context.teamScores ?? { A: 0, B: 0 },
    seat,
    context.dealNumber ?? context.roundNumber ?? 1,
  ).kind;
  const lit = new Set(context.litCards);
  const revealedLights: readonly RevealedLight[] = context.revealedLights ?? [];
  const lightsBySeat = Object.fromEntries(
    SEATS.map((entry) => [entry, [] as CardCode[]]),
  ) as Record<Seat, CardCode[]>;
  for (const light of revealedLights) {
    if (!lightsBySeat[light.seat].includes(light.card)) {
      lightsBySeat[light.seat].push(light.card);
    }
  }
  // Even without revealedLights, a lit card held by us must have been lit by us.
  for (const card of lit) {
    if (context.hand.includes(card) && !lightsBySeat[seat].includes(card)) {
      lightsBySeat[seat].push(card);
    }
  }

  const heartsBySeat: Record<Seat, readonly CardCode[]> = {
    S: context.capturedCards.S.filter((card) => cardSuit(card) === '♥'),
    E: context.capturedCards.E.filter((card) => cardSuit(card) === '♥'),
    N: context.capturedCards.N.filter((card) => cardSuit(card) === '♥'),
    W: context.capturedCards.W.filter((card) => cardSuit(card) === '♥'),
  };
  const pigOwner = ownedBy(context.capturedCards, PIG);
  const sheepOwner = ownedBy(context.capturedCards, SHEEP);
  const transformerOwner = ownedBy(context.capturedCards, TRANSFORMER);
  const { firstLead, ownLeadCount, lastOwnLeadSuit } = ownLeadFacts(context);

  const tasks: PlanTask[] = [];
  const resolved: PlanTask[] = [];

  const push = (task: PlanTask): void => {
    if (task.status === 'ACTIVE' && task.priority > 0) {
      tasks.push(task);
    } else {
      resolved.push(task);
    }
  };

  for (const opponent of opponents) {
    const fullRed = fullRedFacts(opponent, seat, heartsBySeat, lightsBySeat, context);
    if (fullRed.status === 'ACTIVE' && fullRed.relevant) {
      push(makeTask(
        'BREAK_OPP_FULL_RED',
        opponent,
        seat,
        TASK_PRIORITY.BREAK_OPP_FULL_RED,
        taskRelevance('BREAK_OPP_FULL_RED', fullRed.probability, true),
        remainingTricks,
        posture,
        'ACTIVE',
        `破坏${opponent}家收全红（已收${fullRed.captured}张红桃）`,
        ['♥'],
      ));
    } else if (fullRed.status === 'SATISFIED') {
      const slam = slamFacts(opponent, context.capturedCards, heartsBySeat, seat, lightsBySeat, context);
      if (slam.status === 'ACTIVE' && slam.relevant) {
        push(makeTask(
          'BREAK_OPP_SLAM',
          opponent,
          seat,
          TASK_PRIORITY.BREAK_OPP_SLAM,
          taskRelevance('BREAK_OPP_SLAM', slam.probability, true),
          remainingTricks,
          posture,
          'ACTIVE',
          `${opponent}家已完成收红，转为破坏其收满贯`,
          ['♥', '♠', '♦', '♣'],
        ));
      } else {
        push(makeTask(
          'BREAK_OPP_FULL_RED',
          opponent,
          seat,
          0,
          0,
          remainingTricks,
          posture,
          'SATISFIED',
          `${opponent}家收全红已被破坏`,
        ));
      }
    } else {
      push(makeTask(
        'BREAK_OPP_FULL_RED',
        opponent,
        seat,
        0,
        0,
        remainingTricks,
        posture,
        'IMPOSSIBLE',
        fullRed.blockedByOwnHearts
          ? `${opponent}家收全红概率极低：己方持有高红桃`
          : `${opponent}家收全红已不可能`,
      ));
    }
  }

  const ownFullRed = fullRedFacts(seat, seat, heartsBySeat, lightsBySeat, context);
  if (ownFullRed.status === 'ACTIVE' && ownFullRed.relevant) {
    push(makeTask(
      'OWN_FULL_RED',
      seat,
      seat,
      TASK_PRIORITY.OWN_FULL_RED,
      taskRelevance('OWN_FULL_RED', ownFullRed.probability, true),
      remainingTricks,
      posture,
      'ACTIVE',
      `争取自己收全红（已收${ownFullRed.captured}张红桃）`,
      ['♥'],
    ));
  } else if (ownFullRed.status === 'SATISFIED') {
    const slam = slamFacts(seat, context.capturedCards, heartsBySeat, seat, lightsBySeat, context);
    if (slam.status === 'ACTIVE' && slam.relevant) {
      push(makeTask(
        'OWN_SLAM',
        seat,
        seat,
        TASK_PRIORITY.OWN_SLAM,
        taskRelevance('OWN_SLAM', slam.probability, true),
        remainingTricks,
        posture,
        'ACTIVE',
        '自己已完成收红，转为争取收满贯',
        ['♠', '♦', '♣'],
      ));
    }
  }

  const partnerFullRed = fullRedFacts(partner, seat, heartsBySeat, lightsBySeat, context);
  if (partnerFullRed.status === 'ACTIVE' && partnerFullRed.relevant && ownFullRed.status !== 'ACTIVE') {
    push(makeTask(
      'HELP_PARTNER_FULL_RED',
      partner,
      seat,
      TASK_PRIORITY.HELP_PARTNER_FULL_RED,
      taskRelevance('HELP_PARTNER_FULL_RED', partnerFullRed.probability, true),
      remainingTricks,
      posture,
      'ACTIVE',
      `促成/配合同伴${partner}收全红（已收${partnerFullRed.captured}张红桃）`,
      ['♥'],
    ));
  } else if (partnerFullRed.status === 'SATISFIED' && ownFullRed.status !== 'ACTIVE') {
    const slam = slamFacts(partner, context.capturedCards, heartsBySeat, seat, lightsBySeat, context);
    if (slam.status === 'ACTIVE' && slam.relevant) {
      push(makeTask(
        'HELP_PARTNER_SLAM',
        partner,
        seat,
        TASK_PRIORITY.HELP_PARTNER_SLAM,
        taskRelevance('HELP_PARTNER_SLAM', slam.probability, true),
        remainingTricks,
        posture,
        'ACTIVE',
        `同伴${partner}已完成收红，配合其收满贯`,
        ['♠', '♦', '♣'],
      ));
    }
  } else if (partnerFullRed.notCredible && ownFullRed.status !== 'ACTIVE') {
    push(makeTask(
      'HELP_PARTNER_FULL_RED',
      partner,
      seat,
      0,
      0,
      remainingTricks,
      posture,
      'IMPOSSIBLE',
      partnerFullRed.blockedByOwnHearts
        ? `同伴${partner}收全红概率极低：己方持有高红桃`
        : `同伴${partner}收全红概率极低：剩余红桃过多或缺乏控制`,
    ));
  }

  const ownLitNegative = [PIG, HEART_A].filter(
    (card) => lit.has(card) && context.hand.includes(card),
  );
  const ownLitSheep = lit.has(SHEEP) && context.hand.includes(SHEEP);
  if (ownLitNegative.length > 0 || ownLitSheep) {
    const goods = [...ownLitNegative, ...(ownLitSheep ? [SHEEP] : [])];
    push(makeTask(
      'SELL_OWN_GOODS',
      seat,
      seat,
      TASK_PRIORITY.SELL_OWN_GOODS,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      `卖出自己亮的货：${goods.map((card) => `${cardSuit(card)}${cardRank(card)}`).join('、')}`,
      ['♥', '♠', '♦', '♣'],
    ));
  }

  const partnerLitNegative = [PIG, HEART_A].filter(
    (card) => lightsBySeat[partner].includes(card) && ownedBy(context.capturedCards, card) === null,
  );
  const partnerLitSheep = lightsBySeat[partner].includes(SHEEP) && sheepOwner === null;
  if (partnerLitNegative.length > 0 || partnerLitSheep) {
    push(makeTask(
      'HELP_PARTNER_SELL',
      partner,
      seat,
      TASK_PRIORITY.HELP_PARTNER_SELL,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      partnerLitSheep && partnerLitNegative.length === 0
        ? `配合${partner}收其亮羊`
        : `帮助${partner}卖出亮货`,
      ['♦', '♥', '♠', '♣'],
    ));
  }

  const clearPigExit = clearPigExitStatus(context);
  if (clearPigExit.active) {
    const shortLabel = clearPigExit.shortMinorSuits.length > 0
      ? `先清短套${clearPigExit.shortMinorSuits.join('、')}`
      : '短套已清空';
    const voidLabel = clearPigExit.voidMinorSuits.length > 0
      ? `，缺门${clearPigExit.voidMinorSuits.join('、')}等领出后卖猪`
      : '，制造缺门卖猪';
    push(makeTask(
      'CLEAR_PIG_EXIT',
      seat,
      seat,
      TASK_PRIORITY.CLEAR_PIG_EXIT,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      `${shortLabel}${voidLabel}`,
      ['♣', '♦'],
    ));
  }

  const opponentLitPig = opponents.find((opponent) => lightsBySeat[opponent].includes(PIG));
  const pigInTrick = context.currentTrick.some(({ card }) => card === PIG);
  const pigWinner = pigInTrick
    ? projectTrickWinner(
      context,
      context.currentTrick,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    ).winner
    : null;
  if (pigOwner === null && (opponentLitPig !== undefined || pigInTrick)) {
    const target = opponentLitPig ??
      (pigWinner !== null && opponents.includes(pigWinner) ? pigWinner : opponents[0]);
    push(makeTask(
      'PUSH_PIG_TO_OPPONENT',
      target,
      seat,
      TASK_PRIORITY.PUSH_PIG_TO_OPPONENT,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      `拱猪给敌方${target}，避免己方收猪`,
      ['♠'],
    ));
  }

  const opponentLitSheep = opponents.find((opponent) => lightsBySeat[opponent].includes(SHEEP));
  const sheepInTrick = context.currentTrick.some(({ card }) => card === SHEEP);
  if (sheepOwner === null && (opponentLitSheep !== undefined || sheepInTrick)) {
    const target = opponentLitSheep ?? opponents[0];
    push(makeTask(
      'CAPTURE_OPP_SHEEP',
      target,
      seat,
      TASK_PRIORITY.CAPTURE_OPP_SHEEP,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      `擒获敌方${target}的亮羊/场上羊`,
      ['♦'],
    ));
  }

  if (pigOwner === null) {
    const stuckPig = selfStuckPigRisk(context, seat, lit, lightsBySeat);
    push(makeTask(
      'AVOID_PIG',
      seat,
      seat,
      stuckPig ? TASK_PRIORITY.AVOID_PIG_STUCK : TASK_PRIORITY.AVOID_PIG,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      stuckPig
        ? '避免己方收猪（亮猪自收触发窝猪-400）'
        : '避免己方收猪',
      ['♠'],
    ));
  } else {
    push(makeTask(
      'AVOID_PIG',
      seat,
      seat,
      0,
      0,
      remainingTricks,
      posture,
      isTeammate(seat, pigOwner) ? 'IMPOSSIBLE' : 'SATISFIED',
      `猪已归属${pigOwner}家`,
    ));
  }

  if (remainingHearts(context) > 0 || context.hand.some((card) => cardSuit(card) === '♥')) {
    push(makeTask(
      'AVOID_HEARTS',
      seat,
      seat,
      TASK_PRIORITY.AVOID_HEARTS,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      '避免收红心负分（收全红任务除外）',
      ['♥'],
    ));
  }

  const transformerInTrick = context.currentTrick.some(({ card }) => card === TRANSFORMER);
  const transformerInHand = context.hand.includes(TRANSFORMER);
  if (transformerOwner === null && (transformerInTrick || transformerInHand || lit.has(TRANSFORMER))) {
    push(makeTask(
      'TRANSFORMER_MANAGEMENT',
      seat,
      seat,
      TASK_PRIORITY.TRANSFORMER_MANAGEMENT,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      '管理变压器归属与倍率风险',
      ['♣'],
    ));
  } else if (transformerOwner !== null) {
    push(makeTask(
      'TRANSFORMER_MANAGEMENT',
      seat,
      seat,
      0,
      0,
      remainingTricks,
      posture,
      'SATISFIED',
      `变压器已归属${transformerOwner}家`,
    ));
  }

  const hasNegative = context.hand.some(
    (card) =>
      card === PIG ||
      (cardSuit(card) === '♥' && cardRank(card) >= 5),
  ) || context.currentTrick.some(
    ({ card }) => card === PIG || (cardSuit(card) === '♥' && cardRank(card) >= 5),
  );
  if (hasNegative) {
    push(makeTask(
      'DUMP_NEGATIVE',
      seat,
      seat,
      TASK_PRIORITY.DUMP_NEGATIVE,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      '不影响上述任务时，把负分送给敌方',
      ['♥', '♠'],
    ));
  }

  // Continuity: keep executing the same plan when its public route is still open.
  const ranked = tasks.map((task) => {
    let bonus = 0;
    if (task.kind === 'SELL_OWN_GOODS' && lastOwnLeadSuit !== null && suitLength(context.hand, lastOwnLeadSuit) <= 2) {
      bonus += 25;
    }
    if (
      (task.kind === 'BREAK_OPP_FULL_RED' || task.kind === 'OWN_FULL_RED' || task.kind === 'HELP_PARTNER_FULL_RED') &&
      lastOwnLeadSuit === '♥'
    ) {
      bonus += 20;
    }
    return bonus > 0 ? { ...task, priority: task.priority + bonus } : task;
  });

  ranked.sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id));
  const top = ranked[0] ?? null;

  return {
    seat,
    partner,
    opponents,
    tasks: ranked,
    resolved,
    top,
    remainingTricks,
    heartsBySeat,
    capturedBySeat: context.capturedCards,
    lightsBySeat,
    pigOwner,
    sheepOwner,
    transformerOwner,
    firstLead,
    ownLeadCount,
    lastOwnLeadSuit,
  };
}

/** Compact one-line summary used in the play-decision explanation. */
export function formatTaskPlan(plan: TaskPlan): string {
  if (plan.tasks.length === 0) return '无活动任务，按常规策略出牌';
  return plan.tasks
    .slice(0, 4)
    .map((task, index) => `#${index + 1}${task.reason}(${task.priority})`)
    .join('；');
}
