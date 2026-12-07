import {
  EMPTY_FIRST_LED_STATUS,
  SEATS,
  cardSuit,
  getLegalCards,
  type CardCode,
  type FirstLedStatus,
  type RevealedLight,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';

/** Data needed to reconstruct the legal card set at every recorded play. */
export interface PlayChoiceSource {
  readonly originalHands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly litCards: readonly RevealedLight[];
  readonly playedCards: readonly TrickPlay[];
}

export interface PlayChoice {
  /** Zero-based index into the deal's `playedCards`. */
  readonly playIndex: number;
  /** One-based trick number. */
  readonly trickNumber: number;
  /** Zero-based position inside the trick. */
  readonly playInTrick: number;
  readonly seat: Seat;
  readonly card: CardCode;
  /** Every card that was legal for this seat at this moment. */
  readonly legalCards: readonly CardCode[];
  /** Legal cards other than the card that was actually played. */
  readonly alternatives: readonly CardCode[];
}

/**
 * Replay a completed deal and recover the legal card set for each play.
 *
 * Hands are rebuilt from `originalHands`; the played card is removed after its
 * turn, and the first-led-suit status flips when each trick settles. This is the
 * same legality source used by the live engine, so the offered alternatives
 * match what the player could actually have chosen.
 */
export function buildPlayChoices(deal: PlayChoiceSource | null | undefined): PlayChoice[] {
  if (!deal) return [];
  const hands = {} as Record<Seat, CardCode[]>;
  for (const seat of SEATS) hands[seat] = [...deal.originalHands[seat]];
  const litCards = deal.litCards.map(({ card }) => card);
  let firstLedSuitStatus: FirstLedStatus = { ...EMPTY_FIRST_LED_STATUS };
  let currentTrick: TrickPlay[] = [];

  return deal.playedCards.map((play, playIndex) => {
    const hand = hands[play.seat];
    let legalCards: CardCode[];
    try {
      legalCards =
        hand.length > 0
          ? getLegalCards(hand, currentTrick, litCards, firstLedSuitStatus)
          : [play.card];
    } catch {
      // Defensive fallback so an unexpected archive shape still renders.
      legalCards = [play.card];
    }
    if (!legalCards.includes(play.card)) legalCards = [...legalCards, play.card];

    hands[play.seat] = hand.filter((card) => card !== play.card);
    currentTrick = [...currentTrick, play];
    if (currentTrick.length === 4) {
      const leadSuit = cardSuit(currentTrick[0].card);
      if (firstLedSuitStatus[leadSuit] === 'NOT_LED') {
        firstLedSuitStatus = { ...firstLedSuitStatus, [leadSuit]: 'LED' };
      }
      currentTrick = [];
    }

    return {
      playIndex,
      trickNumber: Math.floor(playIndex / 4) + 1,
      playInTrick: playIndex % 4,
      seat: play.seat,
      card: play.card,
      legalCards,
      alternatives: legalCards.filter((card) => card !== play.card),
    };
  });
}

/** A human correction attached to one recorded play. */
export interface DealCorrection {
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly playIndex: number;
  readonly trickNumber: number;
  readonly playInTrick: number;
  readonly seat: Seat;
  readonly originalCard: CardCode;
  readonly correctedCard: CardCode;
  readonly errorReason: string;
  readonly recommendationReason: string;
}

export function makeCorrectionKey(
  roundNumber: number,
  dealNumber: number,
  playIndex: number,
): string {
  return `${roundNumber}:${dealNumber}:${playIndex}`;
}

/**
 * Replace any earlier annotation for the same play. Corrections are append-only
 * as a dataset, but the local review UI keeps one current annotation per play so
 * a mistyped note can be fixed before it is exported.
 */
export function upsertDealCorrection(
  corrections: readonly DealCorrection[],
  correction: DealCorrection,
): DealCorrection[] {
  const key = makeCorrectionKey(
    correction.roundNumber,
    correction.dealNumber,
    correction.playIndex,
  );
  return [
    ...corrections.filter(
      (existing) =>
        makeCorrectionKey(existing.roundNumber, existing.dealNumber, existing.playIndex) !== key,
    ),
    correction,
  ].sort(
    (left, right) =>
      left.roundNumber - right.roundNumber ||
      left.dealNumber - right.dealNumber ||
      left.playIndex - right.playIndex,
  );
}

/** Return the current annotation for one play, if any. */
export function findDealCorrection(
  corrections: readonly DealCorrection[],
  roundNumber: number,
  dealNumber: number,
  playIndex: number,
): DealCorrection | null {
  return (
    corrections.find(
      (correction) =>
        correction.roundNumber === roundNumber &&
        correction.dealNumber === dealNumber &&
        correction.playIndex === playIndex,
    ) ?? null
  );
}

interface StoredCorrections {
  readonly matchKey: string;
  readonly corrections: readonly DealCorrection[];
}

const STORAGE_KEY = 'gongzhu:deal-corrections:v1';

function isDealCorrection(value: unknown): value is DealCorrection {
  if (typeof value !== 'object' || value === null) return false;
  const correction = value as Partial<DealCorrection>;
  return (
    Number.isInteger(correction.roundNumber) &&
    Number.isInteger(correction.dealNumber) &&
    Number.isInteger(correction.playIndex) &&
    typeof correction.originalCard === 'number' &&
    typeof correction.correctedCard === 'number' &&
    typeof correction.errorReason === 'string' &&
    typeof correction.recommendationReason === 'string'
  );
}

/**
 * Corrections are scoped to one match key so a new match never inherits stale
 * annotations. A seed-based match key also makes annotations recoverable after
 * reloading the same reproducible deal.
 */
export function loadDealCorrections(matchKey: string | null | undefined): DealCorrection[] {
  if (!matchKey) return [];
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return [];
    const stored = JSON.parse(raw) as Partial<StoredCorrections>;
    if (stored.matchKey !== matchKey || !Array.isArray(stored.corrections)) return [];
    return stored.corrections.filter(isDealCorrection).map((correction) => ({ ...correction }));
  } catch {
    return [];
  }
}

export function saveDealCorrections(
  matchKey: string | null | undefined,
  corrections: readonly DealCorrection[],
): void {
  if (!matchKey) return;
  try {
    const stored: StoredCorrections = { matchKey, corrections };
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Annotation persistence is best-effort; export still works in memory.
  }
}
