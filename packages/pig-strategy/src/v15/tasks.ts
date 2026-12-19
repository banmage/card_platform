import {
  HEART_A,
  PIG,
  SEATS,
  SHEEP,
  TRANSFORMER,
  cardLabel,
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
  unseenSuitCards,
} from './evaluate';
import { evaluateLightingPosture, type PostureKind } from './posture';
import { snapshotKeyCards, type KeyCardLedger } from './keyCards';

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
  | 'SELL_OWN_HEART_A'
  | 'SELL_OWN_SHEEP'
  | 'SELL_OWN_TRANSFORMER'
  | 'HELP_PARTNER_SELL'
  | 'CLEAR_PIG_EXIT'
  | 'PUSH_PIG_TO_OPPONENT'
  | 'CAPTURE_OPP_SHEEP'
  | 'AVOID_PIG'
  | 'AVOID_HEARTS'
  | 'TRANSFORMER_MANAGEMENT'
  | 'DUMP_NEGATIVE';

export type TaskStatus = 'ACTIVE' | 'SATISFIED' | 'IMPOSSIBLE';

/** Whether a task is one of the concrete "sell my own lit good" tasks. */
export function isOwnSellTaskKind(kind: TaskKind): boolean {
  return kind === 'SELL_OWN_HEART_A' ||
    kind === 'SELL_OWN_SHEEP' ||
    kind === 'SELL_OWN_TRANSFORMER';
}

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
  /** Dynamic adjustment applied from the public key-card ledger, if any. */
  readonly dynamicReason?: string;
}

export interface PartnerFullRedFacts {
  readonly status: TaskStatus;
  readonly probability: number;
  readonly captured: number;
  readonly relevant: boolean;
  readonly blockedByOwnHearts: boolean;
  readonly blockedByOurHeartA: boolean;
  readonly notCredible: boolean;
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
  /** Public partner full-red assessment, exposed for heart-protection bias. */
  readonly partnerFullRed: PartnerFullRedFacts;
  readonly heartsBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly capturedBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly pigOwner: Seat | null;
  readonly sheepOwner: Seat | null;
  readonly transformerOwner: Seat | null;
  readonly firstLead: boolean;
  readonly ownLeadCount: number;
  readonly lastOwnLeadSuit: Suit | null;
  /** Public-information key-card ledger used to derive dynamic priorities. */
  readonly keyCards: KeyCardLedger;
}

export const TASK_PRIORITY = {
  /**
   * When our hand has no big heart / long heart suit capable of interrupting
   * the opponent's run, stopping East/West from collecting all hearts becomes
   * the top-priority task. The normal value stays lower so a live blocker or
   * developed defensive resource downgrades the task instead of competing
   * with concrete scoring routes.
   */
  BREAK_OPP_FULL_RED_URGENT: 1100,
  BREAK_OPP_FULL_RED: 780,
  BREAK_OPP_SLAM: 820,
  OWN_FULL_RED: 720,
  OWN_SLAM: 760,
  HELP_PARTNER_FULL_RED: 700,
  HELP_PARTNER_SLAM: 740,
  SELL_OWN_HEART_A: 600,
  SELL_OWN_SHEEP: 600,
  SELL_OWN_TRANSFORMER: 600,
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
  /**
   * A lit-pig opponent is provably down to the single pig in spades. Leading
   * any lower spade forces it to follow with ♠Q and win the trick, scoring the
   * 窝猪 -400 against the opponent. That is a full scoring swing, so the forced
   * route must outrank ordinary avoidance/heart tasks and be executed as the
   * primary plan instead of drifting into an unrelated lead.
   */
  PUSH_PIG_FORCE_CAPTURE: 760,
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

/**
 * True when an opponent lit the pig, still owns it, and public card counting
 * proves that ♠Q is the only spade left outside our hand. In that position any
 * spade lead below ♠Q forces the pig holder to follow with ♠Q and win the
 * trick, so the pig goes back to the opponent.
 *
 * `stuck` distinguishes 窝猪 (-400) from the single-spade exception (-200):
 * the target's original spade count is its publicly shown spades plus the
 * remaining ♠Q. The check uses only our hand, played/captured cards and the
 * revealed light. If any other spade is still unseen it may be in the holder's
 * hand, so the self-capture is not forced and the task must not pretend so.
 */
function forcedPigSelfCapture(
  context: PlayDecisionContext,
  target: Seat,
  lightsBySeat: Readonly<Record<Seat, readonly CardCode[]>>,
): { readonly forced: boolean; readonly stuck: boolean } {
  if (context.currentTrick.length > 0) return { forced: false, stuck: false };
  if (context.hand.includes(PIG)) return { forced: false, stuck: false };
  if (!lightsBySeat[target].includes(PIG)) return { forced: false, stuck: false };
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const unseenSpades = unseenSuitCards('♠', context.hand, known);
  if (unseenSpades.length !== 1 || unseenSpades[0] !== PIG) {
    return { forced: false, stuck: false };
  }
  const playedSpades = (context.playedCards ?? []).filter(
    (play) => play.seat === target && cardSuit(play.card) === '♠',
  ).length;
  return { forced: true, stuck: playedSpades + 1 > 1 };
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
  idSuffix = '',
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
    id: idSuffix === '' ? `${kind}:${target}` : `${kind}:${target}:${idSuffix}`,
    kind,
    target,
    team: teamForSeat(target),
    priority,
    status,
    reason,
    preferredSuits,
  };
}

