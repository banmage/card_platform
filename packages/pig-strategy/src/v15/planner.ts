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
  isScoringCard,
  type CardCode,
  type PlayDecisionContext,
  type Seat,
  type Suit,
  type TrickPlay,
} from '@card-platform/pig-domain';
import {
  cardValue,
  expectedTransformerTeamValue,
  isHighestRemaining,
  isPubliclyHighestRemaining,
  isTeammate,
  knownPlayedSet,
  knownTrickWinner,
  canUnseenCardBeat,
  observedPlays,
  offSuitThrowInThreats,
  originalHandSpadeCount,
  partnerPubliclyVoidOrEmptied,
  partnerShortSuitProfile,
  projectTrickWinner,
  projectedSeatScore,
  shownSuitCount,
  shownVoidIn,
  suitLength,
  trickRawValue,
  unseenSuitCards,
} from './evaluate';
import {
  clearPigExitStatus,
  isOwnSellTaskKind,
  type PlanTask,
  type TaskPlan,
} from './tasks';

const DIAMOND_A = encodeCard('♦', 14);
const DIAMOND_K = encodeCard('♦', 13);
const DIAMOND_Q = encodeCard('♦', 12);

/**
 * Turns a ranked task plan into small card-level biases. The existing
 * V1.5-lite heuristic remains the base score; tasks only add strategic intent.
 * All biases are `[P]` audit weights and never expand the legal set.
 */

export const TASK_SCORE = {
  BREAK_WIN_HEART: 210,
  BREAK_OTHER_WIN_HEART: 70,
  BREAK_TARGET_KEEPS_HEART: -180,
  BREAK_LEAD_HEART: 55,

  BREAK_WIN_KEY: 230,
  BREAK_OTHER_WIN_KEY: 80,
  BREAK_TARGET_KEEPS_KEY: -200,
  BREAK_LEAD_KEY: 45,
  /** 满贯目标只差关键牌时，不能把该关键牌领出去送给对方收墩。 */
  BREAK_LEAD_KEY_RISK: -220,
  /** 破满贯时先领非关键小牌脱手，避免把大牌/关键牌的控制权交出去。 */
  BREAK_LEAD_SAFE: 20,

  OWN_WIN_HEART: 190,
  /**
   * 全红探路中张（♥10/J/Q）。它不是“确定赢墩”，但对手要么放行让我们继续
   * 收全红，要么只能用大红桃盖过、把红桃负分收进自己堆；两种结局都可接受，
   * 所以不能按 OWN_LOSE_HEART 处理。略高于 OWN_WIN_HEART，保证同等条件下
   * 先出最低的探路中张、把♥A/♥K 留作控制。
   */
  OWN_PROBE_HEART: 200,
  /**
   * 全红推进中领出可兑现的顶张（♥A，或♥A 已在自己手里时的♥K）。先拔顶张把
   * 对手的红桃全部逼出来，剩下的中小红桃才不会被对手反超；否则领♥3/♥6 会
   * 让对手用♥8/♥J 白拿一墩，直接断掉全红。
   */
  OWN_CASH_HEART: 200,
  /**
   * 全红收尾只剩小牌时，领出一张“剩余未现红桃都压不过”的安全张。多个安全
   * 张同分时按牌码升序取最小，保留更大的红桃继续控墩；不能把会被对手压过的
   * 小牌当“连续推进”，否则一墩就把全红送掉。
   */
  OWN_SAFE_LEAD_HEART: 190,
  OWN_PARTNER_WIN_HEART: -150,
  OWN_LOSE_HEART: -130,
  OWN_LEAD_HEART: 70,

  OWN_SLAM_WIN_KEY: 210,
  OWN_SLAM_PARTNER_KEY: -160,
  OWN_SLAM_LOSE_KEY: -140,
  OWN_SLAM_LEAD_KEY: 55,

  HELP_WIN_HEART: 150,
  HELP_OVERTAKE_HEART: -170,
  HELP_FEED_HEART: 150,
  HELP_LEAD_HEART: 45,
  /**
   * The partner is collecting all hearts and already winning the trick: hand
   * over the highest heart in hand immediately instead of keeping it as a
   * "safe" middle card. Leaving a Q/K behind can strand it and stall the full
   * red (or let an opponent take it later).
   */
  HELP_FEED_HIGH_HEART: 120,
  HELP_WIN_KEY: 160,
  HELP_OVERTAKE_KEY: -170,
  HELP_FEED_KEY: 150,
  HELP_OPPONENT_TAKES_HEART: -140,
  HELP_OPPONENT_TAKES_KEY: -120,
  /**
   * While the partner is actively collecting all red, any heart we hand to an
   * opponent kills the +200/+400 full-red swing. This is much larger than the
   * value of selling a lit ♥A, so it must dominate the generic sell/avoid
   * biases when a safe non-heart discard exists.
   */
  PARTNER_FULL_RED_HEART_TO_OPPONENT: -600,
  /**
   * Covering the partner's already-winning heart guarantees the trick leaves
   * the full-red line. The regular HELP_OVERTAKE_HEART penalty is weighted by
   * task priority, so a higher-priority task can still make the overtake look
   * attractive; this unconditional penalty keeps the partner's heart safe.
   */
  PARTNER_FULL_RED_HEART_OVERTAKE: -420,
  /**
   * The same principle applies to any suit, not only hearts. While partner is
   * collecting all red or a slam, taking the lead away from a partner whose
   * winning card is already publicly boss is pure harm: the partner then
   * cannot keep feeding hearts onto their own winners. Deal 1_3_1 trick 9 is
   * the canonical case: South's ♣K was winning, North held ♣A/♣10, and only
   * West's ♣J was still unseen. Overtaking with ♣A won a clean trick but took
   * the lead away from South's full-red route.
   */
  PARTNER_PLAN_SUIT_OVERTAKE: -420,

  SELL_DUMP_OPPONENT: 200,
  SELL_SELF_CAPTURE: -230,
  SELL_PARTNER_CAPTURE: -70,
  SELL_LEAD_GOOD: -170,
  SELL_SHORT_VOID: 80,
  SELL_CONTINUITY: 55,
  SECURE_SHEEP: 170,

  /**
   * Clear-short-suit pig exit. The route is: cash the control in the shortest
   * minor, empty that suit, repeat on the other minor, then discard the pig
   * onto an opponent's winning trick when partner leads a void suit back.
   */
  CLEAR_CONTROL_LEAD: 300,
  CLEAR_CONTROL_LEAD_SHORTER_STEP: 40,
  CLEAR_SHORT_EXIT: 190,
  CLEAR_FOLLOW_CONTROL_WIN: 180,
  CLEAR_DUMP_PIG_OPPONENT: 270,
  CLEAR_DUMP_HEART_OPPONENT: 220,
  CLEAR_PROTECT_PARTNER: -240,

  /**
   * Own lit-pig exit route. When this seat lit the pig and has no slam/full-red
   * plan, it must stop hoarding high cards: finish its own short suits (e.g.
   * ♥J then ♥10) or clear easy-win suits, then sell the pig. The route is
   * public only (revealed light + own hand) and overrides generic middle-card
   * ties that keep the smaller card.
   */
  LIT_PIG_EXIT_SHORT_LEAD: 140,
  LIT_PIG_EXIT_SHORT_LENGTH_STEP: 30,
  LIT_PIG_EXIT_SHORT_RANK: 8,

  /**
   * Lead a partner's shown void so the partner can shed its lit pig/♥A.
   * The short step is deliberately large: when the suit is led, only the
   * lowest card maximises the chance an opponent wins the trick and takes the
   * shed negative card. A small step would let the generic "middle card first"
   * and opening-lead biases keep the high card, which can hand the pig back to
   * our side if the leader wins its own trick.
   */
  PARTNER_VOID_SELL_LEAD: 230,
  PARTNER_VOID_SELL_SHORT_STEP: 125,

  HELP_PARTNER_SELL: 190,
  HELP_PARTNER_CAPTURE: -210,
  HELP_PARTNER_OVERTAKE: -150,
  /** Lead a boss card that lets the lit-sheep holder discard the sheep. */
  SHEEP_ROUTE_LEAD: 240,
  /**
   * The sheep holder leads ♦J after partner's first-round small diamond
   * declared ♦A. The lead is legal because diamonds have already been led and
   * partner still holds the ace to overtake (呆傻牵羊).
   */
  SHEEP_SIGNAL_LEAD: 480,
  /** Partner signalled ♦A: keep it instead of cashing it as a lead. */
  PARTNER_SHEEP_ACE_RETENTION: -220,
  /**
   * Once we regain the lead after the first-round small-diamond signal, cashing
   * ♦A immediately lets the still-holding partner dump ♦J onto it. This closes
   * the 呆傻牵羊 loop and is strictly better than waiting for partner to find
   * the lead again; the old retention rule must not block it.
   */
  PARTNER_SHEEP_ACE_CLOSE: 160,
  /** Continue the ♦KQ pen-clearing route after the ♦K denial. */
  PARTNER_SHEEP_PEN_CONTINUE: 90,
  /** Win the current trick to unlock the next-hand sheep shed route. */
  SHEEP_ROUTE_OVERTAKE: 250,
  /** Leading a non-boss diamond while partner's lit sheep is unclaimed. */
  SHEEP_UNSAFE_DIAMOND_LEAD: -120,
  /**
   * P-67: when a non-diamond lead is meant to let the lit-sheep holder shed,
   * use a card that is boss from public information. A privately boss low card
   * gives the partner no confidence and can waste the only shed window.
   */
  PUBLIC_BOSS_SHEEP_ROUTE: 260,

  /**
   * P-68 脱手前清投入：as long as an off-suit can still be led low by an
   * opponent to force us to win, a low-heart "exit" is not an exit. Keep ♥A as
   * the protection card and clear the threatening suits first.
   */
  THROW_IN_HEART_EXIT_BEFORE_CLEAR: -260,
  THROW_IN_HEART_A_BEFORE_CLEAR: -240,
  /** Leading the last card of a threatening suit removes that route for good. */
  THROW_IN_CLEAR_SHORT_EXIT: 150,
  /** Clearing with the publicly highest card avoids partner misreads. */
  THROW_IN_CLEAR_BOSS: 90,
  /** The threat suit's lowest unseen card is the 2: clear it before anything else. */
  THROW_IN_CLEAR_LOWEST_TWO: 60,
  /**
   * With the pig in hand, a live ♠2 is the classic throw-in card: an opponent
   * leads it, our lowest spade wins, and we are forced to lead again (often
   * into the pig). Clearing it with a publicly boss spade while we still hold
   * the lead is worth more than shedding a losing side suit first, because
   * shedding first hands the opponents the ♠2 throw-in window.
   */
  THROW_IN_CLEAR_PIG_SPADE_THREAT: 220,
  /** Our side captures the lit sheep; keep it away from the opponents. */
  SHEEP_SELF_CAPTURE: 130,
  /** Extra value when the transformer holder captures the sheep. */
  SHEEP_TRANSFORMER_BONUS: 90,

  PUSH_PIG_SUCCESS: 190,
  PUSH_PIG_FAIL: -210,
  PUSH_PIG_LEAD: 55,
  PUSH_PIG_LEAD_RISK: -120,
  /**
   * The opponent lit the pig and public counting proves ♠Q is its only spade.
   * Leading a lower spade forces that seat to win the trick with its own lit
   * pig, scoring 窝猪 -400 instead of letting it shed the pig onto our trick.
   * This is the concrete 拱猪 route the task list names; without a card bias
   * the generic lead heuristics can pick an unrelated card and hand the pig
   * back to our side.
   */
  PUSH_PIG_FORCE_CAPTURE: 420,
  /** Prefer the lowest forcing spade so higher spades stay as future controls. */
  PUSH_PIG_FORCE_SHORT_STEP: 12,

  CAPTURE_SHEEP_SUCCESS: 180,
  CAPTURE_SHEEP_FAIL: -150,

  AVOID_PIG_CAPTURE: -240,
  AVOID_PIG_SAFE: 60,
  AVOID_PIG_LEAD: -170,
  AVOID_PIG_DUMP: 70,
  /**
   * 猪是手里最后一张黑桃且本墩由敌方收墩：继续持有几乎等于下一墩被逼自收，
   * 缺门垫掉是严格更优。分值要压过“垫♥K 得 DUMP_NEGATIVE_ENEMY(90)、
   * 垫猪被 AVOID_PIG_CAPTURE 概率惩罚”的差额。
   */
  AVOID_PIG_LAST_SPADE_DUMP: 300,
  /**
   * Cash a top heart while last to play and the lit pig is still loose.
   * Keeping ♥A lets a later trick force us to win it while partner sheds the
   * pig. The base heuristic doubles the negative last-player heart value
   * (~-240) and gives a low-heart exit ~+70, so after priority/posture scaling
   * the raw bonus needs to be above ~470 to flip the choice. 520 leaves a
   * small margin without overriding an active all-red collection plan (the
   * caller already suppresses the route in that case).
   */
  AVOID_PIG_CASH_HIGH_HEART: 520,
  /**
   * Dynamic key-card comparison: a live lit sheep (+200) is worth more than
   * an unlit pig (-100). When both are in the same trick and our team wins,
   * the joint net value is +100, so the old "self-capture pig" penalty
   * (-240) must yield to the net value instead of vetoing the sheep route.
   */
  AVOID_PIG_SHEEP_JOINT: 120,
  /** With a live lit sheep on the board, leading the pig is no longer a pure loss. */
  AVOID_PIG_SHEEP_LEAD: 30,

  AVOID_HEART_MAX: 170,
  AVOID_HEART_FEED_MAX: 100,
  AVOID_HEART_LEAD_HIGH: -90,
  /** A sure side-suit winner forces void seats to discard hearts to us. */
  AVOID_HEART_SURE_WIN_CAPTURE: -140,

  TRANSFORMER_ENEMY_NEGATIVE: 190,
  TRANSFORMER_ENEMY_POSITIVE: -170,
  TRANSFORMER_ENEMY_SOLO: -150,
  /**
   * 敌方正在收全红时，其当前堆可能仍是负分（红桃尚未收齐），但全红一旦成立
   * 整堆会翻正，亮变 ×4 会把 +200/+400 放大成灾难。不能只看当前符号。
   */
  TRANSFORMER_ENEMY_FULL_RED: -300,
  TRANSFORMER_TEAM_NEGATIVE: -190,
  TRANSFORMER_TEAM_POSITIVE: 150,
  TRANSFORMER_TEAM_SOLO: 130,
  TRANSFORMER_STEAL_FROM_PARTNER_NEGATIVE: 70,
  /**
   * Deal 1_4_3 trick 2: partner's ♣K is already winning and we still hold
   * ♣10 plus many unknown cards. The old solo bonus assumed "partner's visible
   * pile is empty, therefore partner is solo", so North donated the
   * transformer to South, whose hidden ♥Q/♥9 later made it a ×2 amplifier on a
   * negative pile. Seen scoring cards only prove solo in the endgame; while
   * partner still has several unknown cards, keep the transformer and look for
   * a negative opponent pile instead of gifting it to partner.
   */
  TRANSFORMER_PARTNER_UNKNOWN_RISK: -120,
  /**
   * Deal 1_4_3 trick 3: partner led ♦7, we are void, and West still acts
   * behind us. Throwing ♥5 now either gives the heart to a partner who may be
   * collecting all red (good) or to the overtaking opponent (breaks the plan).
   * With no burden and safe non-heart discards the wait is free, so do not
   * commit any heart before partner's card has actually held. Even a zero
   * heart (♥2~♥4) is part of the thirteen-card all-red set.
   */
  PRESERVE_HEART_FOR_PARTNER_WAIT: -180,

  /** A lit transformer must not be self-captured on a negative/difficult hand. */
  TRANSFORMER_SELF_CAPTURE_FORBIDDEN: 500,
  /**
   * Cash ♣Q before partner dumps the lit transformer. The queen is above ♣10
   * so keeping it forces a later duck-or-capture dilemma, but unlike ♣K/♣A it
   * is not a control we need later; leading it now either loses to an
   * opponent's higher club or wins a clean trick without the transformer.
   */
  TRANSFORMER_SHED_QUEEN_LEAD: 160,
  /** Leading ♣K/♣A just gives partner a bigger landing card for ♣10. */
  TRANSFORMER_LEAD_HIGH_CLUB_RISK: -220,
  /**
   * 敌方亮变未落、己方又收不了全红时，高梅花本来是该尽早卸掉的责任张。
   * 旧逻辑一律按“别给敌方垫高变”给 -220；但如果自己的捕获堆里还没有猪/负分
   * 红桃，敌方把♣10 垫进来也只是独拿 +100（或放大已有的正分），并不立即变负。
   * 先兑现♣A/♣K 还能避免下一轮被♣10 追着收进带负分的倍率堆。1_4_2 第1墩
   * 北家持♣A、下家西亮♣10，正确路线是先领♣A，再领小梅花让南家♣Q 接变。
   */
  TRANSFORMER_CLEAN_HIGH_CLUB_SHED: 180,
  /**
   * 同伴已经用公开最大张赢着同门，自己跟牌时把♣K/♣A 垫在下面脱手。
   * 亮变未落且己方不收红时，这些高梅花留着只会在下一轮被迫盖过♣10，
   * 把倍率接进自家堆；垫给同伴的必得墩不改变本墩归属，却能少一张帽子。
   */
  TRANSFORMER_PARTNER_BOSS_HIGH_CLUB_DUMP: 90,

  DUMP_NEGATIVE_ENEMY: 90,
  DUMP_NEGATIVE_TEAM: -60,
  DUMP_LOW_HEART_LEAD: 35,
  /**
   * 自己已经把变压器收进捕获堆（未亮 ×2、亮变 ×4）时，缺门垫掉一张负分红桃
   * 比留在手里更便宜：留下的红桃迟早会被下一轮红桃追着打进倍率堆，现在垫给
   * 本墩收墩方只按面值记一次。仅限缺门（本墩不可能赢）且没有全红/满贯路线，
   * 避免拆掉真正的红桃收集计划；也不在敌方活跃全红时把红桃喂给该敌方。
   */
  TRANSFORMER_OWN_SHED_HEART: 90,
  /**
   * P-60 短红弃大：同伴用一门我方已缺的必得张领出，本墩是明确的“邀垫”。
   * 手里的大红桃（♥A/K）若留着，迟早要在红桃墩上被迫打出；那时往往还会把
   * 对手的红桃甚至变压器一起收进自家堆。现在垫给已经赢墩的同伴，负分只在
   * 队内转移，却换掉了一张未来会被迫收红的责任牌。这个正分需要同时抵过
   * AVOID_HEARTS 的“己方收红”扣分（约 50）和 P-24 的“不垫同伴负分”偏好
   * （DUMP_NEGATIVE_TEAM，权重 0.25），所以取 150；仍低于明确的猪/羊/变
   * 任务，不应把更大的危险张留在手里。
   */
  PARTNER_BOSS_SHED_HIGH_HEART: 150,

  CONTINUITY_SUIT: 25,
  CONTINUITY_SHORT: 55,

  OPENING_PARTNER_PIG_LONG_MIDDLE: 110,
  OPENING_PARTNER_PIG_SPADE: -70,
  OPENING_PARTNER_SHEEP_DA_DIAMOND: 120,
  OPENING_PARTNER_SHEEP_DA_ACE: 100,
  OPENING_PARTNER_SHEEP_DA_LOW_STEP: 110,
  OPENING_PARTNER_SHEEP_DA_HOLD_ACE: -160,
  OPENING_PARTNER_SHEEP_DKQ: 100,
  OPENING_PARTNER_SHEEP_DKQ_KING_STEP: 40,
  OPENING_PARTNER_SHEEP_DK_SHORT: 110,
  /**
   * Partner lit sheep, we have no ♦A and no diamond-pen route: per
   * 出牌策略_1 2.3 lead our own long suit and use a non-minimum middle card
   * (prefer the third-highest) so the top honors stay for a later sheep lead.
   */
  OPENING_PARTNER_SHEEP_LONG_SUIT: 120,
  OPENING_PARTNER_SHEEP_BAD_DIAMOND: -100,
  OPENING_PIG_SHORT_DIAMOND: 110,
  OPENING_SHEEP_DAK_ACE: 200,
  OPENING_SHEEP_DAK_OTHER_DIAMOND: -60,
  /**
   * 羊未亮且持♦AK，首手♦A示控并拿到羊后应换门。继续领第二轮♦时，
   * 六张方片长套第二轮很可能已有对手缺门，把猪/变压器/红桃垫进方片墩；
   * 这个风险需要压过 P-16/P-03 的中间张与长套建立加分。
   */
  POST_SHEEP_DIAMOND_SWITCH_RISK: -140,
  OPENING_SLAM_DIAMOND: 90,
  OPENING_SHORT_SUIT: 45,

  PARTNER_INTENT_PIG_SHORT_DIAMOND: 110,
  PARTNER_INTENT_SHEEP_CLEAR_BOSS: 80,
  PARTNER_INTENT_SHEEP_NONBOSS: -80,
  PARTNER_INTENT_VOID_GOODS: 90,
  /** 同伴首次非黑桃首引读作短套，打光后领小牌让其垫卖货。 */
  PARTNER_INTENT_SHORT_EMPTY_LOW: 150,
  /** 已无小牌时改领该门大牌，让同伴垫出次短花色。 */
  PARTNER_INTENT_SHORT_BIG_TO_SECOND: 150,
  /** 同伴次短花色打光后，领该门小牌给其卖货。 */
  PARTNER_INTENT_SECOND_SHORT_LOW: 140,
  /** 同伴亮羊且短套打光，用公开最大张领该门让同伴垫羊。 */
  PARTNER_INTENT_SHEEP_VOID_BOSS: 200,
  PARTNER_INTENT_SHEEP_VOID_NONBOSS: -140,
  /** 同伴仍可能收全红时把红桃喂给同伴（含 ♥KQ 双张垫出）。 */
  PARTNER_FULL_RED_HEART_TO_PARTNER: 150,
  /** 己方红桃超过3张且同伴仍可能全红时，更不随意把红桃垫给敌方。 */
  PARTNER_FULL_RED_MANY_HEARTS_PROTECT: -100,

  /** Lost trick while partner still owns a lit sheep: keep the boss for later. */
  PARTNER_SHEEP_PRESERVE_LOW: 110,
} as const;

