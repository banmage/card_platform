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
  PIG_PEN_LEAD: -90,
  OWN_DANGER_PIG: -80,
  OWN_DANGER_HEART: -30,
  OWN_DANGER_SHEEP: 20,
  PARTNER_TAKE_PENALTY: -80,
  PARTNER_TAKE_SOFT_PENALTY: -40,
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
  FIRST_HEART_COVER: 120,
  ENDGAME_SHED: 10,
  /** Do not throw away a live diamond control under a trick already lost. */
  SHEEP_CONTROL_WASTE: -80,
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
} as const;

export const PLAY_PARAMETER_VERSION = 'V1.5.1-lite';