/**
 * 自收全红的硬可行性判据。
 *
 * 全红要求把本副剩余的红桃全部收进自己的墩里；一墩红桃由本墩最大的红桃赢下，
 * 所以我出的每一张红桃都必须压住对手当时剩下的最大红桃，而一墩最多同时带走
 * 对手三张红桃。按“我的红桃从大到小 + 对手红桃从大到小”做贪心配对即可：
 *
 *   H[0] > U[0]，H[1] > U[3]，H[2] > U[6] …
 *
 * 配不上且手里红桃用完仍有对手红桃，就永远收不齐。例如手里只剩 ♥A/♥8/♥2，
 * 而未现红桃里还有 ♥K/♥Q/♥J…，♥8 压不住其中任何一张，就不能把“已收 4 张
 * 红桃”当成继续收全红的活计划。
 */
function canStillSweepHearts(
  ownRanks: readonly number[],
  unseenRanks: readonly number[],
): boolean {
  const mine = [...ownRanks].sort((left, right) => right - left);
  const theirs = [...unseenRanks].sort((left, right) => right - left);
  let cursor = 0;
  for (const rank of mine) {
    if (cursor >= theirs.length) return true;
    if (rank <= theirs[cursor]) return false;
    cursor += 3;
  }
  return cursor >= theirs.length;
}

/** 仍未出现、也不在自己手里的红桃牌面（队伍人数固定，公开可算）。 */
function unseenHeartRanks(
  context: PlayDecisionContext,
  seat: Seat,
): number[] {
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  return HEART_CARDS
    .filter((card) => !context.hand.includes(card) && !known.has(card))
    .map((card) => cardRank(card));
}

/**
 * 自己手里一张“对方永远收不走”的红桃。
 *
 * 手里除这张 H 外还有 k 张红桃，而未现红桃里比 H 大的最多 u 张（对方即使
 * 全拿也超不过 u）。每当对方领出比 H 大的红桃，我们都可以垫掉一张其他红桃
 * （赢或输都无所谓，H 不会进对方墩）；这些大红桃耗尽后，对方剩下的红桃都
 * 小于 H，H 必然压住它们，再也收不走。此外还要留一张余量吸收对方低于 H 的
 * 领出，避免先垫光其他红桃后 H 被更大的牌逼出。因此 k > u 时，H 才是对方
 * 全红的硬阻挡张；k == u 仍按真实威胁处理。
 *
 * 1_4_2 第4墩：东家亮♥A，北家持 ♥K/♥10/♥3/♥2。{14,12} 两张比 ♥10 大的
 * 未现红桃可以由 ♥K/♥3/♥2 三张垫牌吸收，所以 ♥10 是保证阻挡张（♥K 也是，
 * 因为其他三张足以吸收唯一更大的♥A）。正确打法是不要用 ♥K 抢东家的 ♥J，
 * 把大负分红桃垫给东家，并保留一张更大的阻挡张把全红彻底锁死。
 */