export interface TaskCardEvaluation {
  readonly score: number;
  readonly reasons: readonly string[];
  readonly topTaskId: string | null;
  readonly activeTaskIds: readonly string[];
}

interface CandidateFacts {
  readonly leading: boolean;
  readonly leadSuit: Suit | null;
  readonly candidateTrick: readonly TrickPlay[];
  readonly winner: Seat | null;
  readonly existingWinner: Seat | null;
  readonly raw: number;
  /**
   * Negative value of the hearts in the trick only. `raw` also contains the
   * pig/sheep/transformer, which must not masquerade as "heart negative points"
   * when the AVOID_HEARTS task computes its feed/penalty.
   */
  readonly heartRaw: number;
  /**
   * Public-information probability that the acting seat's own side (self plus
   * partner) ends up winning the trick. The point-estimate `winner` is not
   * enough for negative goods: a 46% self-capture chance must not be treated
   * as a sure opponent win.
   */
  readonly ourTeamWinProbability: number;
  readonly cardRaw: number;
  readonly followingSuit: boolean;
  readonly ownsLeadSuit: boolean;
  readonly finalPlayer: boolean;
  readonly trickHasHeart: boolean;
  readonly trickHasPig: boolean;
  readonly trickHasSheep: boolean;
  readonly trickHasTransformer: boolean;
  readonly heartsInTrick: number;
  readonly firstHeartCover: boolean;
  readonly ourTeamWins: boolean;
  readonly partnerWins: boolean;
  readonly opponentWins: boolean;
  readonly takesPartnerLead: boolean;
}

function buildFacts(
  context: PlayDecisionContext,
  card: CardCode,
  leading: boolean,
  lit: ReadonlySet<CardCode>,
  knownPlayed: ReadonlySet<CardCode>,
): CandidateFacts {
  const seat = context.seat;
  const candidateTrick: readonly TrickPlay[] = leading
    ? [{ seat, card }]
    : [...context.currentTrick, { seat, card }];
  /*
   * Do not treat the current partial-trick leader as the final winner. Use the
   * public-information projection so a partner temporarily winning with a low
   * card is not assumed to keep the trick when an opponent still has to act.
   */
  const projection = leading
    ? null
    : projectTrickWinner(context, candidateTrick, knownPlayed);
  const winner = projection?.winner ?? null;
  const existingWinner = leading ? null : knownTrickWinner(context.currentTrick);
  const raw = trickRawValue(candidateTrick, lit, context.redDoubled);
  const heartRaw = candidateTrick.reduce(
    (total, play) => cardSuit(play.card) === '♥'
      ? total + cardValue(play.card, lit, context.redDoubled)
      : total,
    0,
  );
  const ourTeamWinProbability = projection === null
    ? 0
    : SEATS.reduce(
      (total, candidateSeat) => isTeammate(seat, candidateSeat)
        ? total + (projection.probabilities[candidateSeat] ?? 0)
        : total,
      0,
    );
  const leadSuit = leading ? null : cardSuit(context.currentTrick[0].card);
  const suits = new Set(context.hand.map((held) => cardSuit(held)));
  const followingSuit = leadSuit !== null && cardSuit(card) === leadSuit;
  const ownsLeadSuit = leadSuit !== null && context.hand.some(
    (held) => cardSuit(held) === leadSuit,
  );
  const finalPlayer = !leading && context.currentTrick.length === 3;
  const ourTeamWins = winner !== null && isTeammate(seat, winner);
  const partnerWins = winner !== null && winner !== seat && isTeammate(seat, winner);
  const opponentWins = winner !== null && !isTeammate(seat, winner);
  const takesPartnerLead =
    existingWinner !== null &&
    winner !== null &&
    existingWinner !== seat &&
    isTeammate(seat, existingWinner) &&
    ourTeamWins &&
    winner !== existingWinner;
  const firstHeartCover =
    finalPlayer &&
    leadSuit === '♥' &&
    context.firstLedSuitStatus?.['♥'] === 'NOT_LED' &&
    existingWinner !== null &&
    !isTeammate(seat, existingWinner) &&
    ourTeamWins &&
    cardSuit(card) === '♥';
  return {
    leading,
    leadSuit,
    candidateTrick,
    winner,
    existingWinner,
    raw,
    heartRaw,
    ourTeamWinProbability,
    cardRaw: cardValue(card, lit, context.redDoubled),
    followingSuit,
    ownsLeadSuit,
    finalPlayer,
    trickHasHeart: candidateTrick.some((play) => cardSuit(play.card) === '♥'),
    trickHasPig: candidateTrick.some((play) => play.card === PIG),
    trickHasSheep: candidateTrick.some((play) => play.card === SHEEP),
    trickHasTransformer: candidateTrick.some((play) => play.card === TRANSFORMER),
    heartsInTrick: candidateTrick.filter((play) => cardSuit(play.card) === '♥').length,
    firstHeartCover,
    ourTeamWins,
    partnerWins,
    opponentWins,
    takesPartnerLead,
  };
}

/**
 * P-60 短红弃大：partner deliberately led a boss card in a suit we are void in
 * and is certain to win the trick. That is a public "shed here" invitation, not
 * an accident. If we still hold the boss heart and neither side is collecting
 * hearts, keeping it only postpones the loss: the next heart trick can force us
 * to play it and drag extra hearts (or the transformer) into our own pile.
 * Dumping it to partner moves the same negative value inside our team while we
 * keep the low hearts as safe exits.
 *
 * The trick must be otherwise clean: adding a high heart to a partner trick
 * that already holds the sheep, pig or transformer would change a positive or
 * already-negative pile instead of a neutral discard.
 */
function partnerBossShedsHighHeart(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  facts: CandidateFacts,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  if (facts.leading || facts.followingSuit) return false;
  if (!facts.partnerWins || facts.ourTeamWinProbability < 0.9) return false;
  const lead = context.currentTrick[0];
  if (lead === undefined || lead.seat !== plan.partner) return false;
  if (cardSuit(lead.card) === '♥') return false;
  /* Partner's lead is a guaranteed boss, so the invitation can be repeated. */
  if (!isHighestRemaining(lead.card, context.hand, knownPlayed)) return false;
  if (cardSuit(card) !== '♥' || cardRank(card) < 13) return false;
  if (!isHighestRemaining(card, context.hand, knownPlayed)) return false;
  if (context.currentTrick.some((play) =>
    cardSuit(play.card) === '♥' ||
    play.card === PIG ||
    play.card === SHEEP ||
    play.card === TRANSFORMER
  )) {
    return false;
  }
  /*
   * P-60 的前提是“负分只在队内转移、不会被倍率放大”。如果同伴已经收下
   * 变压器，或同伴亮着未落的变压器，再往他的堆里垫♥A/K 会被 ×2/×4：
   * 这不是中性转移，而是把一张本来可以留着自己接红桃、保护同伴负分堆的
   * 控制张，变成同伴倍率堆里的额外负分。此时应保留♥A/K，等下一墩自己
   * 反超红桃，把红桃收进没有变压器的自家堆。
   */
  const partnerTransformerRisk =
    plan.transformerOwner === plan.partner ||
    (plan.lightsBySeat[plan.partner].includes(TRANSFORMER) &&
      !knownPlayed.has(TRANSFORMER));
  if (partnerTransformerRisk) return false;
  return !plan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'HELP_PARTNER_SLAM' ||
    task.kind === 'BREAK_OPP_FULL_RED' ||
    task.kind === 'BREAK_OPP_SLAM'
  );
}

/**
 * The acting seat lit the pig and still holds it with a non-single spade hand,
 * so capturing it scores -400 (窝猪), not the usual -200.
 */
function selfStuckPigRisk(context: PlayDecisionContext, plan: TaskPlan): boolean {
  const lit = new Set(context.litCards);
  return lit.has(PIG) &&
    context.hand.includes(PIG) &&
    plan.lightsBySeat[plan.seat].includes(PIG) &&
    originalHandSpadeCount(context, plan.seat) !== 1;
}

function partnerLitNegative(plan: TaskPlan): readonly CardCode[] {
  return [PIG, HEART_A].filter(
    (card) =>
      plan.lightsBySeat[plan.partner].includes(card) &&
      Object.values(plan.capturedBySeat).every(
        (cards) => cards.indexOf(card) === -1,
      ),
  );
}

function partnerLitSheep(plan: TaskPlan): boolean {
  return plan.lightsBySeat[plan.partner].includes(SHEEP) && plan.sheepOwner === null;
}

function partnerLitSheepUnclaimed(plan: TaskPlan): boolean {
  return plan.lightsBySeat[plan.partner].includes(SHEEP) && plan.sheepOwner === null;
}

/**
 * P-56 branch A (长套牵羊): partner lit the sheep, we have no ♦A / ♦KQ / ♦K+small
 * diamond route of our own, we have no own goods to sell, and no live
 * partner-full-red route. On our first lead, play the third-highest card of
 * our longest non-diamond suit so the top honors are kept to win the later
 * sheep-shedding trick.
 *
 * Only public information and our own hand are used. Returning the exact card
 * lets both the planner bias and the spade pig-pen guard agree on the same
 * "partner-sheep long-suit lead" semantics instead of opening up every spade
 * lead with two pig pens.
 */
export function partnerSheepLongSuitLeadCard(
  context: PlayDecisionContext,
  plan: TaskPlan,
): CardCode | null {
  if (context.currentTrick.length > 0) return null;
  if (!plan.firstLead) return null;
  if ((context.trickNumber ?? 1) > 3) return null;
  if (!partnerLitSheepUnclaimed(plan)) return null;
  if (context.hand.includes(DIAMOND_A)) return null;
  const diamondCount = suitLength(context.hand, '♦');
  const hasDiamondK = context.hand.includes(DIAMOND_K);
  const hasDiamondQ = context.hand.includes(DIAMOND_Q);
  if (diamondCount >= 2 && hasDiamondK && hasDiamondQ) return null;
  if (diamondCount === 2 && hasDiamondK) return null;
  const ownLitPigInHand =
    new Set(context.litCards).has(PIG) && context.hand.includes(PIG);
  if (
    ownLitPigInHand ||
    plan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'HELP_PARTNER_SLAM' ||
      task.kind === 'CLEAR_PIG_EXIT' ||
      isOwnSellTaskKind(task.kind),
    )
  ) {
    return null;
  }
  const candidates = (['♠', '♥', '♣'] as const)
    .map((suit) => {
      const cards = context.hand.filter((card) => cardSuit(card) === suit);
      const top = cards.length > 0
        ? Math.max(...cards.map((card) => cardRank(card)))
        : 0;
      return { suit, cards, top };
    })
    .sort((left, right) =>
      right.cards.length - left.cards.length ||
      right.top - left.top ||
      left.suit.localeCompare(right.suit),
    );
  const longest = candidates[0];
  if (longest === undefined || longest.cards.length < 4) return null;
  const sorted = [...longest.cards].sort(
    (left, right) => cardRank(right) - cardRank(left) || left - right,
  );
  return sorted[2] ?? null;
}

type SheepShedRoute = {
  readonly card: CardCode;
  readonly confidence: 'guaranteed' | 'likely';
};

function sheepShedStatusForLead(
  context: PlayDecisionContext,
  plan: TaskPlan,
  lead: CardCode,
  hand: readonly CardCode[],
  known: ReadonlySet<CardCode>,
): 'guaranteed' | 'likely' | null {
  if (!partnerLitSheep(plan)) return null;
  if (!isHighestRemaining(lead, hand, known)) return null;
  /*
   * P-67: the partner must be able to trust this card from public information.
   * A privately boss low card (e.g. ♠5 when we secretly also hold ♠K/♠Q) is not
   * enough: the partner cannot tell whether the unseen spade is ♠2 or a higher
   * card, so it may not dare to shed the lit sheep. Use the publicly highest
   * card of the suit instead.
   */
  if (!isPubliclyHighestRemaining(lead, known)) return null;
  const suit = cardSuit(lead);
  if (suit === '♦') {
    // Partner must follow diamonds because it still holds the sheep.
    return 'guaranteed';
  }
  /*
   * Public void is the cleanest proof that partner can shed the unclaimed lit
   * sheep onto this publicly boss lead (e.g. 1_1_3 (1): South already discarded
   * on a spade trick, North holds ♠A/K/2 and ♠Q is still unlit; leading ♠A
   * lets South discard ♦J into our winning trick). Do not require the first
   * lead to be a non-spade short-suit signal when the void is already shown.
   */
  if (shownVoidIn(context, plan.partner, suit)) return 'guaranteed';
  const shortProfile = partnerShortSuitProfile(context, plan.partner);
  if (
    shortProfile !== null &&
    shortProfile.suit === suit &&
    shortProfile.emptied
  ) {
    // 同伴首次非黑桃短套已公开打光：用公开最大张领该门，让同伴垫亮羊。
    return 'guaranteed';
  }
  const unseen = unseenSuitCards(suit, hand, known);
  if (unseen.length === 0) return 'guaranteed';
  // Partner has already shown three cards in the suit and only one unseen
  // card remains: treat the shed route as the public-information favourite.
  if (shownSuitCount(context, plan.partner, suit) >= 3 && unseen.length <= 1) {
    return 'likely';
  }
  return null;
}

/**
 * Finds a concrete next-hand route that lets the partner shed its unclaimed
 * lit sheep. Two shapes are recognised:
 *
 * 1. We hold the boss card of the sheep suit, so partner is forced to follow
 *    with the sheep and we win the trick.
 * 2. We hold the boss card of another suit and partner has shown enough
 *    cards there to be void (or provably void from public accounting), so
 *    partner can discard the sheep onto our winning trick.
 */
function findSheepShedRoute(
  context: PlayDecisionContext,
  plan: TaskPlan,
  candidate: CardCode,
  facts: CandidateFacts,
): SheepShedRoute | null {
  if (!partnerLitSheep(plan)) return null;
  if (facts.candidateTrick.some((play) => play.card === SHEEP)) return null;

  const handAfter = context.hand.filter((card) => card !== candidate);
  const knownAfter = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  for (const play of facts.candidateTrick) knownAfter.add(play.card);

  for (const lead of handAfter) {
    const confidence = sheepShedStatusForLead(context, plan, lead, handAfter, knownAfter);
    if (confidence !== null) return { card: lead, confidence };
  }
  return null;
}

function transformerHolderIsSelf(context: PlayDecisionContext, plan: TaskPlan): boolean {
  return plan.transformerOwner !== null && isTeammate(plan.transformerOwner, context.seat);
}

/**
 * A non-heart lead that cannot be beaten by any unseen card, in a suit where
 * at least one other seat must already be void. Cashing it wins the trick and
 * collects whatever those seats discard; while live hearts remain outside our
 * hand and we are not collecting all red, that is usually a heart dump onto us.
 */
function sureWinnerCollectsHeartDiscards(
  context: PlayDecisionContext,
  card: CardCode,
  knownPlayed: ReadonlySet<CardCode>,
): boolean {
  if (cardSuit(card) === '♥' || isScoringCard(card)) return false;
  if (!knownPlayed.has(SHEEP)) return false;
  if (!isHighestRemaining(card, context.hand, knownPlayed)) return false;
  const unseenInSuit = unseenSuitCards(cardSuit(card), context.hand, knownPlayed);
  if (unseenInSuit.length >= 3) return false;
  return unseenSuitCards('♥', context.hand, knownPlayed).length > 0;
}

/**
 * True when leading `card` forces a lit-pig opponent to capture its own pig.
 *
 * Public facts required: the pig is unclaimed and was lit by the task target;
 * every spade outside our hand is accounted for except ♠Q. The candidate must
 * be a lower spade so the holder's ♠Q wins the trick instead of our card.
 * `stuck` distinguishes 窝猪 (-400) from the single-spade exception (-200).
 */
function forcedPigSelfCaptureLead(
  context: PlayDecisionContext,
  plan: TaskPlan,
  task: PlanTask,
  card: CardCode,
  knownPlayed: ReadonlySet<CardCode>,
): { readonly forced: boolean; readonly stuck: boolean } {
  if (context.currentTrick.length > 0) return { forced: false, stuck: false };
  if (cardSuit(card) !== '♠' || cardRank(card) >= cardRank(PIG)) {
    return { forced: false, stuck: false };
  }
  if (plan.pigOwner !== null || context.hand.includes(PIG)) {
    return { forced: false, stuck: false };
  }
  if (!plan.lightsBySeat[task.target].includes(PIG)) {
    return { forced: false, stuck: false };
  }
  const unseenSpades = unseenSuitCards('♠', context.hand, knownPlayed);
  if (unseenSpades.length !== 1 || unseenSpades[0] !== PIG) {
    return { forced: false, stuck: false };
  }
  const playedSpades = (context.playedCards ?? []).filter(
    (play) => play.seat === task.target && cardSuit(play.card) === '♠',
  ).length;
  return { forced: true, stuck: playedSpades + 1 > 1 };
}

