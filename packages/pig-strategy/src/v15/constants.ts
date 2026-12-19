/**
 * V1.5-lite lighting constants.
 *
 * All numeric strategy thresholds are `[P]` and must be calibrated by offline
 * simulation before becoming a default profile. They are collected here so the
 * implementation is deterministic and easy to audit.
 */

export const STRATEGY_DANGER_THRESHOLD = -800;
export const STRATEGY_BUFFER_THRESHOLD = -500;
export const STRATEGY_SURGE_THRESHOLD = 800;
export const STRATEGY_SAFE_THRESHOLD = 500;

/**
 * V1.8.1 lighting-exit parameters ([P], calibrated=false).
 *
 * These structural weights feed `lightingExit.ts`. They may upgrade a route's
 * L-Grade (e.g. heart sell route, side-short pig/sheep route) and explain it,
 * but never become hard rules or enter `ΔUtility`.
 */
export const LIGHTING_EXIT = {
  BASE_OPPONENT_WIN_SHARE: 2 / 3,
  BASE_TEAM_WIN_SHARE: 1 / 3,
  TARGET_HIGH_CARD_SHIFT: 0.12,
  OWN_HIGH_CARD_SHIFT: 0.08,
  MIN_WIN_SHARE: 0.15,
  MAX_WIN_SHARE: 0.9,
  PIG_HIGHER_SPADE_WEIGHT: 0.45,
  SIDE_SHORT_SELL_PROBABILITY: 0.6,
  SELL_HEARTS_PROBABILITY: 0.6,
  LOW_HEART_MAX_RANK: 8,
  LOW_HEART_MIN_COUNT: 3,
} as const;

/** Approach the 20-deal cap: R-77 fallback pig head risk. */
export const LATE_DEAL_NUMBER = 18;

/** Product guardrail, not a hard rule. R-20 still allows up to four lights. */
export const MAX_DEFAULT_LIGHTS = 2;

export const GRADE_SCORE = {
  S: 4,
  A: 3,
  B: 2,
  C: 1,
  D: 0,
  V: -1,
} as const;

/** Weights used by the simplified Phase 1 lighting score. */
export const POSTURE_WEIGHT = {
  OWN_DANGER: 0.8,
  OWN_BUFFER: 0.85,
  OPP_SURGE: 0.7,
  OPP_BUFFER: 0.85,
  OWN_SURGE: 1.2,
  OPP_DANGER: 1.1,
  OWN_SAFE: 0.9,
  OPP_SAFE: 0.95,
  EVEN: 1,
} as const;

/**
 * Phase 1 play heuristics. These are `[P]` audit weights, not rules. They only
 * order cards that the rule engine already declared legal.
 */