export function guaranteedHeartStopper(
  ownHandHearts: readonly CardCode[],
  unseenRanks: readonly number[],
): CardCode | null {
  if (ownHandHearts.length === 0) return null;
  const otherHearts = ownHandHearts.length - 1;
  const sorted = [...ownHandHearts].sort(
    (left, right) => cardRank(left) - cardRank(right),
  );
  for (const card of sorted) {
    const rank = cardRank(card);
    const higherUnseen = unseenRanks.filter((unseen) => unseen > rank).length;
    /*
     * 必须留出一张“余量”：被对方用低于 H 的红桃领出时，我们可能先垫掉
     * 一张其他红桃，之后仍要能吸收全部更大的未现红桃。只有其他红桃数
     * 严格大于更大未现红桃数，H 才不是被迫暴露的孤张。1_4_2 第4墩北家
     * 持♥K/10/3/2 满足（3>1）；而只持♥K/2 时 1>1 不成立，仍按真实威胁
     * 处理，避免把“高红桃是盖牌资源”误判成安全阻挡。
     */
    if (otherHearts > higherUnseen) return card;
  }
  return null;
}

/**
 * Public hand-shape check for a resource that can still interrupt an
 * opponent's full-red run: a big heart (♥K/♥Q; ♥A is handled earlier as a hard
 * block) or a long heart suit (4+ hearts including ♥J). When this is absent we
 * must treat stopping East/West from collecting all hearts as the top task.
 */