function taskBias(
  task: PlanTask,
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  facts: CandidateFacts,
  knownPlayed: ReadonlySet<CardCode>,
  applyPartnerFullRedGate = true,
): { score: number; reason: string | null; critical?: boolean } {
  const seat = context.seat;
  const partner = plan.partner;
  const cardIsHeart = cardSuit(card) === '♥';
  const cardIsPig = card === PIG;
  const cardIsSheep = card === SHEEP;
  const cardIsTransformer = card === TRANSFORMER;
  const keyInTrick = facts.trickHasPig || facts.trickHasSheep || facts.trickHasTransformer;
  const heartCollecting = plan.tasks.some(
    (active) => active.kind === 'OWN_FULL_RED' || active.kind === 'OWN_SLAM',
  );
  const partnerCollectingHearts = plan.tasks.some(
    (active) => active.kind === 'HELP_PARTNER_FULL_RED' || active.kind === 'HELP_PARTNER_SLAM',
  );
  const breakingHearts = plan.top?.kind === 'BREAK_OPP_FULL_RED' ||
    plan.top?.kind === 'BREAK_OPP_SLAM';
  const shedHighHeartToPartner = partnerBossShedsHighHeart(
    context,
    plan,
    card,
    facts,
    knownPlayed,
  );

  switch (task.kind) {
    case 'BREAK_OPP_FULL_RED': {
      /*
       * Before the target has shown any full-red progress (captured a heart
       * or lit ♥A), an urgent opening defense task still belongs at the top
       * of the task list, but it must not hijack ordinary non-heart tricks or
       * random low-heart leads. Once a heart trick is actually being played,
       * the normal break logic applies.
       */
      const targetHasProgress =
        plan.heartsBySeat[task.target].length > 0 ||
        plan.lightsBySeat[task.target].includes(HEART_A);
      if (facts.leading) {
        if (cardIsHeart) {
          if (!targetHasProgress) return { score: 0, reason: null };
          return {
            score: TASK_SCORE.BREAK_LEAD_HEART,
            reason: `任务：${task.reason}，领红桃逼其他家收红`,
          };
        }
        return { score: 0, reason: null };
      }
      if (!targetHasProgress && facts.leadSuit !== '♥') {
        /*
         * Even before the target has captured a heart, discarding a heart
         * off-suit into a trick the target is already winning directly starts
         * its full-red progress. In 1_1_2 T3 West's ♠A wins while ♠Q is in the
         * trick; South must not dump ♥9 onto it (♦10 is the safe discard).
         * Keep ordinary non-heart tricks untouched.
         */
        if (
          cardIsHeart &&
          !facts.followingSuit &&
          !facts.leading &&
          facts.winner !== null &&
          facts.winner === task.target
        ) {
          return {
            score: TASK_SCORE.BREAK_TARGET_KEEPS_HEART,
            reason: `任务：${task.reason}，不能把红桃垫给正在收墩的${task.target}家助其全红`,
            critical: true,
          };
        }
        return { score: 0, reason: null };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      if (facts.winner === task.target) {
        return {
          score: TASK_SCORE.BREAK_TARGET_KEEPS_HEART,
          reason: `任务：${task.reason}，不能让${task.target}继续收红`,
        };
      }
      if (facts.ourTeamWins) {
        return {
          score: TASK_SCORE.BREAK_WIN_HEART,
          reason: `任务：${task.reason}，我方收红破之`,
        };
      }
      return {
        score: TASK_SCORE.BREAK_OTHER_WIN_HEART,
        reason: `任务：${task.reason}，其他家收红也可破之`,
      };
    }

    case 'BREAK_OPP_SLAM': {
      if (facts.leading) {
        /*
         * The slam target already owns every heart, so it cannot win a heart
         * lead; hearts are safe to throw in. Pig/sheep/transformer are exactly
         * the missing key cards the target needs, so leading one is only safe
         * when the target is publicly void in that suit (it cannot win the
         * trick and capture the card). In 1_2_6 T9 North held ♣10 while West
         * held ♣A and had full-red + pig + sheep; the old "lead a key card"
         * bonus donated the transformer for a slam instead of shedding a safe
         * small non-key card first.
         */
        if (cardIsHeart) {
          return {
            score: TASK_SCORE.BREAK_LEAD_KEY,
            reason: `任务：${task.reason}，目标已无红桃，领红桃安全脱手`,
          };
        }
        if (cardIsPig || cardIsSheep || cardIsTransformer) {
          if (shownVoidIn(context, task.target, cardSuit(card))) {
            return {
              score: TASK_SCORE.BREAK_LEAD_KEY,
              reason: `任务：${task.reason}，目标已缺${cardSuit(card)}，领关键牌不会被其收走`,
            };
          }
          return {
            score: TASK_SCORE.BREAK_LEAD_KEY_RISK,
            reason: `任务：${task.reason}，不能把关键牌${cardLabel(card)}领给满贯目标收走`,
            critical: true,
          };
        }
        if (!isScoringCard(card) && cardRank(card) <= 10) {
          return {
            score: TASK_SCORE.BREAK_LEAD_SAFE,
            reason: `任务：${task.reason}，先领安全小牌脱手，保留大牌控制`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null) return { score: 0, reason: null };
      const keyInTrickNow = facts.trickHasHeart || keyInTrick;
      if (!keyInTrickNow) return { score: 0, reason: null };
      if (facts.winner === task.target) {
        return {
          score: TASK_SCORE.BREAK_TARGET_KEEPS_KEY,
          reason: `任务：${task.reason}，不能让${task.target}继续收关键牌`,
        };
      }
      if (facts.ourTeamWins) {
        return {
          score: TASK_SCORE.BREAK_WIN_KEY,
          reason: `任务：${task.reason}，我方收关键牌破之`,
        };
      }
      return {
        score: TASK_SCORE.BREAK_OTHER_WIN_KEY,
        reason: `任务：${task.reason}，其他家收关键牌也可破之`,
      };
    }

    case 'OWN_FULL_RED': {
      if (facts.leading) {
        if (cardIsHeart) {
          /*
           * P-14 全红收尾：手里掌握顶张时先兑现，别领小红桃。领♥3/♥6
           * 会被对手用♥8/♥J 白拿一墩，全红当场断掉；正确是拔♥A/♥K 把
           * 对手红桃全部逼出，再收剩下的中小红桃。对手已公开缺♥时先
           * 不清门（留给旁门垫猪风险另判）。
           */
          const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
          const opponentVoidInHearts = plan.opponents.some(
            (opponent) => shownVoidIn(context, opponent, '♥'),
          );
          if (
            cardRank(card) >= 13 &&
            isHighestRemaining(card, context.hand, knownPlayed)
          ) {
            if (!opponentVoidInHearts) {
              return {
                score: TASK_SCORE.OWN_CASH_HEART,
                reason: `任务：${task.reason}，先兑现${cardLabel(card)}逼出对手红桃，再收全红`,
              };
            }
            return {
              score: TASK_SCORE.OWN_LEAD_HEART,
              reason: `任务：${task.reason}，连续领红桃推进`,
            };
          }
          /*
           * Small-card finish. If only two or three hearts remain, the full red
           * is decided by whether the led heart can beat every unseen heart
           * outside our hand. In 2_3_3 trick 4 North held ♥7/♥3 with only ♥4
           * outside: leading ♥3 lost the trick (and the full red) to ♥4, while
           * ♥7 could not be beaten. A bare "continue hearts" score gave both
           * cards the same value, leaving the loss to unrelated sell routes.
           */
          if (isHighestRemaining(card, context.hand, knownPlayed)) {
            return {
              score: TASK_SCORE.OWN_SAFE_LEAD_HEART,
              reason: `任务：${task.reason}，领${cardLabel(card)}安全收下本墩，剩余未现红桃都压不过`,
            };
          }
          return {
            score: TASK_SCORE.OWN_LOSE_HEART,
            reason: `任务：${task.reason}，领${cardLabel(card)}会被更高的未现红桃压过，会断送全红`,
          };
        }
        return { score: 0, reason: null };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      /*
       * 亮红收全红的“中间张探路”。亮红者持♥K/♥A/♥10 时，面对一张低于
       * ♥10 的领出，应先出♥10 而不是♥K。♥10 能压住当前最大红桃，先用
       * 它试探：
       *   - 西家不盖 → 北家赢下，手里还剩♥A/♥K，直接拔两张收全红；
       *   - 西家盖过（♥J/♥Q）→ 西家收走红桃负分，北家保留♥A/♥K 可随时垫掉，
       *     此后一墩红桃都不吃。
       * 关键是把“可能被对手反超”从“红桃被敌方收走(−130)”纠正为可接受的
       * 探路分支；否则投影会逼北家先用♥K“确保”这墩，下一墩♥10 再被♥J 抓走。
       */
      const leadSuit = facts.leadSuit;
      const bestRankBefore = leadSuit === null
        ? null
        : Math.max(
          ...context.currentTrick
            .filter((play) => cardSuit(play.card) === leadSuit)
            .map((play) => cardRank(play.card)),
        );
      const beatsCurrentHeart =
        leadSuit === '♥' &&
        cardIsHeart &&
        (bestRankBefore === null || cardRank(card) > bestRankBefore);
      if (beatsCurrentHeart && cardRank(card) >= 10 && cardRank(card) <= 12) {
        return {
          score: TASK_SCORE.OWN_PROBE_HEART,
          reason: `任务：${task.reason}，用${cardLabel(card)}探路：对手不盖就继续拔A/K收全红，盖过则保留A/K安全脱手`,
        };
      }
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.OWN_WIN_HEART,
          reason: `任务：${task.reason}，自己收下这墩红桃`,
        };
      }
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.OWN_PARTNER_WIN_HEART,
          reason: `任务：${task.reason}，同伴收红会破坏自己的全红`,
        };
      }
      return {
        score: TASK_SCORE.OWN_LOSE_HEART,
        reason: `任务：${task.reason}，红桃被敌方收走`,
      };
    }

    case 'OWN_SLAM': {
      if (facts.leading) {
        if (cardIsHeart || cardIsPig || cardIsSheep || cardIsTransformer) {
          return {
            score: TASK_SCORE.OWN_SLAM_LEAD_KEY,
            reason: `任务：${task.reason}，推进关键牌收齐`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null || (!facts.trickHasHeart && !keyInTrick)) {
        return { score: 0, reason: null };
      }
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.OWN_SLAM_WIN_KEY,
          reason: `任务：${task.reason}，自己收下关键牌`,
        };
      }
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.OWN_SLAM_PARTNER_KEY,
          reason: `任务：${task.reason}，同伴收关键牌影响自己满贯`,
        };
      }
      return {
        score: TASK_SCORE.OWN_SLAM_LOSE_KEY,
        reason: `任务：${task.reason}，关键牌被敌方收走`,
      };
    }

    case 'HELP_PARTNER_FULL_RED': {
      if (facts.leading) {
        if (cardIsHeart) {
          return {
            score: TASK_SCORE.HELP_LEAD_HEART,
            reason: `任务：${task.reason}，领红桃给同伴创造收红机会`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null) return { score: 0, reason: null };
      /*
       * 同伴此刻已经赢着这一墩红桃。公开信息投影仍会给后手敌方一些反超
       * 概率，但我们跟出的低红桃并不能改变这个概率；把低红桃当作“送给
       * 其他两家”会逼 AI 用更大的红桃盖过同伴，直接断掉仍在进行的全红。
       * 只有真正大过同伴当前赢牌的红桃才算“盖过”，其余跟牌一律视为让
       * 同伴继续收红，把高红桃留到同伴能用更大牌接走的时候。
       */
      const partnerWinningHeart =
        facts.leadSuit === '♥' &&
        facts.trickHasHeart &&
        facts.existingWinner !== null &&
        facts.existingWinner !== seat &&
        isTeammate(seat, facts.existingWinner);
      if (partnerWinningHeart && cardIsHeart) {
        const partnerWinningRank = Math.max(
          ...context.currentTrick
            .filter((play) => cardSuit(play.card) === '♥')
            .map((play) => cardRank(play.card)),
        );
        if (cardRank(card) > partnerWinningRank) {
          return {
            score: TASK_SCORE.HELP_OVERTAKE_HEART,
            reason: `任务：${task.reason}，不能盖过同伴的红桃`,
          };
        }
        const highestHeart = Math.max(
          ...context.hand
            .filter((held) => cardSuit(held) === '♥')
            .map((held) => cardRank(held)),
        );
        const feedHigh = cardRank(card) === highestHeart;
        return {
          score: TASK_SCORE.HELP_WIN_HEART +
            (feedHigh ? TASK_SCORE.HELP_FEED_HIGH_HEART : 0),
          reason: feedHigh
            ? `任务：${task.reason}，把最高红桃${cardLabel(card)}喂给同伴`
            : `任务：${task.reason}，让同伴收红`,
        };
      }
      if (facts.winner === partner) {
        if (cardIsHeart) {
          const highestHeart = Math.max(
            ...context.hand
              .filter((held) => cardSuit(held) === '♥')
              .map((held) => cardRank(held)),
          );
          const feedHigh = cardRank(card) === highestHeart;
          return {
            score: TASK_SCORE.HELP_WIN_HEART +
              (feedHigh ? TASK_SCORE.HELP_FEED_HIGH_HEART : 0),
            reason: feedHigh
              ? `任务：${task.reason}，把最高红桃${cardLabel(card)}喂给同伴`
              : `任务：${task.reason}，让同伴收红`,
          };
        }
        return facts.trickHasHeart
          ? {
            score: TASK_SCORE.HELP_WIN_HEART,
            reason: `任务：${task.reason}，让同伴收红`,
          }
          : { score: 0, reason: null };
      }
      if (!facts.trickHasHeart) return { score: 0, reason: null };
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.HELP_OVERTAKE_HEART,
          reason: `任务：${task.reason}，不能盖过同伴的红桃`,
        };
      }
      return {
        score: TASK_SCORE.HELP_OPPONENT_TAKES_HEART,
        reason: `任务：${task.reason}，不能把红桃送给其他两家`,
      };
    }

    case 'HELP_PARTNER_SLAM': {
      if (facts.leading) {
        if (cardIsHeart || cardIsPig || cardIsSheep || cardIsTransformer) {
          return {
            score: TASK_SCORE.HELP_LEAD_HEART,
            reason: `任务：${task.reason}，领关键牌配合同伴满贯`,
          };
        }
        return { score: 0, reason: null };
      }
      if (facts.winner === null || (!facts.trickHasHeart && !keyInTrick)) {
        return { score: 0, reason: null };
      }
      if (facts.winner === partner) {
        return {
          score: TASK_SCORE.HELP_WIN_KEY,
          reason: `任务：${task.reason}，让同伴收关键牌`,
        };
      }
      if (facts.winner === seat) {
        return {
          score: TASK_SCORE.HELP_OVERTAKE_KEY,
          reason: `任务：${task.reason}，不能盖过同伴的关键牌`,
        };
      }
      return {
        score: TASK_SCORE.HELP_OPPONENT_TAKES_KEY,
        reason: `任务：${task.reason}，关键牌不能送给敌方`,
      };
    }

    case 'SELL_OWN_HEART_A':
    case 'SELL_OWN_SHEEP':
    case 'SELL_OWN_TRANSFORMER': {
      const goodCard = task.kind === 'SELL_OWN_HEART_A'
        ? HEART_A
        : task.kind === 'SELL_OWN_SHEEP'
          ? SHEEP
          : TRANSFORMER;
      const lit = new Set(context.litCards);
      if (!lit.has(goodCard) || !context.hand.includes(goodCard)) {
        return { score: 0, reason: null };
      }
      const negativeGood = goodCard === HEART_A;
      const litSheep = goodCard === SHEEP;
      const firstSellTask = plan.tasks.find((active) => isOwnSellTaskKind(active.kind));
      const isFirstSellTask = firstSellTask?.id === task.id;
      if (facts.leading) {
        if (negativeGood && card === goodCard) {
          return {
            score: TASK_SCORE.SELL_LEAD_GOOD,
            reason: `任务：${task.reason}，不主动领出自己的负货`,
          };
        }
        if (isFirstSellTask) {
          const lengths = (['♠', '♥', '♦', '♣'] as const)
            .map((suit) => [suit, suitLength(context.hand, suit)] as const)
            .filter(([, length]) => length > 0);
          const shortest = Math.min(...lengths.map(([, length]) => length));
          const suit = cardSuit(card);
          const goodSuits = new Set<Suit>();
          if (plan.tasks.some((active) => active.kind === 'SELL_OWN_HEART_A')) goodSuits.add('♥');
          if (plan.tasks.some((active) => active.kind === 'SELL_OWN_SHEEP')) goodSuits.add('♦');
          if (plan.tasks.some((active) => active.kind === 'SELL_OWN_TRANSFORMER')) goodSuits.add('♣');
          if (lit.has(PIG) && context.hand.includes(PIG)) goodSuits.add('♠');
          if (
            suitLength(context.hand, suit) <= 2 &&
            suitLength(context.hand, suit) === shortest &&
            !goodSuits.has(suit)
          ) {
            return {
              score: TASK_SCORE.SELL_SHORT_VOID,
              reason: `任务：${task.reason}，先打最短套制造缺门`,
            };
          }
        }
        if (litSheep && cardIsSheep) {
          const partnerAceSignal = partnerShowedDiamondAce(context, plan);
          if (partnerAceSignal) {
            return {
              score: TASK_SCORE.SHEEP_SIGNAL_LEAD,
              reason: `任务：${task.reason}，同伴首圈小方片示♦A，领♦J让同伴♦A收羊（呆傻牵羊）`,
              critical: true,
            };
          }
          if (isHighestRemaining(SHEEP, context.hand, knownPlayedSet(context.playedCards ?? [], context.capturedCards))) {
            return {
              score: TASK_SCORE.SECURE_SHEEP,
              reason: `任务：${task.reason}，羊已是最大剩余方块，直接收下`,
            };
          }
        }
        return { score: 0, reason: null };
      }

      if (!facts.followingSuit && negativeGood && card === goodCard) {
        if (facts.winner !== null && plan.opponents.includes(facts.winner)) {
          return {
            score: TASK_SCORE.SELL_DUMP_OPPONENT,
            reason: `任务：${task.reason}，把${cardLabel(card)}垫给敌方`,
          };
        }
        if (facts.winner === partner) {
          return {
            score: TASK_SCORE.SELL_PARTNER_CAPTURE,
            reason: `任务：${task.reason}，负货垫给同伴仍需谨慎`,
          };
        }
        if (facts.winner === seat) {
          return {
            score: TASK_SCORE.SELL_SELF_CAPTURE,
            reason: `任务：${task.reason}，不能自己收下自己的负货`,
          };
        }
      }
      if (facts.trickHasSheep && litSheep && facts.winner !== null) {
        return facts.ourTeamWins
          ? {
            score: TASK_SCORE.SECURE_SHEEP,
            reason: `任务：${task.reason}，我方收下亮羊`,
          }
          : {
            score: -TASK_SCORE.SECURE_SHEEP,
            reason: `任务：${task.reason}，亮羊被敌方收走`,
          };
      }
      return { score: 0, reason: null };
    }

    case 'HELP_PARTNER_SELL': {
      /*
       * A full-red / slam route owns every heart. Letting a "lead the partner's
       * void suit so they can shed their lit pig" bonus override it is fatal:
       * the low heart loses the trick, an opponent captures the heart, and the
       * all-red (200/400) is gone for one pig. Finish the hearts first; the pig
       * can be sold with the remaining tricks.
       */
      if (heartCollecting) return { score: 0, reason: null };
      const partnerGoods = [...partnerLitNegative(plan), ...(partnerLitSheep(plan) ? [SHEEP] : [])];
      if (partnerGoods.length === 0) return { score: 0, reason: null };
      const partnerGoodInTrick = facts.candidateTrick.some((play) => partnerGoods.includes(play.card));
      const shedRoute = findSheepShedRoute(context, plan, card, facts);
      const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
      const canWinSecurely =
        facts.finalPlayer || isHighestRemaining(card, context.hand, knownPlayed);
      if (facts.leading) {
        /*
         * Partner has a public void and still owns a lit pig/♥A. Lead the
         * lowest card in that void suit so an opponent wins the trick and the
         * partner can shed the negative card onto it. This is the return half
         * of the clear-short-suit route: North empties ♣/♦, South sees the void
         * and leads a small card back instead of continuing its own long suit.
         */
        const partnerNegativeGoods = partnerLitNegative(plan);
        const suit = cardSuit(card);
        if (
          partnerNegativeGoods.length > 0 &&
          partnerPubliclyVoidOrEmptied(context, partner, suit) &&
          canUnseenCardBeat(card, context, knownPlayed)
        ) {
          const suitRanks = context.hand
            .filter((held) => cardSuit(held) === suit)
            .map((held) => cardRank(held));
          const lowestRank = Math.min(...suitRanks);
          const rankBonus = cardRank(card) === lowestRank
            ? TASK_SCORE.PARTNER_VOID_SELL_SHORT_STEP
            : -TASK_SCORE.PARTNER_VOID_SELL_SHORT_STEP;
          return {
            score: TASK_SCORE.PARTNER_VOID_SELL_LEAD + rankBonus,
            reason: `任务：${task.reason}，领${suit}小牌给${partner}缺门垫${partnerNegativeGoods.includes(PIG) ? '猪' : '♥A'}`,
            /*
             * Keep the route at full weight. Opening and middle-card biases
             * otherwise prefer a higher card, which may let the leader win the
             * trick and take back the very pig it is trying to sell.
             */
            critical: true,
          };
        }

        const leadStatus = sheepShedStatusForLead(context, plan, card, context.hand, knownPlayed);
        if (leadStatus !== null) {
          return {
            score: TASK_SCORE.SHEEP_ROUTE_LEAD,
            reason: `任务：${task.reason}，领${cardLabel(card)}让${partner}垫亮羊`,
          };
        }
        if (partnerLitSheep(plan) && cardSuit(card) === '♦') {
          if (isHighestRemaining(card, context.hand, knownPlayed)) {
            return {
              score: TASK_SCORE.HELP_PARTNER_SELL,
              reason: `任务：${task.reason}，领方块配合同伴收羊`,
            };
          }
          return {
            score: TASK_SCORE.SHEEP_UNSAFE_DIAMOND_LEAD,
            reason: `任务：${task.reason}，方块仍有更大牌，领出会把羊送给敌方`,
          };
        }
        return { score: 0, reason: null };
      }
      /*
       * Endgame sheep-capture preservation. Partner still owns the lit sheep
       * and can shed it on the led suit (partner is publicly void there, or the
       * suit is the sheep suit). The current trick is already lost to an
       * opponent, so spending the boss card here only removes our future
       * chance to win the trick that carries the sheep. Play the lowest card
       * of that suit and keep the higher one.
       */
      if (
        partnerLitSheep(plan) &&
        !facts.trickHasSheep &&
        facts.winner !== null &&
        facts.winner !== seat &&
        !isTeammate(seat, facts.winner) &&
        facts.leadSuit !== null &&
        cardSuit(card) === facts.leadSuit &&
        (facts.leadSuit === '♦' || shownVoidIn(context, partner, facts.leadSuit))
      ) {
        const suitRanks = context.hand
          .filter((held) => cardSuit(held) === facts.leadSuit)
          .map((held) => cardRank(held));
        if (suitRanks.length >= 2) {
          const lowestRank = Math.min(...suitRanks);
          const isLowest = cardRank(card) === lowestRank;
          return {
            score: isLowest
              ? TASK_SCORE.PARTNER_SHEEP_PRESERVE_LOW
              : -TASK_SCORE.PARTNER_SHEEP_PRESERVE_LOW,
            reason: isLowest
              ? `任务：${task.reason}，本墩已失，先垫${facts.leadSuit}最小牌，保留大牌后续擒羊`
              : `任务：${task.reason}，本墩已失，不消耗${facts.leadSuit}大牌，保留后续擒羊`,
            critical: true,
          };
        }
      }

      if (partnerGoodInTrick && facts.winner !== null) {
        if (facts.winner === partner) {
          return {
            score: TASK_SCORE.HELP_PARTNER_SELL,
            reason: `任务：${task.reason}，让同伴收下自己的货`,
          };
        }
        if (facts.winner === seat) {
          if (partnerGoods.includes(SHEEP)) {
            if (!canWinSecurely) return { score: 0, reason: null };
            const transformerBonus = transformerHolderIsSelf(context, plan)
              ? TASK_SCORE.SHEEP_TRANSFORMER_BONUS
              : 0;
            return {
              score: TASK_SCORE.SHEEP_SELF_CAPTURE + transformerBonus,
              reason: `任务：${task.reason}，我方直接收下亮羊${transformerBonus > 0 ? '，变压器加倍' : ''}`,
            };
          }
          return {
            score: TASK_SCORE.HELP_PARTNER_CAPTURE,
            reason: `任务：${task.reason}，不能抢收同伴的货`,
          };
        }
      }
      if (facts.takesPartnerLead) {
        const sheepInTrick = facts.candidateTrick.some((play) => play.card === SHEEP);
        /*
         * If partner is already winning and the sheep is not in this trick,
         * overtaking only consumes a control. Partner can keep the lead and
         * absorb the pig, which also keeps our transformer pile positive: a
         * later lit-sheep capture is then doubled without pig points cancelling
         * it. Execute the shed route later instead of spending the control now.
         * Only overtake when the route is needed immediately (the sheep is in
         * this trick), or when the lead must be taken from an opponent.
         */
        const mustOvertakeNow = sheepInTrick;
        if (shedRoute !== null && canWinSecurely && mustOvertakeNow) {
          return {
            score: TASK_SCORE.SHEEP_ROUTE_OVERTAKE,
            reason: `任务：${task.reason}，盖过同伴取得领牌权，下一手领${cardLabel(shedRoute.card)}送羊`,
          };
        }
        return {
          score: TASK_SCORE.HELP_PARTNER_OVERTAKE,
          reason: `任务：${task.reason}，同伴当前赢墩，让墩保留控制`,
        };
      }
      const opponentCurrentlyWinning =
        facts.existingWinner !== null && !isTeammate(seat, facts.existingWinner);
      if (opponentCurrentlyWinning && facts.winner === seat && shedRoute !== null && canWinSecurely) {
        return {
          score: TASK_SCORE.SHEEP_ROUTE_OVERTAKE,
          reason: `任务：${task.reason}，抢到领牌权，下一手领${cardLabel(shedRoute.card)}送羊`,
        };
      }
      return { score: 0, reason: null };
    }

    case 'CLEAR_PIG_EXIT': {
      const exit = clearPigExitStatus(context);
      if (!exit.active) return { score: 0, reason: null };
      const suit = cardSuit(card);
      const isMinor = suit === '♣' || suit === '♦';
      const suitCards = context.hand.filter((held) => cardSuit(held) === suit);
      const isShortMinor = isMinor && suitCards.length > 0 && suitCards.length <= 2;

      if (facts.leading) {
        if (suit === '♠') {
          return cardIsPig
            ? {
              score: TASK_SCORE.CLEAR_PROTECT_PARTNER,
              reason: `任务：${task.reason}，先清短套，不主动领猪`,
            }
            : { score: 0, reason: null };
        }
        if (suit === '♥') {
          return cardRank(card) >= 11
            ? {
              score: TASK_SCORE.CLEAR_PROTECT_PARTNER,
              reason: `任务：${task.reason}，先清短套，不领大红桃`,
            }
            : { score: 0, reason: null };
        }
        if (isShortMinor) {
          if (cardRank(card) >= 13) {
            const shorterBonus =
              (2 - suitCards.length) * TASK_SCORE.CLEAR_CONTROL_LEAD_SHORTER_STEP;
            return {
              score: TASK_SCORE.CLEAR_CONTROL_LEAD + shorterBonus,
              reason: `任务：${task.reason}，兑现${cardLabel(card)}清空${suit}短套`,
            };
          }
          return {
            score: TASK_SCORE.CLEAR_SHORT_EXIT,
            reason: `任务：${task.reason}，打出${suit}最后短套张制造缺门`,
          };
        }
        return { score: 0, reason: null };
      }

      if (facts.winner === null) return { score: 0, reason: null };
      const opponentWillWin = plan.opponents.includes(facts.winner);
      if (!facts.followingSuit && opponentWillWin) {
        if (cardIsPig) {
          return {
            score: TASK_SCORE.CLEAR_DUMP_PIG_OPPONENT,
            reason: `任务：${task.reason}，缺门时直接把猪垫给敌方`,
          };
        }
        if (cardIsHeart && cardRank(card) >= 10) {
          return {
            score: TASK_SCORE.CLEAR_DUMP_HEART_OPPONENT,
            reason: `任务：${task.reason}，缺门时把大红桃送给敌方`,
          };
        }
      }
      if (!facts.followingSuit && !opponentWillWin) {
        if (cardIsPig) {
          return {
            score: TASK_SCORE.CLEAR_PROTECT_PARTNER,
            reason: `任务：${task.reason}，不能把猪垫给同伴`,
          };
        }
        if (cardIsHeart && cardRank(card) >= 10) {
          return {
            score: TASK_SCORE.CLEAR_PROTECT_PARTNER / 2,
            reason: `任务：${task.reason}，避免把大红桃送给同伴`,
          };
        }
      }
      if (
        facts.followingSuit &&
        isMinor &&
        suitCards.length <= 2 &&
        cardRank(card) >= 13 &&
        facts.winner === seat &&
        facts.raw >= 0
      ) {
        return {
          score: TASK_SCORE.CLEAR_FOLLOW_CONTROL_WIN,
          reason: `任务：${task.reason}，用${cardLabel(card)}赢墩继续清短套`,
        };
      }
      return { score: 0, reason: null };
    }

    case 'PUSH_PIG_TO_OPPONENT': {
      const forcedCapture = forcedPigSelfCaptureLead(context, plan, task, card, knownPlayed);
      if (forcedCapture.forced) {
        return {
          score: TASK_SCORE.PUSH_PIG_FORCE_CAPTURE +
            TASK_SCORE.PUSH_PIG_FORCE_SHORT_STEP * (cardRank(PIG) - cardRank(card)),
          reason: `任务：${task.reason}，领${cardLabel(card)}逼${task.target}家♠Q自收${forcedCapture.stuck ? '窝猪（-400）' : '猪（-200）'}`,
          critical: true,
        };
      }
      if (cardIsPig) {
        if (facts.leading) {
          const higherSpades = context.hand.filter(
            (held) => cardSuit(held) === '♠' && cardRank(held) > cardRank(PIG),
          ).length;
          return {
            score: higherSpades === 0
              ? TASK_SCORE.PUSH_PIG_LEAD
              : TASK_SCORE.PUSH_PIG_LEAD_RISK,
            reason: `任务：${task.reason}，猪是否可安全投入`,
          };
        }
        if (!facts.followingSuit && facts.winner !== null) {
          return plan.opponents.includes(facts.winner)
            ? {
              score: TASK_SCORE.PUSH_PIG_SUCCESS,
              reason: `任务：${task.reason}，把猪垫给敌方`,
            }
            : {
              score: TASK_SCORE.PUSH_PIG_FAIL,
              reason: `任务：${task.reason}，猪落到己方`,
            };
        }
      }
      if (facts.trickHasPig && facts.winner !== null) {
        return plan.opponents.includes(facts.winner)
          ? {
            score: TASK_SCORE.PUSH_PIG_SUCCESS,
            reason: `任务：${task.reason}，敌方收猪`,
          }
          : {
            score: TASK_SCORE.PUSH_PIG_FAIL,
            reason: `任务：${task.reason}，猪被己方收下`,
          };
      }
      return { score: 0, reason: null };
    }

    case 'CAPTURE_OPP_SHEEP': {
      if (facts.trickHasSheep && facts.winner !== null) {
        if (facts.ourTeamWins) {
          return {
            score: TASK_SCORE.CAPTURE_SHEEP_SUCCESS,
            reason: `任务：${task.reason}，我方收下羊`,
          };
        }
        if (facts.opponentWins) {
          return {
            score: TASK_SCORE.CAPTURE_SHEEP_FAIL,
            reason: `任务：${task.reason}，羊被敌方收走`,
          };
        }
      }
      if (facts.leading && cardIsSheep) {
        const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
        if (isHighestRemaining(SHEEP, context.hand, knownPlayed)) {
          return {
            score: TASK_SCORE.CAPTURE_SHEEP_SUCCESS,
            reason: `任务：${task.reason}，羊已是最大剩余方块`,
          };
        }
      }
      return { score: 0, reason: null };
    }

    case 'AVOID_PIG': {
      if (plan.tasks.some((active) => active.kind === 'OWN_SLAM')) {
        return { score: 0, reason: null };
      }
      if (cardIsPig && facts.leading) {
        if (plan.keyCards.sheepDominatesUnlitPig) {
          const net = plan.keyCards.sheepPigJointNetValue;
          return {
            score: TASK_SCORE.AVOID_PIG_SHEEP_LEAD,
            reason: `任务：${task.reason}，亮羊价值高于未亮猪，可用猪领羊（同墩净价值${net >= 0 ? '+' : ''}${net}）`,
          };
        }
        return {
          score: TASK_SCORE.AVOID_PIG_LEAD,
          reason: `任务：${task.reason}，不主动领猪`,
        };
      }
      /*
       * Endplay avoidance: when we are last on a heart trick and still hold a
       * top heart, cashing it now removes the card that can later be forced to
       * win partner's pig discard. If we duck with a low heart and keep ♥A,
       * a later heart trick can force ♥A to win exactly when partner sheds the
       * lit ♠Q onto it. Do not apply while either side is collecting all red,
       * or when the trick itself contains a key card we would capture.
       *
       * Only the partner's lit pig creates this endplay. Any lit pig is not
       * enough: if an opponent lit ♠Q, cashing ♥A here just wins a doubled
       * heart trick and hands us a large negative pile while a teammate is
       * already winning with a lower heart. In 1_1_1 trick 2 North held
       * ♥A/8/7/5 and South was winning with ♥6; the opponent (East) had lit
       * the pig, yet the old `litCards.includes(PIG)` check cashed ♥A.
       */
      if (
        plan.pigOwner === null &&
        plan.lightsBySeat[partner].includes(PIG) &&
        !context.hand.includes(PIG) &&
        !heartCollecting &&
        !partnerCollectingHearts &&
        facts.finalPlayer &&
        !facts.leading &&
        facts.followingSuit &&
        facts.leadSuit === '♥' &&
        cardIsHeart &&
        cardRank(card) >= 13 &&
        facts.winner === seat &&
        !facts.trickHasPig &&
        !facts.trickHasTransformer
      ) {
        return {
          score: TASK_SCORE.AVOID_PIG_CASH_HIGH_HEART,
          reason: `任务：${task.reason}，兑现${cardLabel(card)}避免末家被逼收猪`,
        };
      }
      if (!facts.trickHasPig || facts.winner === null) return { score: 0, reason: null };

      /*
       * `facts.winner` is only the single most-likely final winner. Scoring the
       * pig purely off it treats a 54% opponent win as if it were certain and
       * ignores the 46% branch where our own side wins and self-captures the
       * lit pig (窝猪). Use the full public-information distribution instead:
       * an opponent win is worth AVOID_PIG_SAFE, an own-side win costs
       * AVOID_PIG_CAPTURE, and the bias is their probability-weighted sum.
       */
      const ownWinProbability = Math.max(0, Math.min(1, facts.ourTeamWinProbability));

      /*
       * The lit sheep (+200) dominates the unlit pig (-100). If both land in
       * this trick, winning it nets +100 for our team instead of the generic
       * "-240 self-capture" loss. Compare the actual joint key-card net value
       * so the pig can be used as the card that brings the sheep home.
       */
      if (facts.trickHasSheep && plan.keyCards.sheepDominatesUnlitPig) {
        const net = plan.keyCards.sheepPigJointNetValue;
        const expectedNet = Math.round((2 * ownWinProbability - 1) * TASK_SCORE.AVOID_PIG_SHEEP_JOINT);
        return {
          score: expectedNet,
          reason: `任务：${task.reason}，亮羊与未亮猪同墩按净价值计分（羊+200、猪-100，净${net >= 0 ? '+' : ''}${net}，己方收墩概率${Math.round(ownWinProbability * 100)}%）`,
        };
      }
      const opponentWinProbability = 1 - ownWinProbability;

      /*
       * Clean pig dump: we are void in the led suit, the opponent is projected
       * to win, and the public information leaves almost no own-side capture
       * risk. Keep the explicit "缺门垫猪" route (and its reason string) that
       * the existing tests rely on.
       */
      if (
        cardIsPig &&
        !facts.followingSuit &&
        plan.opponents.includes(facts.winner) &&
        ownWinProbability <= 0.15
      ) {
        return {
          score: TASK_SCORE.AVOID_PIG_DUMP,
          reason: `任务：${task.reason}，缺门时把猪垫给敌方`,
        };
      }

      /*
       * 猪是手里**最后一张黑桃**（例如残局持 ♥K/♠Q/♥9）。
       *
       * 这时“留着猪等更好的卖猪时机”是假的：下一墩只要有人领一张小于♠Q 的黑桃，
       * 你就必须跟♠Q 并赢下那墩、自己收猪（对手正好会这么打）。也就是说，留着的
       * 期望不是“也许能躲掉”，而是“大概率下一墩自己吃 −100/−200”。既然本墩的收墩
       * 方是敌方（缺门垫牌，收墩方多半是领出的对手），现在垫掉至少在敌方赢时白赚
       * 一个猪分，比继续持有严格更好；而它的分值也高于任何红桃（♥K 只有 −40）。
       */
      if (
        cardIsPig &&
        !facts.followingSuit &&
        suitLength(context.hand, '♠') === 1 &&
        plan.opponents.includes(facts.winner)
      ) {
        return {
          score: TASK_SCORE.AVOID_PIG_LAST_SPADE_DUMP,
          reason: `任务：${task.reason}，♠Q已是唯一黑桃，留着必被拱下来，趁缺门先垫给敌方`,
          critical: true,
        };
      }

      const score =
        opponentWinProbability * TASK_SCORE.AVOID_PIG_SAFE +
        ownWinProbability * TASK_SCORE.AVOID_PIG_CAPTURE;
      const risk = `${Math.round(ownWinProbability * 100)}%`;
      const consequence = selfStuckPigRisk(context, plan) ? '（窝猪-400）' : '';
      if (ownWinProbability > 0.5) {
        return {
          score,
          reason: `任务：${task.reason}，己方收猪风险${risk}${consequence}`,
        };
      }
      if (ownWinProbability > 0.15) {
        return {
          score,
          reason: `任务：${task.reason}，猪有${risk}概率仍归己方${consequence}`,
        };
      }
      return {
        score,
        reason: `任务：${task.reason}，猪由敌方收下`,
      };
    }

    case 'AVOID_HEARTS': {
      if (heartCollecting) return { score: 0, reason: null };
      /*
       * Feeding hearts to a partner who is actively collecting all red is the
       * goal, not a negative-point mistake. Without this guard the generic
       * "our team wins, avoid hearts" penalty grows with the fed card's rank
       * and makes the AI keep ♥Q/K while feeding a harmless ♥8.
       */
      if (partnerCollectingHearts && cardIsHeart && facts.winner === partner) {
        return { score: 0, reason: null };
      }
      if (facts.firstHeartCover) return { score: 0, reason: null };
      if (shedHighHeartToPartner) {
        return {
          score: TASK_SCORE.PARTNER_BOSS_SHED_HIGH_HEART,
          reason: `任务：${task.reason}，P-60 短红弃大：同伴领必得张邀垫，先卸${cardLabel(card)}，避免以后被迫收红`,
        };
      }
      if (facts.leading) {
        if (cardIsHeart && cardRank(card) >= 11 && !breakingHearts) {
          return {
            score: TASK_SCORE.AVOID_HEART_LEAD_HIGH,
            reason: `任务：${task.reason}，不主动领大红桃`,
          };
        }
        if (
          !cardIsHeart &&
          !heartCollecting &&
          !breakingHearts &&
          sureWinnerCollectsHeartDiscards(
            context,
            card,
            knownPlayedSet(context.playedCards ?? [], context.capturedCards),
          )
        ) {
          return {
            score: TASK_SCORE.AVOID_HEART_SURE_WIN_CAPTURE,
            reason: `任务：${task.reason}，领${cardLabel(card)}是必得墩，会收走其他家被迫垫出的红桃`,
          };
        }
        return { score: 0, reason: null };
      }
      /*
       * Deal 1_4_3 trick 3: partner led ♦7, we are void, and West (who still
       * acts after us) can overtake. Throwing ♥5 now is only a small negative
       * dump if West wins, but it permanently removes a heart from a possible
       * partner full-red. With no urgent burden there is no reason to commit
       * the heart before partner's card has actually held; wait for a later
       * trick where we either know partner wins or the all-red is dead.
       *
       * “红桃未出时不随便垫♥”只在同伴全红路线尚未被公开信息判死/判不可信时
       * 成立。同伴全红已不可能（或已不可信）时仍机械保留红桃，会错过把红桃
       * 负分垫给敌方赢墩的机会（1_1_1 T5：南家已收羊+变压器但0张红桃，北家
       * 持♥A/K/7/5）。推演内部保留旧行为，避免低样本 rollout 改变既有牌序
       * 平局；真实决策按可信度前提执行。
       */
      const partnerFullRedPossible =
        !applyPartnerFullRedGate ||
        (plan.partnerFullRed.status === 'ACTIVE' &&
          !plan.partnerFullRed.notCredible);
      if (
        partnerFullRedPossible &&
        cardIsHeart &&
        !facts.followingSuit &&
        facts.existingWinner !== null &&
        isTeammate(seat, facts.existingWinner) &&
        !facts.finalPlayer
      ) {
        return {
          score: TASK_SCORE.PRESERVE_HEART_FOR_PARTNER_WAIT,
          reason: `任务：${task.reason}，同伴领出且后手仍可能被压，先留${cardLabel(card)}，不提前送红`,
        };
      }
      if (!facts.trickHasHeart || facts.winner === null) return { score: 0, reason: null };
      /*
       * Only the hearts matter for this task. Using the whole-trick `raw`
       * would count the pig's -200 as if it were a heart bonus, which is what
       * made playing the lit pig look attractive in the first place.
       */
      if (facts.ourTeamWins && !breakingHearts) {
        const penalty = Math.min(TASK_SCORE.AVOID_HEART_MAX, Math.max(0, -facts.heartRaw));
        return penalty > 0
          ? {
            score: -penalty,
            reason: `任务：${task.reason}，己方不收红心负分`,
          }
          : { score: 0, reason: null };
      }
      if (facts.opponentWins) {
        const feed = Math.min(TASK_SCORE.AVOID_HEART_FEED_MAX, Math.max(0, -facts.heartRaw));
        return feed > 0
          ? {
            score: feed,
            reason: `任务：${task.reason}，把红心负分送给敌方`,
          }
          : { score: 0, reason: null };
      }
      return { score: 0, reason: null };
    }

    case 'TRANSFORMER_MANAGEMENT': {
      return transformerBias(context, plan, card, facts);
    }

    case 'DUMP_NEGATIVE': {
      /* P-60 deliberately overrides the generic "do not dump to partner" bias. */
      if (shedHighHeartToPartner) return { score: 0, reason: null };
      if (!facts.leading && !facts.followingSuit && facts.winner !== null) {
        if (plan.opponents.includes(facts.winner) && facts.cardRaw < 0) {
          return {
            score: Math.min(TASK_SCORE.DUMP_NEGATIVE_ENEMY, -facts.cardRaw),
            reason: `任务：${task.reason}，把${cardLabel(card)}送给敌方`,
          };
        }
        if (isTeammate(seat, facts.winner) && facts.cardRaw < 0) {
          return {
            score: TASK_SCORE.DUMP_NEGATIVE_TEAM,
            reason: `任务：${task.reason}，避免把负分送给同伴`,
          };
        }
      }
      if (
        facts.leading &&
        !plan.firstLead &&
        cardIsHeart &&
        cardRank(card) <= 9 &&
        !heartCollecting &&
        !breakingHearts
      ) {
        return {
          score: TASK_SCORE.DUMP_LOW_HEART_LEAD,
          reason: `任务：${task.reason}，领小红桃送负`,
        };
      }
      return { score: 0, reason: null };
    }
  }
}