export const PLAY_SCORE = {
  EARLY_SPADE_LEAD: 60,
  EARLY_SPADE_ACE: 30,
  EARLY_SMALL_SPADE: 10,
  EARLY_HEART_LEAD: -30,
  SHORT_SUIT_EXIT: 25,
  MIDDLE_RANK: 35,
  /** Prefer the higher middle card so the lower one stays as a safe exit. */
  MIDDLE_RANK_HIGH_STEP: 2,
  JACK_QUEEN: 20,
  JACK_QUEEN_HIGH_STEP: 2,
  LOW_EXIT: -20,
  /**
   * Consecutive low cards (2/3) lead with the higher one first, keeping the 2
   * as the true last-card signal and safe exit. Without this step both ranks
   * receive the same LOW_EXIT and the lower-card tie-break leaks a misleading
   * 2 while the suit still has several cards.
   */
  LOW_EXIT_HIGH_STEP: 2,
  /**
   * P-51 牌序：同门只剩两张或本门全大时先出大牌、后出小牌；同花色的
   * 牌序只在该花色内部重排（保留该花色原有最高分，只让目标大牌压过同门
   * 小牌），避免影响不同花色/任务之间的选择。仅作同门等价牌序偏好：
   * 本门含计分牌（猪/羊/变/红桃）或低牌有实质价值优势时不得强行抬高高牌。
   */
  SUIT_ORDER_TIE_BREAK: 0.25,
  /**
   * P-51 最小牌纪律：除想收全红/满贯、只剩羊要控牌、残局需要用最小牌
   * 脱手、或主动用最小牌给同伴卖货外，不轻易扔掉本门最小牌；最小牌
   * 应留作安全脱手或末张信号（S-25）。残局例外见 endgameMinimumShedAllowed。
   */
  MIN_CARD_HOLD: -16,
  LONG_SUIT_ENTRY: 15,
  LEAD_LIT_PENALTY: -120,
  /** Sheep is unlit/unknown: do not voluntarily open diamonds. */
  DIAMOND_UNKNOWN_SHEEP: -60,
  DIAMOND_UNKNOWN_SHEEP_WITH_CONTROL: -30,
  SHEEP_HIGHEST: 150,
  /** A non-highest sheep lead is a gift to the opponents. */
  SHEEP_NOT_HIGHEST: -200,
  /** Holding the pig or an under-length pig pen: do not open spades. */
  SPADE_OWN_PIG_LEAD: -90,
  SPADE_PIG_PEN_LEAD: -90,
  /**
   * P-35/P-51 waiting move: with the pig plus at least four spades, a low
   * spade lead no longer exposes the pig immediately (three spades remain to
   * duck with). It is a safe waiting lead that avoids cashing a suit where
   * both opponents are down to a singleton, which would hand them a void to
   * dump pigs/hearts onto later. Prefer it over spending the last control
   * card of a side suit merely to stay on lead.
   */
  WAITING_SMALL_SPADE: 50,
  /** Low diamonds without the sheep resolved are a gift of the lead/control. */
  DIAMOND_UNKNOWN_SHEEP_LOW: -60,
  PIG_PEN_LEAD: -90,
  /**
   * P-04/P-57 亮猪接线（V1.5.2 重写）：敌方亮猪后，这头猪早晚要落进我们队 —— 亮猪者
   * 只要在一墩黑桃里有人能赢，就会把♠Q 垫给赢家。真正可选的只是“由谁收”：
   *   - 我们自己收：自己这堆通常不带变压器，−200 按 ×1 记；
   *   - 让带亮变（×4）的同伴收：−200 会被放大成 −800。
   * 所以持♠K/♠A 时应**主动用猪圈把亮猪接过来**，而且越早越好（第一次有机会出黑桃
   * 就做），免得猪在中盘漂到同伴的 ×4 堆上：一旦亮猪者把♠Q 垫给带亮变的同伴，
   * −200 会被放大成 −800，远高于自己接猪的 ×1 成本。
   *
   * 例外：满贯路线要留 K/A；自己持亮变时收猪会被 ×4，交给同伴反而更便宜。
   *
   * 注意：这些分值只是解释/兜底。`play.ts` 的 `forcedPigPenCaptureCard` 会把
   * “敌方亮猪 + 己方有猪圈 + 第一张黑桃机会”锁成硬规则，避免被 ♦AK 示控、
   * 长套建立或首引方片闸门等启发式偶尔压过。
   */
  PIG_PEN_CAPTURE_LEAD: 130,
  /** 第一手就接猪，别拖到猪漂到同伴的倍率堆上。 */
  PIG_PEN_CAPTURE_FIRST_LEAD: 60,
  /** 跟黑桃时用♠K/♠A 把亮猪接过来。 */
  PIG_PEN_CAPTURE_FOLLOW: 110,
  /** 敌方亮猪未落、但亮猪者只剩♠Q 时，领小♠逼其自收窝猪 −400（优于自己接）。 */
  CHASE_PIG_SPADE_LEAD: 90,
  OWN_DANGER_PIG: -80,
  OWN_DANGER_HEART: -30,
  OWN_DANGER_SHEEP: 20,
  PARTNER_TAKE_PENALTY: -80,
  PARTNER_TAKE_SOFT_PENALTY: -40,
  /**
   * P-20 的镜像：手里红桃已占多数、后面几轮必然被红桃追着走时，继续让同伴
   * 收只会把负分摊到两家；不如现在用最小的赢张接过本墩，把负分集中到自己
   * 这堆，让同伴保持干净去领变压器。
   */
  CONCENTRATE_HEART_NEGATIVE: 60,
  WIN_NEGATIVE_PENALTY: -60,
  WIN_POSITIVE_BONUS: 40,
  DISCARD_SHEEP_TO_OPPONENT: -200,
  /**
   * Even when the projection leans toward partner, the sheep is a ~100-point
   * swing and keeping it costs nothing because another card can be shed. Only
   * a near-certain partner control makes discarding it worthwhile.
   */
  SHEEP_CAPTURE_RISK: -220,
  DISCARD_HEART_A_PROTECT: -30,
  /** Holding the sheep: win a non-negative trick back with a non-sheep card. */
  PROTECT_SHEEP_WIN: 50,
  /**
   * 后半副余牌若以红桃/猪等负分牌为主，非计分脱手张应优先扔大牌，不再
   * 机械保留中间张而把顶张拖到后面被迫收墩。
   */
  LATE_NEGATIVE_SHED: 10,
  LATE_NEGATIVE_SHED_STEP: 2,
  FIRST_HEART_COVER: 120,
  /**
   * 首次红桃领出时，自己持双大红桃（如 ♥Q/J）+ 小红桃脱手张且同伴尚未
   * 行动：打次大红桃（♥QJ 中打 ♥J）喂同伴，让同伴用 ♥K/A 收墩，自己保留
   * 最大红桃控制并保持捕获堆干净。
   */
  PARTNER_HEART_FEED: 60,
  /**
   * 残局持羊且另有低方片：直接领羊让同伴的高方片/♦A 收羊；先领低方片会
   * 让同伴把控制张浪费在无羊的墩上，之后羊反而被敌方大牌带走。
   */
  SHEEP_ENDGAME_HANDOFF: 90,
  ENDGAME_SHED: 10,
  /**
   * P-69 敌方全红已被同伴红桃破解后，公开最大的黑桃（♠K/♠A）不再有“控全红”
   * 价值，只是一张会被迫收墩的顶张。本墩已经确定不归我们时，趁现在垫掉它，
   * 避免下一墩被领出黑桃时被迫用顶张收下对手垫来的♥A/猪。经验：`1_1_2` 第3/4墩
   * 北家持♠K 却跟/垫小牌，第5墩被迫用♠K 收下西家垫的♥A。
   */
  DEAD_SPADE_BOSS_SHED: 34,
  /** Do not throw away a live diamond control under a trick already lost. */
  SHEEP_CONTROL_WASTE: -80,
  /**
   * The mirror reason on the card we should shed instead. A live lit sheep is
   * worth more than the small card's safe-exit convention: when the trick is
   * already lost and only one diamond above the sheep remains, dump the low
   * card and keep the control for the sheep capture.
   */
  SHEEP_CONTROL_KEEP_LOW: 60,
  /**
   * Positive remaining-goods pool: keep controls for a later sheep capture,
   * so the lowest cards are the preferred discards and boss cards are not shed.
   */
  POSITIVE_POOL_KEEP_LOW: 24,
  POSITIVE_POOL_KEEP_HIGH: -24,
  /**
   * Partner owns the transformer and is safe to take the lit sheep alone:
   * dump boss cards of the sheep suit, keep the low cards.
   */
  PARTNER_SHEEP_DUMP_HIGH: 24,
  PARTNER_SHEEP_KEEP_LOW: -24,
  /**
   * 亮变未落且能垫进本墩的敌方还在后面：本墩若由我方收下且吃掉负分，×4 会把
   * 负分放大。此时不要把“脱手大牌”当成收益，宁可让过。
   */
  LIT_TRANSFORMER_PENDING_RISK: -90,
  /**
   * 同伴已经/即将收下亮变（×4）：再往这墩垫猪或红桃，等于主动帮对手放大自家
   * 负分。即使任务计划要求卖货，也不能往 ×4 的同伴堆里送负分。
   */
  LIT_TRANSFORMER_PARTNER_DONATION: -150,
  /**
   * 敌方正在收全红：当前堆可能仍是负分，但全红成立后会翻正，亮变 ×4 会把
   * +200/+400 放大成灾难。必须压过“卖出亮变/脱手”的即时收益。
   */
  LIT_TRANSFORMER_FULL_RED_DONATION: -640,
} as const;

export const PLAY_PARAMETER_VERSION = 'V1.5.2-lite';

/**
 * Phase-1 dynamic-model decision weights.
 *
 * These are additive, bounded tie-break weights. They are not rules and cannot
 * override forced rules or task scores with a large margin. Keeping them here
 * makes the dynamic layer auditable and easy to disable.
 */
export const DYNAMIC_SCORE = {
  HARD_SAFE: 12,
  SOFT_SAFE: 4,
  HIGH_RISK: -10,
  CONTROL_LOSS: -14,
  KEY_CARD_RISK: -16,
  ROUTE_FLEX: 7,
  TRAP_DANGER: 8,
  MIN: -40,
  MAX: 40,
  /**
   * Phase-1 integration is intentionally a tie-break only. The dynamic layer
   * must never outvote an explicit hard rule or a large task/lookahead score.
   */
  TIE_BREAK_SCALE: 0.001,
} as const;

/** Lighting bias from the hand analyser; grading and posture still dominate. */
export const DYNAMIC_LIGHTING_WEIGHT = 0.5;