function hasHeartDefenseResource(ownHandHearts: readonly CardCode[]): boolean {
  if (ownHandHearts.length === 0) return false;
  const ranks = ownHandHearts.map(cardRank);
  const hasBigHeart = ranks.some((rank) => rank >= 12);
  const hasLongHeartSuit =
    ownHandHearts.length >= 4 &&
    ranks.some((rank) => rank >= 11);
  return hasBigHeart || hasLongHeartSuit;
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
   * Our own hand still holds ♥A. An opponent can never capture that card
   * through normal play: playing it wins the heart trick for us, and only a
   * voluntary off-suit discard could hand it over. Keeping it is therefore a
   * hard block on the opponent's full red, not a reason to cash it.
   */
  readonly blockedByOurHeartA: boolean;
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
      blockedByOurHeartA: false,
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
      blockedByOurHeartA: false,
      notCredible: false,
    };
  }
  /*
   * A partner full-red dies the moment a heart trick is already decided for
   * someone else. This is especially important on the current trick: if the
   * projection gives partner zero chance of winning a heart trick that is in
   * progress, feeding that trick to an opponent is a normal negative dump, not
   * a full-red break. Without this gate the planner kept HELP_PARTNER_FULL_RED
   * alive and penalised the low-heart dump far more than overtaking partner.
   */
  const currentTrickHasHeart = context.currentTrick.some(
    (play) => cardSuit(play.card) === '♥',
  );
  const currentTrickProjection = currentTrickHasHeart
    ? projectTrickWinner(
      context,
      context.currentTrick,
      knownPlayedSet(context.playedCards ?? [], context.capturedCards),
    )
    : null;
  if (
    target !== seat &&
    isTeammate(seat, target) &&
    currentTrickProjection !== null &&
    (currentTrickProjection.probabilities[target] ?? 0) <= 0
  ) {
    return {
      status: 'IMPOSSIBLE',
      probability: 0,
      captured,
      relevant: true,
      blockedByOwnHearts: false,
      blockedByOurHeartA: false,
      notCredible: false,
    };
  }
  /*
   * An opponent's full red is already impossible while our hand holds ♥A:
   * only we can win a trick with it, and nothing forces us to discard it
   * off-suit. The old logic treated "we hold high hearts" as a break resource
   * and rewarded cashing ♥A onto the target's ♥Q, even though ♥A itself was
   * the hard block. Do not let BREAK_OPP_FULL_RED justify giving that card
   * away/self-capturing it while the target is far from 13.
   */
  if (target !== seat && !isTeammate(seat, target) && context.hand.includes(HEART_A)) {
    return {
      status: 'IMPOSSIBLE',
      probability: 0,
      captured,
      relevant: true,
      blockedByOwnHearts: false,
      blockedByOurHeartA: true,
      notCredible: false,
    };
  }

  const ownHandHearts = context.hand.filter((card) => cardSuit(card) === '♥');
  /*
   * 对方即使拿到所有未现大红桃，也收不走我们手里的某张红桃时，它的全红
   * 在数学上已经不可能。不要再用“盖过对方中张”的硬拦截把大负分红桃抢回
   * 自己墩里；那会把本可以送给对方的负分变成自己的损失。1_4_2 第4墩：
   * 东家亮♥A，北家持♥K/♥10/♥3/♥2，♥10 是保证阻挡张，♥K 应该垫给东家，
   * 而不是用♥K 压过东家的♥J。
   *
   * 但手里只剩红桃时，对方可以连续领旁门逼我们垫牌；垫到没有其他红桃可垫，
   * 阻挡张仍会被迫垫进对方将赢的墩。因此还要求至少有一张旁门可安全垫出。
   */
  const hasOffSuitDiscard = context.hand.some(
    (held) => cardSuit(held) !== '♥',
  );
  if (target !== seat && !isTeammate(seat, target) && hasOffSuitDiscard) {
    const stopper = guaranteedHeartStopper(
      ownHandHearts,
      unseenHeartRanks(context, seat),
    );
    if (stopper !== null) {
      return {
        status: 'IMPOSSIBLE',
        probability: 0,
        captured,
        relevant: true,
        blockedByOwnHearts: true,
        blockedByOurHeartA: false,
        notCredible: false,
      };
    }
  }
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
   * them is the resource, not the obstacle. For example, when partner has
   * captured seven hearts and we hold the other five, marking the partner plan
   * impossible would make us dump ♥A to an opponent and break the all-red.
   *
   * Only a *partner* plan is suppressed this way. For an opponent target our
   * high hearts are not a blocker but the only way to break the run: when the
   * opponent probes with ♥10/♥J we can choose to cover and take the trick.
   * Marking an opponent's full red "impossible" just because we hold ♥Q/♥J
   * makes us duck ♥10 and lets the target cash ♥A/♥K for the all-red.
   */
  const unseenHearts = 13 - captured - ownHandHearts.length;
  const ownHeartsAreFeedable =
    target !== seat &&
    isTeammate(seat, target) &&
    unseenHearts <= ownHandHearts.length;
  /*
   * 同伴持有已亮或已收的 ♥A 时，己方手里的 ♥K/♥Q 等大红桃不再是全红
   * 阻挡张：同伴的 ♥A 既能压住它们，也能在旁门赢墩上接走它们。尤其
   * 己方只有 ♥KQ 双张时，应保留并尽量垫给同伴，而不是据此把同伴全红
   * 判成“概率极低”。
   */
  const partnerHasHeartAce =
    target !== seat &&
    isTeammate(seat, target) &&
    (litHeartA || heartsBySeat[target].includes(HEART_A));
  const blockedByOwnHearts =
    target !== seat &&
    isTeammate(seat, target) &&
    !partnerHasHeartAce &&
    ownHighHearts >= 2 &&
    targetHighHearts <= 1 &&
    !ownHeartsAreFeedable;

  /*
   * Counting only already-captured hearts overstates a partner full-red. Four
   * captured hearts while the other hands still hold most of the suit is not a
   * live plan just because partner has one high heart. The bogus task makes us
   * keep ♥A and later win the trick on which partner sheds the lit pig.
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
  /*
   * Merely lighting ♥A is a declaration, not proof that the partner is
   * actually collecting all red. Without a heart already captured, a current
   * heart trick where the partner shows high-heart control, or enough hearts
   * under our combined control, treating the lit ♥A as a live full-red plan
   * makes us lead hearts blindly (e.g. 1_1_3 (1) T1: partner only lit ♥A and
   * sheep, we held ♥2/Q/10, and the old task forced a low-heart lead). Keep
   * the task impossible until public play supplies real heart evidence.
   */
  const partnerFullRedNotCredible =
    target !== seat &&
    isTeammate(seat, target) &&
    !ownHeartsAreFeedable &&
    controlledHearts < 8 &&
    unseenHearts > 2 &&
    targetHighHearts < 2 &&
    !currentTrickHighHeartByTarget;
  /*
   * 自收全红不能只看“已经收了几张红桃”。剩余红桃在别人手里时，我必须一张张用更大
   * 的红桃赢下来；手里没有能压住未现大红桃的牌，全红就永远不会发生。这里用
   * `canStillSweepHearts` 做硬可行性判断，避免把只有三张红桃、且压不住未现大牌
   * 的手牌当成活的全红计划（那会连带让它留着 ♥A、最后用 ♠K 收下亮猪）。
   */
  const ownFullRedImpossible =
    target === seat &&
    !canStillSweepHearts(
      ownHandHearts.map((card) => cardRank(card)),
      unseenHeartRanks(context, seat),
    );
  /*
   * 没有已收红桃、也没有亮♥A 表明路线时，仅持 ♥A/K 加小牌（第三大<10）且
   * 红桃仍分散在别家，不能把自收全红当成可信主线。1_1_1 第5墩：北家持
   * ♥A/K/7/5、已收0张红桃、13张红桃尚未出，南家已收羊与变压器，双方全红
   * 可能性都很低。旧逻辑把 OWN_FULL_RED 排到首位，令 ♥A/K 因“红桃被敌方
   * 收走”反被重罚，北家改垫♠8 保留红桃，错过把 ♥A 垫给敌方赢墩的负分。
   * 保留真正有控制力或已亮/已收进展的路线；这里只收窄低结构、无进展的自收全红。
   */
  const ownSortedHeartRanks = ownHandHearts
    .map((card) => cardRank(card))
    .sort((left, right) => right - left);
  const ownLowHeartWithoutProgress =
    target === seat &&
    captured === 0 &&
    !litHeartA &&
    ownHandHearts.length >= 3 &&
    ownHandHearts.length <= 5 &&
    (ownSortedHeartRanks[2] ?? 0) < 10;
  const notCredible =
    blockedByOwnHearts ||
    partnerFullRedNotCredible ||
    ownFullRedImpossible ||
    ownLowHeartWithoutProgress;

  const remaining = context.handCounts?.[seat] ?? context.hand.length;
  let probability = 0.03 + captured * 0.07 + controls * 0.05 + (litHeartA ? 0.12 : 0);
  if (remaining <= 5) probability += 0.05;
  if (target !== seat) probability *= 0.8;
  /*
   * ♥A/K + 三张小牌（如 ♥A/K/8/5/4）不是高概率全红：对手可以把 Q/J/T/9
   * 留到后面，8/5/4 必然被抓住。旧概率只数 A/K 控制张和亮红，给了 25%，
   * 把“先试探再决定”变成了“立即拔A/K”。这里只降低概率、不取消任务，
   * 让第一手仍走第三大探路（`forcedOwnFullRedProbeCard`），但不再压过卖亮货
   * 等更实在的任务。已收红桃或第三大≥10 的强结构不受影响。
   */
  const ownAkLowStructure =
    target === seat &&
    captured === 0 &&
    ownHandHearts.length >= 3 &&
    [...ownHandHearts]
      .sort((left, right) => cardRank(right) - cardRank(left))
      .slice(0, 3)
      .some((card) => cardRank(card) < 10) &&
    ownHandHearts.some((card) => cardRank(card) === 14) &&
    ownHandHearts.some((card) => cardRank(card) === 13);
  if (ownAkLowStructure) probability = Math.min(probability, 0.08);
  if (notCredible) probability = Math.min(probability, 0.02);
  probability = clamp(probability, 0, 0.9);

  const relevant = !notCredible && (
    captured > 0 ||
    (target !== seat && litHeartA) ||
    (target === seat && ownHandHearts.length >= 4)
  );
  return {
    status: 'ACTIVE',
    probability,
    captured,
    relevant,
    blockedByOwnHearts,
    blockedByOurHeartA: false,
    notCredible,
  };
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

  const ownHandHearts = context.hand.filter((card) => cardSuit(card) === '♥');
  const hasHeartDefense = hasHeartDefenseResource(ownHandHearts);
  for (const opponent of opponents) {
    const fullRed = fullRedFacts(opponent, seat, heartsBySeat, lightsBySeat, context);
    const urgentThreat =
      fullRed.status === 'ACTIVE' &&
      (fullRed.relevant || (!fullRed.notCredible && !hasHeartDefense));
    if (fullRed.status === 'ACTIVE' && urgentThreat) {
      const urgent = !hasHeartDefense;
      push(makeTask(
        'BREAK_OPP_FULL_RED',
        opponent,
        seat,
        urgent
          ? TASK_PRIORITY.BREAK_OPP_FULL_RED_URGENT
          : TASK_PRIORITY.BREAK_OPP_FULL_RED,
        urgent
          ? 1
          : taskRelevance('BREAK_OPP_FULL_RED', fullRed.probability, true),
        remainingTricks,
        posture,
        'ACTIVE',
        `避免${opponent}家收全红（破坏${opponent}家收全红，已收${fullRed.captured}张红桃${urgent ? '，己方无大♥/长套阻挡' : ''}）`,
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
        fullRed.blockedByOurHeartA
          ? `${opponent}家收全红已不可能：♥A 在我方手里，敌方拿不到`
          : fullRed.blockedByOwnHearts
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

  /*
   * Only a *live* own full-red suppresses helping partner. `status` stays
   * ACTIVE even when `relevant` is false (e.g. the hand cannot sweep the
   * remaining hearts, or partner's route is not credible). Using the raw
   * status here silently dropped HELP_PARTNER_FULL_RED for every such hand,
   * even though there was no competing own plan.
   */
  const ownFullRedActive = ownFullRed.status === 'ACTIVE' && ownFullRed.relevant;
  const partnerFullRed = fullRedFacts(partner, seat, heartsBySeat, lightsBySeat, context);
  if (partnerFullRed.status === 'ACTIVE' && partnerFullRed.relevant && !ownFullRedActive) {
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
  } else if (partnerFullRed.status === 'SATISFIED' && !ownFullRedActive) {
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
  } else if (partnerFullRed.notCredible && !ownFullRedActive) {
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

  const ownLitGoods: readonly {
    readonly card: CardCode;
    readonly kind: TaskKind;
    readonly label: string;
  }[] = [
    { card: HEART_A, kind: 'SELL_OWN_HEART_A', label: '高红' },
    { card: SHEEP, kind: 'SELL_OWN_SHEEP', label: '高羊' },
    { card: TRANSFORMER, kind: 'SELL_OWN_TRANSFORMER', label: '高变' },
  ];
  for (const good of ownLitGoods) {
    if (!lit.has(good.card) || !context.hand.includes(good.card)) continue;
    push(makeTask(
      good.kind,
      seat,
      seat,
      TASK_PRIORITY[good.kind],
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      `卖出${good.label}：${cardLabel(good.card)}`,
      ['♥', '♠', '♦', '♣'],
      String(good.card),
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
    const forceSelfCapture = opponentLitPig !== undefined
      ? forcedPigSelfCapture(context, opponentLitPig, lightsBySeat)
      : { forced: false, stuck: false };
    push(makeTask(
      'PUSH_PIG_TO_OPPONENT',
      target,
      seat,
      forceSelfCapture.forced
        ? TASK_PRIORITY.PUSH_PIG_FORCE_CAPTURE
        : TASK_PRIORITY.PUSH_PIG_TO_OPPONENT,
      1,
      remainingTricks,
      posture,
      'ACTIVE',
      forceSelfCapture.forced
        ? `拱猪给敌方${target}：其亮猪为最后一门黑桃，领小♠逼其自收${forceSelfCapture.stuck ? '窝猪（-400）' : '猪（-200，单张例外）'}`
        : `拱猪给敌方${target}，避免自己得猪`,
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
    const ownLitPig = lit.has(PIG) && context.hand.includes(PIG);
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
        ? '避免自己得猪（高猪：亮猪自收触发窝猪-400）'
        : ownLitPig
          ? '避免自己得猪（高猪）'
          : '避免自己得猪',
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

  const keyCards = snapshotKeyCards(context);
  const pigInCurrentTrick = context.currentTrick.some(({ card }) => card === PIG);

  /*
   * Dynamic task priorities from public facts, not fixed labels:
   *  - When a live lit sheep (+200) is on the table while the pig is still
   *    unlit (-100), avoiding the pig must yield. Capturing the sheep with the
   *    pig still nets +100, so AVOID_PIG is downgraded and the sheep task is
   *    promoted; sometimes the pig is the correct card to lead/capture the
   *    sheep.
   *  - When an enemy lit transformer is still live, pig and transformer can
   *    land in the same ×4 pile. Pig/transformer tasks are promoted so the
   *    route comparison explicitly tries to avoid that worst case.
   */
  const ranked = tasks.map((task) => {
    let priority = task.priority;
    const notes: string[] = [];
    if (task.kind === 'AVOID_PIG') {
      if (keyCards.sheepDominatesUnlitPig) {
        priority = Math.round(priority * 0.55);
        notes.push('亮羊价值高于未亮猪，避猪降级，可考虑用猪领羊');
      }
      if (keyCards.jointPigTransformerRisk && (keyCards.pigInHand || pigInCurrentTrick)) {
        priority = Math.round(priority * 1.25);
        notes.push(`高变威胁：比较落猪与脱手路线，避免猪+高变同堆×${keyCards.transformerMultiplier}`);
      }
    }
    if (task.kind === 'TRANSFORMER_MANAGEMENT' && keyCards.jointPigTransformerRisk) {
      priority = Math.round(priority * 1.3);
      notes.push(`关键牌账本：猪+亮变同堆最坏损失约${keyCards.worstJointPigTransformerLoss}`);
    }
    if (
      (task.kind === 'CAPTURE_OPP_SHEEP' || task.kind === 'SELL_OWN_SHEEP') &&
      keyCards.sheepDominatesUnlitPig
    ) {
      priority = Math.round(priority * 1.15);
      notes.push('亮羊价值高于未亮猪，优先领羊');
    }

    // Continuity: keep executing the same plan when its public route is still open.
    let bonus = 0;
    if (isOwnSellTaskKind(task.kind) && lastOwnLeadSuit !== null && suitLength(context.hand, lastOwnLeadSuit) <= 2) {
      bonus += 25;
    }
    if (
      (task.kind === 'BREAK_OPP_FULL_RED' || task.kind === 'OWN_FULL_RED' || task.kind === 'HELP_PARTNER_FULL_RED') &&
      lastOwnLeadSuit === '♥'
    ) {
      bonus += 20;
    }
    if (notes.length === 0 && bonus === 0) return task;
    return {
      ...task,
      priority: priority + bonus,
      reason: notes.length === 0 ? task.reason : `${task.reason}（${notes.join('；')}）`,
      ...(notes.length === 0 ? {} : { dynamicReason: notes.join('；') }),
    };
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
    partnerFullRed: {
      status: partnerFullRed.status,
      probability: partnerFullRed.probability,
      captured: partnerFullRed.captured,
      relevant: partnerFullRed.relevant,
      blockedByOwnHearts: partnerFullRed.blockedByOwnHearts,
      blockedByOurHeartA: partnerFullRed.blockedByOurHeartA,
      notCredible: partnerFullRed.notCredible,
    },
    heartsBySeat,
    capturedBySeat: context.capturedCards,
    lightsBySeat,
    pigOwner,
    sheepOwner,
    transformerOwner,
    firstLead,
    ownLeadCount,
    lastOwnLeadSuit,
    keyCards,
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