/**
 * Negative goods still unresolved for `seat`: cards already captured plus
 * cards still in hand, excluding the candidate being scored. Zero hearts are
 * not difficulties because their value stays zero after any multiplier.
 */
function transformerNegativeGoodsInPlay(
  context: PlayDecisionContext,
  seat: Seat,
  exclude?: CardCode,
): boolean {
  return [
    ...context.hand.filter((card) => card !== exclude),
    ...context.capturedCards[seat],
  ].some(
    (card) =>
      card === PIG ||
      (cardSuit(card) === '♥' && cardRank(card) >= 5),
  );
}

/**
 * 收下变压器前，按自己当前手牌结构给未来“得猪/吃红桃负分”定价。
 *
 * 变压器会把收下者的最终堆乘 ×2（未亮）或 ×4（亮变）。`projectedSeatScore`
 * 只看到已捕获牌，看不到自己手里尚未打出的猪与红桃负分；若自己是潜在
 * 收墩方且手里仍有这些负货，每保留一份负分就多承担一份倍率放大风险。
 * 这里按公开可见的自身手牌求和这些未解决负分的绝对值，作为风险暴露下界；
 * 不读取任何别家暗牌。
 */
function transformerOwnNegativeRisk(
  context: PlayDecisionContext,
  seat: Seat,
  exclude: CardCode | undefined,
  lit: ReadonlySet<CardCode>,
  redDoubled: boolean,
): { readonly value: number; readonly cards: readonly CardCode[] } {
  const cards = context.hand.filter((card) => {
    if (card === exclude) return false;
    if (card === PIG) return true;
    return cardSuit(card) === '♥' && cardValue(card, lit, redDoubled) < 0;
  });
  const value = cards.reduce(
    (total, card) => total + Math.max(0, -cardValue(card, lit, redDoubled)),
    0,
  );
  return { value, cards };
}

/** Original club length for self, including clubs already played by self. */
function originalClubCount(
  context: PlayDecisionContext,
  seat: Seat,
): number {
  const playedClubs = observedPlays(context).filter(
    (play) => play.seat === seat && cardSuit(play.card) === '♣',
  ).length;
  return suitLength(context.hand, '♣') + playedClubs;
}

function transformerBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  facts: CandidateFacts,
): { score: number; reason: string | null } {
  const lit = new Set(context.litCards);
  const seat = context.seat;

  /*
   * 亮变自己落硬条件：自己无困难（无猪/负分红桃），且亮变时♣不超过3张。
   * A lit transformer is a ×4 amplifier, so self-capturing it while still
   * holding the pig or negative hearts turns one bad card into four. The
   * second-round self-drop with five clubs is the canonical violation: after
   * one club the hand still has four, so the transformer is not among the last
   * few clubs and cannot be cashed cleanly.
   *
   * Use the current known winner rather than the projected winner here. On the
   * second seat the projection often expects a later opponent to beat ♣10, so
   * checking only `facts.winner` misses the reported self-drop: the card is
   * still currently winning and can be captured if the remaining players
   * cannot beat it. The hard condition is about that capture risk.
   */
  const litTransformer = lit.has(TRANSFORMER);
  const selfLitTransformer = plan.lightsBySeat[seat].includes(TRANSFORMER);
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  /*
   * P-61 领出侧：领亮变时“当前领先”不等于“自己会收下”。只要还有未现的
   * 更大梅花，亮变就可能被别家（尤其是负分敌方）接手。此时若敌方合计仍是
   * 负分，领变就是主动把 ×4 送给负分堆，属于正收益，不能套用自落罚分。
   * 只有在亮变无人能压过时，领出才等价于自收。
   */
  const leadDonatesLitTransformer =
    facts.leading &&
    card === TRANSFORMER &&
    selfLitTransformer &&
    !isHighestRemaining(TRANSFORMER, context.hand, knownPlayed) &&
    plan.opponents
      .map((opponent) => projectedSeatScore(
        context.capturedCards[opponent],
        lit,
        context.redDoubled,
      ))
      .reduce((total, value) => total + value, 0) < 0;
  const currentlyWins = facts.leading
    ? !leadDonatesLitTransformer
    : knownTrickWinner(facts.candidateTrick) === seat;
  const selfPlaysLitTransformer =
    litTransformer &&
    card === TRANSFORMER &&
    selfLitTransformer &&
    currentlyWins;
  const selfCapturesLitTransformer =
    litTransformer &&
    facts.trickHasTransformer &&
    currentlyWins;
  /*
   * Partner's lit transformer is not on the table yet, but it is still in
   * partner's hand whenever it has not appeared. A high club that currently
   * wins will overtake partner if partner dumps it into this club trick, and
   * the multiplier then moves from partner's pile to ours. A high club that
   * wins before partner can shed the transformer therefore moves the ×4 onto
   * our own hearts and pig.
   */
  const partnerLooseLitTransformer =
    litTransformer &&
    !knownPlayed.has(TRANSFORMER) &&
    !context.currentTrick.some((play) => play.card === TRANSFORMER) &&
    SEATS.some(
      (candidateSeat) =>
        candidateSeat !== seat &&
        isTeammate(seat, candidateSeat) &&
        plan.lightsBySeat[candidateSeat].includes(TRANSFORMER),
    );
  /*
   * An opponent's loose lit transformer is the mirror image: if we still hold
   * a cap (♣Q/J/K/A), a later club trick can force us to overtake ♣10 and
   * carry its ×4 into our own pile, while letting the lighter keep it would
   * multiply their negative pile. Deal 1_2_2 is the canonical line: North
   * held ♣Q/A/6 and led the small ♣6, then had to capture East's lit ♣10 with
   * ♣A on the second club round. Leading ♣Q first removes one cap, and a later
   * off-suit discard removes the other.
   */
  const enemyLooseLitTransformer =
    litTransformer &&
    !knownPlayed.has(TRANSFORMER) &&
    !context.currentTrick.some((play) => play.card === TRANSFORMER) &&
    !context.hand.includes(TRANSFORMER) &&
    SEATS.some(
      (candidateSeat) =>
        candidateSeat !== seat &&
        !isTeammate(seat, candidateSeat) &&
        plan.lightsBySeat[candidateSeat].includes(TRANSFORMER),
    );
  const teamCollectingRun = plan.tasks.some(
    (task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'HELP_PARTNER_SLAM',
  );
  const selfMightCapturePartnerTransformer =
    partnerLooseLitTransformer &&
    !facts.leading &&
    cardSuit(card) === '♣' &&
    cardRank(card) > cardRank(TRANSFORMER) &&
    currentlyWins;
  /*
   * The prohibition is about which pile receives the ×4 multiplier, not who
   * lit the card. When partner lit it and we overtake, the multiplier moves
   * from partner's pile to ours. If we still hold unresolved negatives (or
   * the pig), that is exactly the trap P-61 is meant to stop; the previous
   * `selfLitTransformer` guard only covered our own light and missed the
   * case where we overtake partner's lit transformer and multiply our
   * negatives instead.
   */
  const hasNegatives = transformerNegativeGoodsInPlay(context, seat, card);
  if (selfPlaysLitTransformer || selfCapturesLitTransformer || selfMightCapturePartnerTransformer) {
    const clubsTooLong =
      selfPlaysLitTransformer && originalClubCount(context, seat) > 3;
    if (hasNegatives || clubsTooLong) {
      return {
        score: -TASK_SCORE.TRANSFORMER_SELF_CAPTURE_FORBIDDEN,
        reason: selfMightCapturePartnerTransformer && hasNegatives
          ? '任务：变压器管理，同伴亮变未落，自己高梅花会抢收高变并放大负分堆'
          : hasNegatives
            ? '任务：变压器管理，自落/收下高变但仍有猪或负分红桃，×4风险过高'
            : '任务：变压器管理，自落高变硬条件不足（亮变时♣>3张），先转出或留到短套',
      };
    }
  }

  /*
   * Burn exactly the queen before partner dumps ♣10, then keep the rest of
   * the suit low. ♣Q is high enough to overtake the transformer but is not a
   * boss control; leading it now removes the card that would otherwise force
   * a duck-or-capture decision on the second club trick. Do not extend this
   * to ♣K/♣A: those are controls, and leading them just gives partner a
   * bigger card to dump the transformer onto.
   */
  if (
    facts.leading &&
    partnerLooseLitTransformer &&
    hasNegatives &&
    cardSuit(card) === '♣' &&
    cardRank(card) === 12
  ) {
    return {
      score: TASK_SCORE.TRANSFORMER_SHED_QUEEN_LEAD,
      reason: '任务：变压器管理，同伴亮变未落，先领♣Q脱手，之后梅花走小牌',
    };
  }

  if (
    facts.leading &&
    partnerLooseLitTransformer &&
    hasNegatives &&
    cardSuit(card) === '♣' &&
    cardRank(card) > 12
  ) {
    return {
      score: TASK_SCORE.TRANSFORMER_LEAD_HIGH_CLUB_RISK,
      reason: '任务：变压器管理，同伴亮变未落，不领♣K/♣A给同伴垫高变',
    };
  }

  /*
   * Deal 1_2_2 classic club method: when an opponent lit the transformer, our
   * side is not chasing an all-red or slam, and we still hold club caps, the
   * first club lead should burn ♣Q instead of a small club. This starts the
   * cap-shedding route so a later ♣10 lead can be ducked with a low club.
   * Keep K/A out of the lead for the same reason as the partner-lit case:
   * they are controls, and leading them just makes us hold the trick.
   */
  if (
    facts.leading &&
    enemyLooseLitTransformer &&
    !teamCollectingRun &&
    cardSuit(card) === '♣' &&
    cardRank(card) === 12
  ) {
    return {
      score: TASK_SCORE.TRANSFORMER_SHED_QUEEN_LEAD,
      reason: '任务：变压器管理，敌方亮变未落且己方不收全红/满贯，先领♣Q脱手，保留低梅花让变能力',
    };
  }

  if (
    facts.leading &&
    enemyLooseLitTransformer &&
    !teamCollectingRun &&
    cardSuit(card) === '♣' &&
    cardRank(card) > 12 &&
    /*
     * 手里还有♣Q 时先走既有的“先卸♣Q”路线：Q 才是多余的那张帽，K/A
     * 留作后续控制。只有已经没有♣Q、K/A 就是唯一高梅花时，才提前兑现。
     */
    !context.hand.some((held) => cardSuit(held) === '♣' && cardRank(held) === 12)
  ) {
    /*
     * 收不了全红时高梅花迟早要脱手，但“现在脱”与“以后被追着脱”不同。
     * 当前捕获堆没有猪/负分红桃时，敌方垫♣10 进来也只会独拿 +100 或放大
     * 已有正分；先兑现♣A/♣K 反而拆掉了之后把♣10 连负分一起收进×4 的桥。
     */
    const ownPileHasNegative = context.capturedCards[seat].some(
      (held) =>
        held === PIG ||
        (cardSuit(held) === '♥' && cardValue(held, lit, context.redDoubled) < 0),
    );
    if (!ownPileHasNegative) {
      return {
        score: TASK_SCORE.TRANSFORMER_CLEAN_HIGH_CLUB_SHED,
        reason: `任务：变压器管理，己方不收红且当前堆无负分，先领${cardLabel(card)}脱手，避免之后被♣10追着收变`,
      };
    }
    return {
      score: TASK_SCORE.TRANSFORMER_LEAD_HIGH_CLUB_RISK,
      reason: '任务：变压器管理，敌方亮变未落且己方不收全红/满贯，不领♣K/♣A给敌方垫高变',
    };
  }

  if (facts.leading && card === TRANSFORMER) {
    /*
     * 自己手里仍有未解决的负分红桃（或已收进负分堆）时，不能主动领出
     * 变压器。此时领出很可能把倍率搬进己方/同伴的负分堆：即便当前敌方
     * 捕获堆合计为负，也不能只看那一点小负分就给“送变给敌方”的正分。
     * 先解决负分红桃、保留变压器等待真正干净的负分敌方收容。
     */
    if (
      hasNegatives &&
      !teamCollectingRun &&
      throwInRiskBias(context, plan, card, facts, true).score <= 0
    ) {
      return {
        score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
        reason: '任务：变压器管理，自己仍有未解决负分红桃，不主动领出变压器，避免倍率落入己方负分堆',
      };
    }
    const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
    const likelySelfWin = isHighestRemaining(TRANSFORMER, context.hand, knownPlayed);
    const before = projectedSeatScore(context.capturedCards[seat], lit, context.redDoubled);
    if (likelySelfWin) {
      return before < 0
        ? {
          score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
          reason: '任务：变压器管理，领变大概率自收负分倍率',
        }
        : {
          score: TASK_SCORE.TRANSFORMER_TEAM_POSITIVE,
          reason: '任务：变压器管理，领变可放大自方正分',
        };
    }
    const opponentBefore = plan.opponents
      .map((opponent) => projectedSeatScore(context.capturedCards[opponent], lit, context.redDoubled))
      .reduce((total, value) => total + value, 0);
    return opponentBefore < 0
      ? {
        score: TASK_SCORE.TRANSFORMER_ENEMY_NEGATIVE,
        reason: '任务：变压器管理，领变大概率由负分敌方收下',
      }
      : { score: 0, reason: null };
  }

  if (!facts.trickHasTransformer && !context.hand.includes(TRANSFORMER)) {
    return { score: 0, reason: null };
  }

  if (context.hand.includes(TRANSFORMER) && !facts.trickHasTransformer) {
    /*
     * 自己正在收全红时，红桃负分最终会翻成全红正分，持变只会把正分再放大
     * （全红 200/400 × 变压器 2/4）。此时再用“持变不收负分墩”压住红桃，
     * 会逼 AI 跟小红桃放弃全红。只对红桃墩豁免，猪等非红桃负分仍照常计罚。
     */
    const ownFullRedHeartGain =
      plan.tasks.some((task) => task.kind === 'OWN_FULL_RED') &&
      cardSuit(card) === '♥' &&
      facts.trickHasHeart &&
      !facts.trickHasPig;
    if (
      !facts.leading &&
      facts.ourTeamWins &&
      facts.raw < 0 &&
      !ownFullRedHeartGain &&
      !facts.firstHeartCover
    ) {
      return {
        score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
        reason: '任务：变压器管理，自己持变时不收负分墩',
      };
    }
    return { score: 0, reason: null };
  }

  if (facts.winner === null) return { score: 0, reason: null };
  const collectingFullRed = (
    winnerSeat: Seat,
    trick: readonly TrickPlay[],
  ): boolean => {
    if (!plan.opponents.includes(winnerSeat)) return false;
    const activeBreak = plan.tasks.some(
      (task) =>
        task.kind === 'BREAK_OPP_FULL_RED' &&
        task.target === winnerSeat &&
        task.status === 'ACTIVE',
    );
    if (!activeBreak) return false;
    /*
     * The active break task is public-fact proof that every heart captured so
     * far belongs to this opponent: `fullRedFacts` flips the task to
     * IMPOSSIBLE as soon as any other seat owns a heart. While that remains
     * true, the current pile sign is not evidence about the final sign — the
     * pile flips from negative to +200/+400 the moment the thirteenth heart
     * lands. Do not price the transformer as amplifying a negative pile until
     * another seat actually holds a heart (full red is dead), or the target
     * can no longer collect the remaining hearts (our ♥A hard-block).
     *
     * The old >=6-heart threshold turned this into guesswork: in 1_1_4 East
     * had four captured hearts plus the current ♥J (five < six), so North
     * donated ♣10 into a pile that was still on the all-red track. That is
     * exactly the speculative accounting this guard must reject.
     */
    const otherCapturedHearts = SEATS
      .filter((seat) => seat !== winnerSeat)
      .reduce(
        (total, seat) => total + plan.heartsBySeat[seat].length,
        0,
      );
    if (otherCapturedHearts > 0) return false;
    const trickHearts = trick.filter(
      (play) => cardSuit(play.card) === '♥',
    ).length;
    return plan.heartsBySeat[winnerSeat].length > 0 ||
      trickHearts > 0 ||
      plan.lightsBySeat[winnerSeat].includes(HEART_A);
  };
  /*
   * Stealing an *already captured* transformer from a negative opponent is a
   * different decision from donating one. There the old lock-in threshold is
   * still the right guard: only a nearly complete full red (or a lit ♥A)
   * makes the opponent's pile likely positive enough that taking the
   * multiplier away is clearly good. Keep that narrower predicate here so a
   * three-heart opponent is still treated as a negative pile for the
   * "don't steal" branch, while the donation guards above use the stricter
   * fact-based "full red still possible" test.
   */
  const fullRedLockedIn = (
    winnerSeat: Seat,
    trick: readonly TrickPlay[],
  ): boolean =>
    plan.opponents.includes(winnerSeat) &&
    plan.tasks.some(
      (task) =>
        task.kind === 'BREAK_OPP_FULL_RED' &&
        task.target === winnerSeat &&
        task.status === 'ACTIVE',
    ) && (
      plan.lightsBySeat[winnerSeat].includes(HEART_A) ||
      plan.heartsBySeat[winnerSeat].length + trick.filter(
        (play) => cardSuit(play.card) === '♥',
      ).length >= 6
    );
  /*
   * P-61 事实口径：本墩当前赢家（不是点估计的最终赢家）仍在收全红时，不能
   * 先把变压器垫进这墩。投影可能把最终赢家判给队友或另一个敌方，但只要
   * 当前全红目标仍可能赢下本墩，变压器就有机会落进那条会翻正的全红堆。
   * 1_1_4 第5墩就是这种情况：东家♥J 当前领跑且已收4张红桃，北家却因为
   * 投影把南家判成最可能赢家而把♣10垫了进去。等公开事实确认别家已经拿到
   * 红桃（全红断掉）再定价，才不是猜测。
   */
  if (
    !facts.leading &&
    card === TRANSFORMER &&
    facts.existingWinner !== null &&
    collectingFullRed(facts.existingWinner, context.currentTrick)
  ) {
    return {
      score: TASK_SCORE.TRANSFORMER_ENEMY_FULL_RED,
      reason: '任务：变压器管理，当前赢家仍在收全红，不能把变压器垫进可能翻正的正分堆',
    };
  }

  const captured = context.capturedCards[facts.winner];
  const pile = [...captured, ...facts.candidateTrick.map((play) => play.card)];
  const before = projectedSeatScore(captured, lit, context.redDoubled);
  const otherScoring = pile.filter(
    (held) => held !== TRANSFORMER && isScoringCard(held),
  ).length;
  const solo = otherScoring === 0;

  if (plan.opponents.includes(facts.winner)) {
    /*
     * Full-red flips the recipient's pile from negative to positive. A lit
     * transformer donated while the opponent is still collecting hearts looks
     * like a ×4 amplification of a negative pile today, but becomes a ×4
     * amplification of +200/+400 once the thirteenth heart lands. The current
     * pile sign is therefore not enough evidence; the active plan is.
     */
    /*
     * Only a transformer we are introducing into this trick can be a donation.
     * If ♣10 is already on the table, the decision is whether to overtake it,
     * not whether to hand it over; the P-61 reverse branch below handles that
     * separately. Without this guard a candidate that leaves an opponent's
     * already-played transformer with a full-red winner inherited a flat
     * −300 and distorted the choice (1_1_3 trick 6).
     */
    const donatesTransformer =
      card === TRANSFORMER &&
      !context.currentTrick.some((play) => play.card === TRANSFORMER);
    const winnerCollectingFullRed =
      donatesTransformer &&
      collectingFullRed(facts.winner, facts.candidateTrick);
    if (winnerCollectingFullRed) {
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_FULL_RED,
        reason: '任务：变压器管理，敌方正在收全红，不能把变压器送进将翻正的正分堆',
      };
    }
    if (before < 0) {
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_NEGATIVE,
        reason: '任务：变压器管理，让负分敌方收下变压器被放大',
      };
    }
    if (before > 0) {
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_POSITIVE,
        reason: '任务：变压器管理，不能把变压器送给正分敌方放大',
      };
    }
    if (solo) {
      /*
       * Do not price a transformer donation only by the single most likely
       * winner. If the public projection still gives a negative opponent a
       * meaningful share, the expected transformer value is positive even
       * though the point estimate says "solo opponent". The base
       * `expectedTrickTeamValue` already prices that distribution; here we
       * only remove the old point-estimate solo penalty so the two layers do
       * not contradict each other.
       */
      const expectedTransformer = expectedTransformerTeamValue(
        context,
        facts.candidateTrick,
        seat,
        knownPlayedSet(context.playedCards ?? [], context.capturedCards),
      );
      if (expectedTransformer > 1) {
        return {
          score: 0,
          reason: '任务：变压器管理，按公开概率变压器可能落入负分敌方并被放大，交给基础期望值决策',
        };
      }
      return {
        score: TASK_SCORE.TRANSFORMER_ENEMY_SOLO,
        reason: '任务：变压器管理，不能把独拿变压器送给敌方',
      };
    }
    return { score: 0, reason: null };
  }

  /*
   * P-61 反向：当前墩的变压器本来会落进负分敌方手里，我们却用更大的梅花
   * 抢回来。负分敌方拿到 ×4 是巨大的正收益；抢回自家堆只会放弃这次放大，
   * 甚至把乘数搬到自己身上。旧逻辑只看“我们赢了这墩”且自家堆为 0，就给出
   * “己方独拿变压器为正”的 +130，完全忽略了被抢的敌方已有负分。这里不再
   * 给抢回加分，让基础 `expectedTrickTeamValue` 用公开概率比较“抢回”和
   * “让过”的真实期望差。
   *
   * 同一不对称也出现在自家堆为正时：把变压器从负分敌方手里抢到自家正分堆，
   * 只是把 ×2/×4 从敌方的大负分搬到自家的小正分，`TRANSFORMER_TEAM_POSITIVE`
   * 的固定加分会让 planner 无视“让过更赚”。因此只要本墩变压器当前正赢在
   * 负分敌方手里，两个符号分支都交给基础期望值决定，不叠加固定加分。
   */
  if (!facts.leading) {
    const previousWinner = knownTrickWinner(context.currentTrick);
    if (previousWinner !== null) {
      const previousPile = projectedSeatScore(
        [...context.capturedCards[previousWinner], ...context.currentTrick.map((play) => play.card)],
        lit,
        context.redDoubled,
      );
      if (
        plan.opponents.includes(previousWinner) &&
        previousPile < 0 &&
        !fullRedLockedIn(previousWinner, context.currentTrick)
      ) {
        /*
         * Do not add a positive "solo capture" bonus here. The base
         * `expectedTrickTeamValue` already prices the duck branch (the
         * opponent keeps the transformer and its negative pile is multiplied)
         * against the capture branch; a +130 self-capture bonus made the
         * planner prefer ♣A in 1_1_3 trick 4 despite the huge negative pile
         * sitting with East. Returning 0 lets the expected values decide,
         * while still suppressing the old arbitrary solo bonus.
         */
        return {
          score: 0,
          reason: '任务：变压器管理，负分敌方已经赢着变压器，让基础期望值权衡是否抢回',
        };
      }
    }
  }

  if (before < 0) {
    return {
      score: TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE,
      reason: '任务：变压器管理，避免己方负分墩吃到变压器',
    };
  }
  if (before > 0) {
    return {
      score: TASK_SCORE.TRANSFORMER_TEAM_POSITIVE,
      reason: '任务：变压器管理，己方正分可收下变压器放大',
    };
  }
  if (solo) {
    /*
     * "Partner's visible pile is empty" is not proof of a solo transformer.
     * Partner still has hidden cards, and any unseen scoring card may be one
     * of them. Deal 1_4_3 trick 2 donated ♣10 to South's winning ♣K while
     * South still held ♥Q/♥9; the transformer then doubled a negative pile.
     * Only award the solo bonus once every other scoring card is either in our
     * own hand or already public, or partner is down to a few cards where the
     * solo read is genuinely forced.
     */
    const unresolvedScoring =
      [
        ...Array.from({ length: 13 }, (_, index) => encodeCard('♥', index + 2)),
        PIG,
        SHEEP,
      ].some((scoring) => !context.hand.includes(scoring) && !knownPlayed.has(scoring));
    const partnerCards = context.handCounts?.[plan.partner] ?? 13;
    /*
     * Deal 1_2_1 trick 4: North holds the pig but also a short two-card club
     * suit (♣10/♣9) and the partner's lit sheep is still live. This is a
     * deliberate "落变" moment in the clear-short-suit sell route: playing
     * ♣10 now empties the short suit and lets the later secure sheep capture
     * be doubled. The generic unknown-partner guard below is about donating
     * the transformer into a partner pile full of hidden negatives; here the
     * partner's sheep is the positive route, so it must not block the play.
     */
    const shortClubTransformer =
      card === TRANSFORMER &&
      context.hand.includes(PIG) &&
      partnerLitSheep(plan) &&
      suitLength(context.hand, '♣') <= 2;
    if (shortClubTransformer) {
      return {
        score: TASK_SCORE.TRANSFORMER_TEAM_SOLO,
        reason: '任务：变压器管理，清短套卖猪且同伴亮羊：主动落♣10，放大后续羊分',
      };
    }
    /*
     * 收下未亮/敌方变压器时的自身负分风险：若自己手里还有猪或负分红桃，
     * 把变压器收入自家堆会把这些未来负分一并乘 ×2/×4。旧逻辑只看当前
     * 捕获堆为 0 就给“己方独拿变压器为正”+130，导致 1_1_2 T3 北家持
     * ♠Q/♥Q/J 却用♣Q 抢收东家的♣10。这里不再按独拿正分处理：按自己当前
     * 牌型的未解决负分暴露定价（至少等同已有负分堆收变的禁忌罚分）。
     */
    if (facts.winner === seat && hasNegatives) {
      const risk = transformerOwnNegativeRisk(
        context,
        seat,
        card,
        lit,
        context.redDoubled,
      );
      if (risk.value > 0) {
        const penalty = -Math.max(
          Math.abs(TASK_SCORE.TRANSFORMER_TEAM_NEGATIVE),
          risk.value,
        );
        return {
          score: penalty,
          reason:
            `任务：变压器管理，收下变压器但自己仍有${risk.cards.map(cardLabel).join('/')}` +
            `（公开牌型负分暴露约−${risk.value}），倍率会放大自身负分堆，不按独拿正分处理`,
        };
      }
      return {
        score: 0,
        reason: '任务：变压器管理，自己仍有未解决负分，不按独拿变压器给正分，交给基础期望值决策',
      };
    }
    /*
     * This guard is about *donating* ♣10 to the partner's winning pile. It was
     * also firing when we ourselves win the trick, which wrongly blocked the
     * deal 1_2_1 line: North, on lead with a secure lit-sheep route, should
     * take the transformer itself rather than let it drift to an opponent.
     * Only apply the unknown-partner risk when the projected winner is the
     * partner, not when `facts.winner === seat`.
     */
    if (
      card === TRANSFORMER &&
      unresolvedScoring &&
      partnerCards > 4 &&
      facts.winner !== seat
    ) {
      return {
        score: TASK_SCORE.TRANSFORMER_PARTNER_UNKNOWN_RISK,
        reason: '任务：变压器管理，同伴仍有未现计分牌，暂不把♣10送给同伴',
      };
    }
    return {
      score: TASK_SCORE.TRANSFORMER_TEAM_SOLO,
      reason: '任务：变压器管理，己方独拿变压器为正',
    };
  }
  return { score: 0, reason: null };
}

function diamondHasBeenLed(context: PlayDecisionContext): boolean {
  const status = context.firstLedSuitStatus?.['♦'];
  if (status !== undefined) return status !== 'NOT_LED';
  const seenDiamond = (context.playedCards ?? []).some(
    (play) => cardSuit(play.card) === '♦',
  ) || context.currentTrick.some((play) => cardSuit(play.card) === '♦');
  return seenDiamond;
}

function completedTrickPlays(
  context: PlayDecisionContext,
): readonly (readonly TrickPlay[])[] {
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

function partnerLeads(context: PlayDecisionContext, partner: Seat): readonly CardCode[] {
  return completedTrickPlays(context)
    .filter((trick) => trick[0]?.seat === partner)
    .map((trick) => trick[0].card);
}

/**
 * The seat's first lead of the deal, but only when that lead is a diamond and
 * no diamond has appeared in any earlier trick. The 呆傻牵羊 / ♦K-deny
 * conventions are declared on the immediate first lead after the seat gains
 * the lead: if the seat already led another suit, or diamonds were already
 * seen, a later diamond is an ordinary play and must not be read as the
 * convention. For example, a seat that first led ♠A then ♠6 and only later
 * led ♦9 is not declaring "I hold ♦A".
 */
function firstDiamondLead(context: PlayDecisionContext, seat: Seat): CardCode | null {
  const tricks = completedTrickPlays(context);
  const firstLeadIndex = tricks.findIndex((trick) => trick[0]?.seat === seat);
  if (firstLeadIndex < 0) return null;
  const lead = tricks[firstLeadIndex][0].card;
  if (cardSuit(lead) !== '♦') return null;
  const diamondBefore = tricks
    .slice(0, firstLeadIndex)
    .some((trick) => trick.some((play) => cardSuit(play.card) === '♦'));
  return diamondBefore ? null : lead;
}

/**
 * Lowest non-ace diamond that can carry the S-02 "small diamond shows ♦A"
 * declaration. 2 is only used when no 3–10 diamond exists, so the ordinary
 * "2 = last card" convention is not silently overwritten.
 */
function smallDiamondSignal(hand: readonly CardCode[]): CardCode | null {
  const candidates = hand.filter(
    (card) => cardSuit(card) === '♦' && card !== DIAMOND_A && cardRank(card) <= 10,
  );
  if (candidates.length === 0) return null;
  const nonTwo = candidates.filter((card) => cardRank(card) >= 3);
  const pool = nonTwo.length > 0 ? nonTwo : candidates;
  return pool.reduce((lowest, card) => (
    cardRank(card) < cardRank(lowest) ? card : lowest
  ));
}

/**
 * True when partner's first lead of the deal was a small non-ace diamond
 * (before any diamond had appeared), diamonds have already been led, and ♦A is
 * still unseen. That is the public S-02 / 呆傻牵羊 declaration: "I kept ♦A, you
 * may throw the sheep to me". A diamond led after partner already led another
 * suit, or after diamonds were already seen, is not this declaration.
 */
export function partnerShowedDiamondAce(
  context: PlayDecisionContext,
  plan: TaskPlan,
): boolean {
  const firstLead = firstDiamondLead(context, plan.partner);
  if (firstLead === null || firstLead === DIAMOND_A) return false;
  if (cardRank(firstLead) > 10) return false;
  if (context.hand.includes(DIAMOND_A)) return false;
  const known = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  return !known.has(DIAMOND_A);
}

/** True when this seat already made the small-diamond "I have ♦A" declaration. */
function ownShowedDiamondAce(
  context: PlayDecisionContext,
  plan: TaskPlan,
): boolean {
  if (!context.hand.includes(DIAMOND_A)) return false;
  const firstLead = firstDiamondLead(context, plan.seat);
  return firstLead !== null && firstLead !== DIAMOND_A && cardRank(firstLead) <= 10;
}

function partnerLastPlayed(
  context: PlayDecisionContext,
  partner: Seat,
): TrickPlay | null {
  const plays = [...(context.playedCards ?? []), ...context.currentTrick];
  const seen = new Set<CardCode>();
  let last: TrickPlay | null = null;
  for (const play of plays) {
    if (seen.has(play.card)) continue;
    seen.add(play.card);
    if (play.seat === partner) last = play;
  }
  return last;
}

/**
 * Public own-lit-pig exit route: this seat is the pig lighter and no own or
 * partner full-red/slam plan owns the hand. In that posture the hand follows
 * the disposition route (clear short suits, then sell the pig), not partner
 * sell declarations or card-hoarding conventions.
 */
export function ownLitPigExitRoute(
  context: PlayDecisionContext,
  plan: TaskPlan,
): boolean {
  if (!plan.lightsBySeat[context.seat].includes(PIG)) return false;
  return !plan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_SLAM'
  );
}

/**
 * Principle b: read partner's public declarations and move in the same
 * direction. Three concrete declarations are recognised:
 *
 * - partner lit the pig and opened diamonds: its diamond suit is short, so
 *   lead diamonds back to give it a pig-shedding window;
 * - partner lit the sheep and opened diamonds: continue clearing the sheep
 *   suit with a boss diamond, but do not donate a small diamond;
 * - partner's last play was a 2: by convention that suit is now void, so
 *   leading it lets partner shed a lit pig or ♥A.
 */
function partnerIntentBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  leading: boolean,
): { score: number; reason: string | null } {
  if (!leading) return { score: 0, reason: null };
  /*
   * A seat that lit the pig has its own exit route. Do not let partner-intent
   * "lead the partner's short/void suit" bonuses (e.g. 1_1_2 T9 ♣2) hijack the
   * own short-suit/pig-sale plan.
   */
  if (ownLitPigExitRoute(context, plan)) return { score: 0, reason: null };

  const seat = context.seat;
  const partner = plan.partner;
  const partnerLights = plan.lightsBySeat[partner];
  const ownLights = plan.lightsBySeat[seat];
  const partnerLitPig = partnerLights.includes(PIG);
  const partnerLitHeart = partnerLights.includes(HEART_A);
  const partnerLitSheep = partnerLitSheepUnclaimed(plan);
  const partnerPigUnclaimed = partnerLitPig && plan.pigOwner === null;
  const ownLitSheep = ownLights.includes(SHEEP) && plan.sheepOwner === null;
  const lit = new Set(context.litCards);
  const suit = cardSuit(card);
  const leads = partnerLeads(context, partner);
  const openingLead = leads.length > 0 ? leads[0] : null;
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const reasons: string[] = [];
  let score = 0;

  /*
   * 同伴亮猪时不要主动领黑桃，避免替同伴把猪收过来；唯一例外是自己亮羊、
   * 黑桃为不超过2张的短套，想让同伴用黑桃领羊。
   */
  if (partnerPigUnclaimed && suit === '♠') {
    const ownSpades = suitLength(context.hand, '♠');
    if (!(ownLitSheep && ownSpades <= 2)) {
      score += TASK_SCORE.OPENING_PARTNER_PIG_SPADE;
      reasons.push('同伴亮猪：不主动领黑桃，避免替同伴收猪');
    }
  }

  if (
    partnerLitPig &&
    !partnerLitSheep &&
    !lit.has(SHEEP) &&
    openingLead !== null &&
    cardSuit(openingLead) === '♦' &&
    suit === '♦'
  ) {
    score += TASK_SCORE.PARTNER_INTENT_PIG_SHORT_DIAMOND;
    reasons.push('同伴亮猪首轮打方片示短门：续领方片帮其卖猪');
  }

  if (
    partnerLitSheep &&
    openingLead !== null &&
    cardSuit(openingLead) === '♦' &&
    suit === '♦'
  ) {
    if (isHighestRemaining(card, context.hand, knownPlayed)) {
      score += TASK_SCORE.PARTNER_INTENT_SHEEP_CLEAR_BOSS;
      reasons.push('同伴亮羊已领方片：用最大方片继续清羊圈');
    } else {
      score += TASK_SCORE.PARTNER_INTENT_SHEEP_NONBOSS;
      reasons.push('同伴亮羊已领方片：小方片可能送羊，先缓');
    }
  }

  const partnerLast = partnerLastPlayed(context, partner);
  if (
    (partnerLitPig || partnerLitHeart) &&
    partnerLast !== null &&
    cardRank(partnerLast.card) === 2 &&
    suit === cardSuit(partnerLast.card)
  ) {
    score += TASK_SCORE.PARTNER_INTENT_VOID_GOODS + (14 - cardRank(card));
    reasons.push(
      `同伴${partner}以2示意${cardSuit(partnerLast.card)}末张：领该门给其垫货`,
    );
  }

  /*
   * P-71 同伴短套卖货路线。同伴首次上手不领黑桃而改领其他花色，通常表示
   * 该门是单张/双张（少数三张），可能有猪或猪圈；同门先大后小为偶数张，
   * 先小后大为奇数张。短套打光后：
   * - 自己有小牌则领最小牌让对手收墩、同伴垫货；
   * - 已无小牌则领该门大牌，让同伴垫出次短花色，之后从次短花色卖货；
   * - 同伴亮羊时用公开最大张领该门，让同伴把亮羊垫进我方赢墩。
   */
  const shortProfile = partnerShortSuitProfile(context, partner);
  if (
    shortProfile !== null &&
    !(partnerLitSheep && shortProfile.suit === '♦')
  ) {
    const shortSuit = shortProfile.suit;
    const shortEmpty = shortProfile.emptied;
    if (shortEmpty && suit === shortSuit) {
      const ranks = context.hand
        .filter((held) => cardSuit(held) === shortSuit)
        .map((held) => cardRank(held));
      if (partnerLitSheep) {
        if (isPubliclyHighestRemaining(card, knownPlayed)) {
          score += TASK_SCORE.PARTNER_INTENT_SHEEP_VOID_BOSS;
          reasons.push(`同伴亮羊且${shortSuit}短套打光：用公开最大张领${shortSuit}让同伴垫羊`);
        } else {
          score += TASK_SCORE.PARTNER_INTENT_SHEEP_VOID_NONBOSS;
          reasons.push(`同伴亮羊且${shortSuit}短套打光：不用非最大${shortSuit}领羊，改用大牌`);
        }
      } else if (ranks.length > 0) {
        const lowestRank = Math.min(...ranks);
        const highestRank = Math.max(...ranks);
        const hasSmall = ranks.some((entry) => entry <= 10);
        if (
          hasSmall &&
          cardRank(card) === lowestRank &&
          canUnseenCardBeat(card, context, knownPlayed)
        ) {
          score += TASK_SCORE.PARTNER_INTENT_SHORT_EMPTY_LOW;
          reasons.push(
            `同伴${shortSuit}短套已打光（${shortProfile.parity === 'EVEN' ? '偶数' : shortProfile.parity === 'ODD' ? '奇数' : '未知'}张信号）：领最小${shortSuit}给其垫货`,
          );
        } else if (!hasSmall && cardRank(card) === highestRank) {
          /*
           * P-71 领大牌让同伴垫次短花色，前提是这张大牌可能被对手压过/
           * 或至少不会把对手的负货全收进自家。若本门未见牌已无法压过它
           * （例如红桃只剩自己手里的 K/Q，三家全缺红桃），领出必自赢：
           * 1_1_3 T7 北家已收 ♣10 变压器，再领♥K 会被东家垫♠Q 猪并收下
           * 整墩负分。此时禁止 P-71 的 +150 加分，让基础负分惩罚生效。
           */
          const guaranteedSelfWin = !canUnseenCardBeat(card, context, knownPlayed);
          const unsafeHeartSelfWin = suit === '♥' && guaranteedSelfWin;
          if (!unsafeHeartSelfWin) {
            score += TASK_SCORE.PARTNER_INTENT_SHORT_BIG_TO_SECOND;
            reasons.push(
              `同伴${shortSuit}短套已打光且己方无小${shortSuit}：领大牌${cardLabel(card)}让同伴垫出次短花色${shortProfile.secondShortSuit ?? ''}`,
            );
          }
        }
      }
    }
    if (
      shortEmpty &&
      shortProfile.secondShortSuit !== null &&
      shortProfile.secondShortEmptied &&
      suit === shortProfile.secondShortSuit
    ) {
      const secondSuit = shortProfile.secondShortSuit;
      const ranks = context.hand
        .filter((held) => cardSuit(held) === secondSuit)
        .map((held) => cardRank(held));
      if (ranks.length > 0) {
        if (partnerLitSheep) {
          if (isPubliclyHighestRemaining(card, knownPlayed)) {
            score += TASK_SCORE.PARTNER_INTENT_SHEEP_VOID_BOSS * 0.8;
            reasons.push(`同伴亮羊且次短${secondSuit}已打光：用公开最大张领羊`);
          }
        } else if (cardRank(card) === Math.min(...ranks)) {
          score += TASK_SCORE.PARTNER_INTENT_SECOND_SHORT_LOW;
          reasons.push(`同伴次短${secondSuit}已打光：领最小${secondSuit}给同伴卖货`);
        }
      }
    }
  }

  return score === 0
    ? { score: 0, reason: null }
    : { score, reason: reasons.join('；') };
}

function openingBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
): { score: number; reason: string | null } {
  if (!plan.firstLead) return { score: 0, reason: null };
  /*
   * `firstLead` only means we have not led yet this deal; it can still be true
   * at trick 5 or 9 after ducking several leads. The opening declaration
   * biases describe the early opening only. At trick 9 in 1_1_2 North's first
   * lead with ♠Q/♥10/♦K/♣2 was scored as "开局…短方片/最短套", overvaluing
   * ♦K over the short-heart exit. Restrict these biases to the early deal.
   */
  if ((context.trickNumber ?? 1) > 3) {
    return { score: 0, reason: null };
  }
  const suit = cardSuit(card);
  const rank = cardRank(card);
  const partnerLights = plan.lightsBySeat[plan.partner];
  const partnerLitPig = partnerLights.includes(PIG);
  const partnerLitSheep = partnerLights.includes(SHEEP);
  let score = 0;
  const reasons: string[] = [];

  if (partnerLitPig) {
    const nonSpade = (['♥', '♦', '♣'] as const)
      .map((entry) => [entry, suitLength(context.hand, entry)] as const)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
    const longest = nonSpade[0];
    if (
      longest !== undefined &&
      longest[1] >= 2 &&
      suit === longest[0] &&
      rank >= 6 &&
      rank <= 10
    ) {
      score += TASK_SCORE.OPENING_PARTNER_PIG_LONG_MIDDLE;
      reasons.push('开局：同伴亮猪，领最长花色中间张，靠长套小牌卖猪');
    }
  }

  if (partnerLitSheep) {
    const hasDiamondA = context.hand.includes(DIAMOND_A);
    const diamondCount = suitLength(context.hand, '♦');
    const hasDiamondK = context.hand.includes(DIAMOND_K);
    const hasDiamondQ = context.hand.includes(DIAMOND_Q);
    const longSuitLead = partnerSheepLongSuitLeadCard(context, plan);
    if (longSuitLead === card) {
      score += TASK_SCORE.OPENING_PARTNER_SHEEP_LONG_SUIT;
      reasons.push(
        `开局：同伴亮羊且无♦A，领长套${cardSuit(card)}第3大${cardLabel(card)}，保留长套大牌准备领羊`,
      );
    }
    if (!diamondHasBeenLed(context)) {
      if (hasDiamondA) {
        const signal = smallDiamondSignal(context.hand);
        if (signal !== null && card === signal) {
          score += TASK_SCORE.OPENING_PARTNER_SHEEP_DA_DIAMOND +
            TASK_SCORE.OPENING_PARTNER_SHEEP_DA_LOW_STEP;
          reasons.push('开局：同伴亮羊且持♦A，首轮小方片示♦A（呆傻牵羊），保留♦A擒羊');
        } else if (signal !== null && suit === '♦') {
          score += TASK_SCORE.OPENING_PARTNER_SHEEP_DA_HOLD_ACE;
          reasons.push('开局：同伴亮羊且持♦A，应出小方片示♦A，暂不领♦A/其它方片');
        } else if (signal === null && card === DIAMOND_A) {
          score += TASK_SCORE.OPENING_PARTNER_SHEEP_DA_DIAMOND +
            TASK_SCORE.OPENING_PARTNER_SHEEP_DA_ACE;
          reasons.push('开局：同伴亮羊且仅持♦A，直接领羊');
        } else if (signal === null && suit === '♦') {
          score += TASK_SCORE.OPENING_PARTNER_SHEEP_BAD_DIAMOND;
          reasons.push('开局：同伴亮羊且持♦A但无小方片可示，不领其它方片');
        }
      } else if (
        diamondCount >= 2 &&
        hasDiamondK &&
        hasDiamondQ &&
        suit === '♦' &&
        (rank === 13 || rank === 12)
      ) {
        score += TASK_SCORE.OPENING_PARTNER_SHEEP_DKQ +
          (rank === 13 ? TASK_SCORE.OPENING_PARTNER_SHEEP_DKQ_KING_STEP : 0);
        reasons.push('开局：同伴亮羊且持♦KQ，先♦K否认♦A，续♦Q肃清羊圈');
      } else if (
        diamondCount === 2 &&
        hasDiamondK &&
        suit === '♦' &&
        rank === 13
      ) {
        score += TASK_SCORE.OPENING_PARTNER_SHEEP_DK_SHORT;
        reasons.push('开局：同伴亮羊且持♦K+小双张，先♦K否认♦A，续小♦示D短卖货');
      } else if (suit === '♦') {
        score += TASK_SCORE.OPENING_PARTNER_SHEEP_BAD_DIAMOND;
        reasons.push('开局：同伴亮羊且自己无♦A，不主动领方片以免误解');
      }
    }
  }

  const lit = new Set(context.litCards);
  const sheepUnlit = !lit.has(SHEEP);
  const ownLights = plan.lightsBySeat[plan.seat];
  const ownLitPig = ownLights.includes(PIG) && context.hand.includes(PIG);
  const diamondA = encodeCard('♦', 14);
  const diamondCount = suitLength(context.hand, '♦');
  const hasDiamondA = context.hand.includes(diamondA);
  const hasDiamondK = context.hand.includes(encodeCard('♦', 13));

  if (ownLitPig && diamondCount >= 1 && diamondCount <= 2 && suit === '♦') {
    score += TASK_SCORE.OPENING_PIG_SHORT_DIAMOND;
    reasons.push('开局：自己亮猪且方片短门，领短方片表示从羊门卖猪');
  }
  if (sheepUnlit && hasDiamondA && hasDiamondK && diamondCount >= 3) {
    if (card === diamondA) {
      score += TASK_SCORE.OPENING_SHEEP_DAK_ACE;
      reasons.push('开局：羊未亮且持♦AK，领♦A示控后换门');
    } else if (suit === '♦') {
      score += TASK_SCORE.OPENING_SHEEP_DAK_OTHER_DIAMOND;
      reasons.push('开局：♦AK示控应领♦A，暂不领其他方片');
    }
  }
  const allOthersBig = context.hand.includes(SHEEP) && context.hand.every(
    (held) => held === SHEEP || cardRank(held) >= 11,
  );
  if (sheepUnlit && allOthersBig && suit === '♦') {
    score += TASK_SCORE.OPENING_SLAM_DIAMOND;
    reasons.push('开局：除羊外全大牌，领方片冲满贯');
  }

  const litNow = new Set(context.litCards);
  const ownLitPigInHand = litNow.has(PIG) && context.hand.includes(PIG);
  /*
   * 短套领出是为了给自己制造缺门卖货；仅“配合同伴亮羊/卖货”而自己手里
   * 没有任何可卖的负货时，不该把最短套当卖货信号打出去（例如 1_1_1 T3
   * 北家配合南家亮羊却无货可卖，应先按牌型领高张，不能误领♥3）。
   */
  const sellTask = ownLitPigInHand ||
    plan.tasks.some((task) => isOwnSellTaskKind(task.kind));
  if (sellTask && suitLength(context.hand, suit) <= 2) {
    const lengths = (['♠', '♥', '♦', '♣'] as const)
      .map((entry) => [entry, suitLength(context.hand, entry)] as const)
      .filter(([, length]) => length > 0);
    const shortest = Math.min(...lengths.map(([, length]) => length));
    const goodSuits = new Set<Suit>();
    if (context.hand.includes(PIG)) goodSuits.add('♠');
    if (context.hand.includes(HEART_A)) goodSuits.add('♥');
    if (context.hand.includes(SHEEP) && !new Set(context.litCards).has(SHEEP)) goodSuits.add('♦');
    if (suitLength(context.hand, suit) === shortest && !goodSuits.has(suit)) {
      score += TASK_SCORE.OPENING_SHORT_SUIT;
      reasons.push('开局：按优先任务先打最短套，制造缺门');
    }
  }

  return score === 0
    ? { score: 0, reason: null }
    : { score, reason: reasons.join('；') };
}

function sheepConventionBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  leading: boolean,
): { score: number; reason: string | null } {
  if (!leading || !partnerLitSheep(plan) || plan.sheepOwner !== null) {
    return { score: 0, reason: null };
  }
  const suit = cardSuit(card);
  const ownFirstDiamond = firstDiamondLead(context, plan.seat);

  /*
   * 呆傻牵羊: after the small-diamond declaration we keep ♦A and wait for the
   * sheep holder to lead ♦J into it. Do not keep firing small diamonds at the
   * pen. But when we regain the lead, cashing ♦A is the guaranteed close: the
   * sheep holder must follow diamonds, so it can shed ♦J onto our ace. The old
   * unconditional retention penalty blocked exactly the line the signal was
   * asking for.
   */
  if (ownShowedDiamondAce(context, plan) && suit === '♦') {
    if (
      card === DIAMOND_A &&
      partnerLitSheep(plan) &&
      isPubliclyHighestRemaining(DIAMOND_A, knownPlayedSet(
        context.playedCards ?? [],
        context.capturedCards,
      ))
    ) {
      return {
        score: TASK_SCORE.PARTNER_SHEEP_ACE_CLOSE,
        reason: '同伴亮羊：已示♦A，上手立即领♦A让同伴垫羊，完成呆傻牵羊闭环',
      };
    }
    return {
      score: TASK_SCORE.PARTNER_SHEEP_ACE_RETENTION,
      reason: '同伴亮羊：已用小方片示♦A，等同伴抛羊，不连续领小方片',
    };
  }

  /* ♦K denies ♦A; the follow-up ♦Q clears the remaining pen. */
  if (
    ownFirstDiamond === DIAMOND_K &&
    card === DIAMOND_Q
  ) {
    return {
      score: TASK_SCORE.PARTNER_SHEEP_PEN_CONTINUE,
      reason: '同伴亮羊：已用♦K否认♦A，续领♦Q肃清羊圈',
    };
  }

  /* ♦K + one small: the last diamond declares the short suit and sell route. */
  if (
    ownFirstDiamond === DIAMOND_K &&
    suit === '♦' &&
    !context.hand.includes(DIAMOND_Q) &&
    suitLength(context.hand, '♦') === 1
  ) {
    return {
      score: TASK_SCORE.PARTNER_SHEEP_PEN_CONTINUE,
      reason: '同伴亮羊：已用♦K否认♦A，续领最后小♦示D短、从D卖货',
    };
  }

  /*
   * P-67: a non-diamond lead can also let the lit-sheep holder shed onto our
   * winning trick. Only a publicly boss card gives the partner enough
   * information to trust the route; do not use a privately boss low card.
   */
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  if (
    suit !== '♦' &&
    sheepShedStatusForLead(context, plan, card, context.hand, knownPlayed) !== null
  ) {
    return {
      score: TASK_SCORE.PUBLIC_BOSS_SHEEP_ROUTE,
      reason: `同伴亮羊：领公开最大张${cardLabel(card)}让同伴放心垫羊`,
    };
  }

  return { score: 0, reason: null };
}

/**
 * P-68: before cashing a heart "exit", verify that no side suit can still be
 * used to throw us in. A suit is dangerous when we hold cards there but the
 * lowest still-unseen card of that suit is lower than all of ours: an opponent
 * can lead it, we must follow with a higher card, win, and then lead again with
 * the pig/hearts. Clear those suits first (preferably with the publicly boss
 * card), and keep ♥A as the protection card until they are gone.
 */
function throwInRiskBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  facts: CandidateFacts,
  leading: boolean,
): { score: number; reason: string | null } {
  const heartRouteActive = plan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'HELP_PARTNER_SLAM'
  );
  if (heartRouteActive) return { score: 0, reason: null };
  /*
   * The rule is about selling/protecting the pig (or a comparable negative
   * good). Without the pig in hand a low-heart exit is just an ordinary
   * discard, and P-60's "partner boss invites ♥A" remains correct.
   */
  if (!context.hand.includes(PIG)) return { score: 0, reason: null };
  if (!context.hand.includes(HEART_A)) return { score: 0, reason: null };

  const publicKnown = knownPlayedSet(observedPlays(context), context.capturedCards);
  const threats = offSuitThrowInThreats(context, publicKnown);
  if (threats.length === 0) return { score: 0, reason: null };

  const suit = cardSuit(card);
  const reasons: string[] = [];
  let score = 0;

  if (leading) {
    if (card === HEART_A) {
      score += TASK_SCORE.THROW_IN_HEART_A_BEFORE_CLEAR;
      reasons.push(`P-68 投入未清：${threats.join('、')}仍可被敌低牌投入，不先拔♥A`);
    } else if (suit === '♥' && cardRank(card) <= 4 && !isScoringCard(card)) {
      score += TASK_SCORE.THROW_IN_HEART_EXIT_BEFORE_CLEAR;
      reasons.push(`P-68 投入未清：${threats.join('、')}仍可被敌低牌投入，不能先打小红桃脱手`);
    } else if (threats.includes(suit)) {
      const ownCards = context.hand.filter((held) => cardSuit(held) === suit);
      const unseen = unseenSuitCards(suit, context.hand, publicKnown);
      const lowestUnseen = Math.min(...unseen.map((held) => cardRank(held)));
      const publiclyBoss = isPubliclyHighestRemaining(card, publicKnown);
      if (ownCards.length === 1) {
        score += TASK_SCORE.THROW_IN_CLEAR_SHORT_EXIT;
        reasons.push(`P-68 投入未清：打出最后一张${suit}，先消除${suit}的投入路线`);
      }
      if (publiclyBoss) {
        score += TASK_SCORE.THROW_IN_CLEAR_BOSS;
        reasons.push(`P-68 投入未清：用公开最大张${cardLabel(card)}清${suit}，同伴也能确认`);
        if (lowestUnseen === 2) {
          score += TASK_SCORE.THROW_IN_CLEAR_LOWEST_TWO;
          reasons.push(`P-68 投入未清：先清外面的${suit}2，避免随时被低牌投入`);
          if (
            suit === '♠' &&
            context.hand.includes(PIG) &&
            unseen.length === 1
          ) {
            score += TASK_SCORE.THROW_IN_CLEAR_PIG_SPADE_THREAT;
            reasons.push('P-68 投入未清：持猪时♠2是最危险的投入张，先用公开最大张清掉再脱手');
          }
        }
      }
    }
  } else if (card === HEART_A && !facts.followingSuit) {
    score += TASK_SCORE.THROW_IN_HEART_A_BEFORE_CLEAR;
    reasons.push(`P-68 投入未清：${threats.join('、')}仍可被敌低牌投入，♥A绝不能先垫出`);
  }

  return score === 0
    ? { score: 0, reason: null }
    : { score, reason: reasons.join('；') };
}

function postSheepDiamondSwitchBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
): { score: number; reason: string | null } {
  if (context.currentTrick.length > 0) return { score: 0, reason: null };
  if (!context.capturedCards[context.seat]?.includes(SHEEP)) {
    return { score: 0, reason: null };
  }
  const ownLeads = completedTrickPlays(context)
    .filter((trick) => trick[0]?.seat === context.seat)
    .map((trick) => trick[0]!.card);
  if (ownLeads.length === 0 || ownLeads[0] !== DIAMOND_A) {
    return { score: 0, reason: null };
  }
  if (ownLeads.some((lead) => cardSuit(lead) !== '♦')) {
    return { score: 0, reason: null };
  }
  if (cardSuit(card) !== '♦') return { score: 0, reason: null };
  if (
    plan.tasks.some((task) =>
      task.kind !== 'AVOID_PIG' &&
      task.kind !== 'AVOID_HEARTS' &&
      task.kind !== 'DUMP_NEGATIVE',
    )
  ) {
    return { score: 0, reason: null };
  }
  return {
    score: TASK_SCORE.POST_SHEEP_DIAMOND_SWITCH_RISK,
    reason: '开局：♦A示控得羊后应换门，不续领第二轮♦，避免长套第二轮被缺门垫货',
  };
}

function continuityBias(
  context: PlayDecisionContext,
  plan: TaskPlan,
  card: CardCode,
  leading: boolean,
): { score: number; reason: string | null } {
  if (!leading || plan.lastOwnLeadSuit === null) return { score: 0, reason: null };
  if (cardSuit(card) !== plan.lastOwnLeadSuit) return { score: 0, reason: null };
  const lastSuit = plan.lastOwnLeadSuit;
  const ownLitPigInHand =
    new Set(context.litCards).has(PIG) &&
    context.hand.includes(PIG);
  const sellRoute =
    ownLitPigInHand ||
    plan.tasks.some(
      (task) => isOwnSellTaskKind(task.kind) || task.kind === 'HELP_PARTNER_SELL',
    );
  /*
   * Full-red continuity only applies when the repeated suit is hearts; an
   * urgent opening full-red defense task must not turn an unrelated club lead
   * into a "keep the plan" bonus.
   */
  const heartRoute =
    lastSuit === '♥' &&
    plan.tasks.some(
      (task) =>
        task.kind === 'BREAK_OPP_FULL_RED' ||
        task.kind === 'OWN_FULL_RED' ||
        task.kind === 'HELP_PARTNER_FULL_RED',
    );
  const slamRoute = plan.tasks.some(
    (task) =>
      task.kind === 'BREAK_OPP_SLAM' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_SLAM',
  );
  if (!sellRoute && !heartRoute && !slamRoute) return { score: 0, reason: null };
  const length = suitLength(context.hand, lastSuit);
  if (length <= 0) return { score: 0, reason: null };
  if (sellRoute && length <= 2) {
    return {
      score: TASK_SCORE.CONTINUITY_SHORT,
      reason: `连续行动：继续打${plan.lastOwnLeadSuit}短套，完成卖货路线`,
    };
  }
  return {
    score: TASK_SCORE.CONTINUITY_SUIT,
    reason: `连续行动：继续领${plan.lastOwnLeadSuit}，保持任务一致`,
  };
}

function dedupe(reasons: readonly string[]): string[] {
  return [...new Set(reasons)];
}

export function evaluateCardWithTaskPlan(
  context: PlayDecisionContext,
  card: CardCode,
  plan: TaskPlan,
  leading: boolean,
  applyPartnerFullRedGate = true,
): TaskCardEvaluation {
  const lit = new Set(context.litCards);
  const knownPlayed = knownPlayedSet(context.playedCards ?? [], context.capturedCards);
  const facts = buildFacts(context, card, leading, lit, knownPlayed);
  let score = 0;
  const reasons: string[] = [];

  plan.tasks.forEach((task, index) => {
    const bias = taskBias(
      task,
      context,
      plan,
      card,
      facts,
      knownPlayed,
      applyPartnerFullRedGate,
    );
    if (bias.score === 0) return;
    const critical =
      task.kind === 'AVOID_PIG' ||
      task.kind === 'AVOID_HEARTS' ||
      task.kind === 'TRANSFORMER_MANAGEMENT';
    const weight = index === 0 || critical || bias.critical === true ? 1 : 0.25;
    score += bias.score * weight;
    if (bias.reason !== null) reasons.push(bias.reason);
  });

  /*
   * 自己亮猪且没有收全红/满贯计划：走脱手牌路线。先打自己的短套，短套内
   * 先出大牌（如 1_1_2 的 ♥J→♥10），别为了保留“安全小牌”把大牌留到最后
   * 被迫收墩。领出短套的权重要压过普通中间张偏好；跟同伴已赢着的短套时
   * 也优先卸大牌，而不是机械保留小牌。
   */
  if (ownLitPigExitRoute(context, plan)) {
    const suit = cardSuit(card);
    const suitCards = context.hand.filter((held) => cardSuit(held) === suit);
    const shortSideSuit =
      suit !== '♠' && suitCards.length > 0 && suitCards.length <= 2;
    /*
     * Do not hijack a partner lit-sheep shed route with our own short-suit
     * exit lead (e.g. 1_2_1 T6 ♠K must stay the public boss sheep-shed card).
     */
    const partnerSheepSellRoute =
      plan.lightsBySeat[plan.partner].includes(SHEEP) &&
      plan.sheepOwner === null;
    /*
     * When our previous lead was already a short side suit and we still hold
     * it, continue that suit first; switching to another singleton just
     * because its rank bonus is higher abandons the declared sell route
     * (1_1_tasks: first ♦2 then ♦3 with 连续行动).
     */
    const continueShortLead =
      plan.lastOwnLeadSuit !== null &&
      plan.lastOwnLeadSuit !== '♠' &&
      plan.lastOwnLeadSuit !== suit &&
      suitLength(context.hand, plan.lastOwnLeadSuit) > 0 &&
      suitLength(context.hand, plan.lastOwnLeadSuit) <= 2;
    if (shortSideSuit) {
      if (facts.leading) {
        if (!partnerSheepSellRoute && !continueShortLead) {
          score +=
            TASK_SCORE.LIT_PIG_EXIT_SHORT_LEAD +
            TASK_SCORE.LIT_PIG_EXIT_SHORT_LENGTH_STEP * (2 - suitCards.length) +
            TASK_SCORE.LIT_PIG_EXIT_SHORT_RANK * (cardRank(card) - 2);
          reasons.push(
            `任务：自己亮猪走脱手牌路线，先领短套${suit}${cardLabel(card)}，避免把大牌留到最后`,
          );
        }
      } else if (facts.followingSuit) {
        score += TASK_SCORE.LIT_PIG_EXIT_SHORT_RANK * (cardRank(card) - 2);
        reasons.push(
          `任务：自己亮猪走脱手牌路线，跟短套${suit}时先卸大牌${cardLabel(card)}，避免把大牌留到最后`,
        );
      }
    }
  }

  /*
   * 自己已经收下变压器时，手里的负分红桃是“迟早会进倍率堆”的责任牌。
   * 缺门时把它垫给本墩收墩方，哪怕收墩方是同伴，也只按面值记一次；
   * 留到下一轮往往会被迫跟红桃，连同其他红桃一起进 ×2/×4 堆。1_2_2 第9墩
   * 北家持 ♣3/♥Q/♠5/♠K/♣A，东家领♦7 且北家缺门：旧逻辑把“投影赢家是同伴”
   * 当成北家自己要收红，反而惩罚♥Q，留下它后被迫让南家用♥A 盖过。
   */
  const ownsScoringTransformer = context.capturedCards[context.seat].includes(TRANSFORMER);
  const transformerHeartShed =
    ownsScoringTransformer &&
    !facts.leading &&
    !facts.followingSuit &&
    cardSuit(card) === '♥' &&
    facts.cardRaw < 0 &&
    facts.winner !== null &&
    facts.winner !== context.seat &&
    !plan.tasks.some((task) =>
      task.kind === 'OWN_FULL_RED' ||
      task.kind === 'OWN_SLAM' ||
      task.kind === 'HELP_PARTNER_FULL_RED' ||
      task.kind === 'HELP_PARTNER_SLAM'
    ) &&
    !plan.tasks.some((task) =>
      task.kind === 'BREAK_OPP_FULL_RED' && task.status === 'ACTIVE'
    );
  if (transformerHeartShed) {
    score += TASK_SCORE.TRANSFORMER_OWN_SHED_HEART;
    reasons.push(
      `任务：己方已收变压器，缺门先卸${cardLabel(card)}，避免之后被迫收红进入倍率堆`,
    );
  }

  /*
   * 敌方亮变未落、己方又不收红时，♣K/♣A 是迟早要脱手的帽子。同伴已经用
   * 公开最大张赢着同门时，把高梅花垫在下面不改变本墩归属，却能少留一张
   * 之后会盖过♣10 的牌。1_4_2 第1墩北家领♣A，南家应跟♣K而不是♣5；
   * 下一轮再用♣Q 接住同伴的小梅花。
   */
  const teamCollectingRun = plan.tasks.some((task) =>
    task.kind === 'OWN_FULL_RED' ||
    task.kind === 'OWN_SLAM' ||
    task.kind === 'HELP_PARTNER_FULL_RED' ||
    task.kind === 'HELP_PARTNER_SLAM'
  );
  const looseLitTransformer =
    lit.has(TRANSFORMER) &&
    !knownPlayed.has(TRANSFORMER) &&
    !context.currentTrick.some((play) => play.card === TRANSFORMER);
  const bossPartnerWinningPlay =
    facts.existingWinner !== null &&
    facts.existingWinner !== context.seat &&
    isTeammate(context.seat, facts.existingWinner)
      ? context.currentTrick
        .filter(
          (play) =>
            play.seat === facts.existingWinner &&
            (facts.leadSuit === null || cardSuit(play.card) === facts.leadSuit),
        )
        .reduce<TrickPlay | null>(
          (best, play) =>
            best === null || cardRank(play.card) > cardRank(best.card) ? play : best,
          null,
        )
      : null;
  const partnerBossHighClubDump =
    !teamCollectingRun &&
    looseLitTransformer &&
    !facts.leading &&
    facts.followingSuit &&
    facts.leadSuit === '♣' &&
    !isScoringCard(card) &&
    cardRank(card) >= 13 &&
    bossPartnerWinningPlay !== null &&
    cardRank(bossPartnerWinningPlay.card) > cardRank(card) &&
    isPubliclyHighestRemaining(bossPartnerWinningPlay.card, knownPlayed);
  if (partnerBossHighClubDump) {
    score += TASK_SCORE.TRANSFORMER_PARTNER_BOSS_HIGH_CLUB_DUMP;
    reasons.push(
      `任务：变压器管理，同伴${cardLabel(bossPartnerWinningPlay.card)}已赢着本墩，先卸${cardLabel(card)}，别留到下一轮被♣10追着收变`,
    );
  }

  /*
   * One heart to an opponent is enough to destroy a partner's full red. The
   * generic sell-lit-♥A / dump-negative-heart biases can otherwise outscore
   * the -140 "other seats take the heart" penalty and discard ♥A to an
   * opponent. Once the partner plan is active, any heart fed to an opponent
   * carries the whole lost +200/+400 swing.
   */
  const partnerCollectingHearts = plan.tasks.some(
    (task) => task.kind === 'HELP_PARTNER_FULL_RED' || task.kind === 'HELP_PARTNER_SLAM',
  );
  /*
   * 同伴已经赢着这墩红桃时，低于其赢牌的红桃只是跟牌，不是“把红桃垫给
   * 敌方”。投影仍可能把赢家判给后手敌方，若照扣 -600，AI 会用更大的
   * 红桃反超同伴（例如♥K 盖♥10）来逃避罚分，反而亲手断掉全红。
   */
  const partnerWinningHeart =
    partnerCollectingHearts &&
    facts.leadSuit === '♥' &&
    facts.trickHasHeart &&
    facts.existingWinner !== null &&
    facts.existingWinner !== context.seat &&
    isTeammate(context.seat, facts.existingWinner);
  const partnerWinningHeartRank = partnerWinningHeart
    ? Math.max(
      ...context.currentTrick
        .filter((play) => cardSuit(play.card) === '♥')
        .map((play) => cardRank(play.card)),
    )
    : null;
  const followsPartnerHeart =
    partnerWinningHeartRank !== null &&
    cardSuit(card) === '♥' &&
    cardRank(card) < partnerWinningHeartRank;
  const coversPartnerHeart =
    partnerWinningHeartRank !== null &&
    cardSuit(card) === '♥' &&
    cardRank(card) > partnerWinningHeartRank;
  if (
    partnerCollectingHearts &&
    !followsPartnerHeart &&
    !facts.leading &&
    cardSuit(card) === '♥' &&
    facts.winner !== null &&
    !isTeammate(context.seat, facts.winner)
  ) {
    score += TASK_SCORE.PARTNER_FULL_RED_HEART_TO_OPPONENT;
    reasons.push('任务：同伴正在收全红，不能把红桃垫给敌方');
  }
  /*
   * 同伴全红仍在进行时，无论投影把赢家判给谁，都不许用更大的红桃盖过
   * 同伴已经赢着的牌。否则高优先任务可能让反超看起来比跟低牌更划算，
   * 一手♥K 盖♥10 就足以毁掉整条全红。
   */
  if (
    plan.tasks.some((task) => task.kind === 'HELP_PARTNER_FULL_RED') &&
    coversPartnerHeart
  ) {
    score += TASK_SCORE.PARTNER_FULL_RED_HEART_OVERTAKE;
    reasons.push('任务：同伴正在收全红，不能盖过同伴的红桃');
  }

  /*
   * The partner may also be collecting all red through a side-suit winner
   * (deal 1_3_1: South's ♣K was the last club and the rest of South's hand was
   * spades). If that winning card is already boss, overtaking it with a
   * non-scoring card only steals the lead and stops the partner from cashing
   * the next spade to receive our hearts. Leave the trick with the partner.
   */
  const partnerCollectingRun = plan.tasks.some(
    (task) => task.kind === 'HELP_PARTNER_FULL_RED' || task.kind === 'HELP_PARTNER_SLAM',
  );
  const partnerWinningPlay = facts.existingWinner !== null &&
    facts.existingWinner !== context.seat &&
    isTeammate(context.seat, facts.existingWinner)
    ? context.currentTrick
      .filter(
        (play) =>
          play.seat === facts.existingWinner &&
          cardSuit(play.card) === facts.leadSuit,
      )
      .reduce<TrickPlay | null>(
        (best, play) =>
          best === null || cardRank(play.card) > cardRank(best.card) ? play : best,
        null,
      )
    : null;
  if (
    partnerCollectingRun &&
    !facts.leading &&
    !facts.trickHasPig &&
    !isScoringCard(card) &&
    cardSuit(card) === facts.leadSuit &&
    partnerWinningPlay !== null &&
    cardRank(card) > cardRank(partnerWinningPlay.card) &&
    isHighestRemaining(partnerWinningPlay.card, context.hand, knownPlayed) &&
    facts.winner !== null &&
    isTeammate(context.seat, facts.winner)
  ) {
    score += TASK_SCORE.PARTNER_PLAN_SUIT_OVERTAKE;
    reasons.push('任务：同伴正在收全红/满贯，不能反超同伴已经稳赢的非计分墩');
  }

  /*
   * 同伴仍可能收全红时，不随意把红桃垫给敌方（尤其己方红桃超过3张时），
   * 同时支持把红桃（含 ♥KQ 双张）垫给同伴继续全红。
   */
  const partnerFullRedLive =
    plan.partnerFullRed.status === 'ACTIVE' &&
    !plan.partnerFullRed.notCredible;
  if (partnerFullRedLive && !facts.leading && cardSuit(card) === '♥') {
    const hasPartnerHeartTask = plan.tasks.some(
      (task) =>
        task.kind === 'HELP_PARTNER_FULL_RED' ||
        task.kind === 'HELP_PARTNER_SLAM',
    );
    const ownHeartCount = suitLength(context.hand, '♥');
    if (
      facts.winner !== null &&
      !isTeammate(context.seat, facts.winner) &&
      !hasPartnerHeartTask
    ) {
      score += TASK_SCORE.PARTNER_FULL_RED_HEART_TO_OPPONENT;
      reasons.push('任务：同伴仍可能收全红，不把红桃垫给敌方');
    }
    if (
      facts.winner !== null &&
      !isTeammate(context.seat, facts.winner) &&
      ownHeartCount > 3
    ) {
      score += TASK_SCORE.PARTNER_FULL_RED_MANY_HEARTS_PROTECT;
      reasons.push('任务：己方红桃超过3张且同伴仍可能收全红，保留红桃');
    }
    if (
      facts.winner !== null &&
      facts.winner === plan.partner
    ) {
      score += TASK_SCORE.PARTNER_FULL_RED_HEART_TO_PARTNER;
      reasons.push('任务：同伴仍可能收全红，把红桃垫给同伴');
    }
  }

  const opening = openingBias(context, plan, card);
  if (opening.score !== 0) {
    score += opening.score;
    if (opening.reason !== null) reasons.push(opening.reason);
  }

  const postSheepSwitch = postSheepDiamondSwitchBias(context, plan, card);
  if (postSheepSwitch.score !== 0) {
    score += postSheepSwitch.score;
    if (postSheepSwitch.reason !== null) reasons.push(postSheepSwitch.reason);
  }

  const partnerIntent = partnerIntentBias(context, plan, card, leading);
  if (partnerIntent.score !== 0) {
    score += partnerIntent.score;
    if (partnerIntent.reason !== null) reasons.push(partnerIntent.reason);
  }

  const sheepConvention = sheepConventionBias(context, plan, card, leading);
  if (sheepConvention.score !== 0) {
    score += sheepConvention.score;
    if (sheepConvention.reason !== null) reasons.push(sheepConvention.reason);
  }

  const throwInRisk = throwInRiskBias(context, plan, card, facts, leading);
  if (throwInRisk.score !== 0) {
    score += throwInRisk.score;
    if (throwInRisk.reason !== null) reasons.push(throwInRisk.reason);
  }

  const continuity = continuityBias(context, plan, card, leading);
  if (continuity.score !== 0) {
    score += continuity.score;
    if (continuity.reason !== null) reasons.push(continuity.reason);
  }

  return {
    score,
    reasons: dedupe(reasons),
    topTaskId: plan.top?.id ?? null,
    activeTaskIds: plan.tasks.map((task) => task.id),
  };
}
