import {
  SEATS,
  SUITS,
  cardRank,
  cardSuit,
  isScoringCard,
  resolveTrickWinner,
  slamRoundScores,
  type CardCode,
  type Seat,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';

/**
 * Replay table header used by the deal-review dialog.
 *
 * The seven columns cover a full trick window for any leader: the first four
 * seats are 北→西→南→东, repeated once more so a trick led by 东 still has
 * room for the remaining three plays. This mirrors the archive replay format.
 */
export const PLAY_COLUMNS: readonly Seat[] = ['N', 'W', 'S', 'E', 'N', 'W', 'S'];

export interface PlayRowCell {
  readonly position: Seat;
  readonly card: CardCode | null;
}

export interface PlayRow {
  /** Zero-based trick index; the UI displays index + 1. */
  readonly index: number;
  readonly leader: Seat;
  readonly winner: Seat;
  readonly cells: readonly PlayRowCell[];
}

export interface PlayedCardsSource {
  readonly playedCards: readonly TrickPlay[];
}

/**
 * Build the per-trick replay matrix from a completed deal.
 *
 * Each trick starts at its leader's column and advances to the right in actual
 * play order, leaving unused columns empty. Only public post-deal records are
 * read; no hidden hand information is involved.
 */
export function buildPlayRows(deal: PlayedCardsSource | null | undefined): PlayRow[] {
  const plays = deal?.playedCards ?? [];
  const rows: PlayRow[] = [];
  for (let offset = 0; offset + 4 <= plays.length; offset += 4) {
    const trickPlays = plays.slice(offset, offset + 4);
    const leader = trickPlays[0].seat;
    const start = Math.max(0, PLAY_COLUMNS.indexOf(leader));
    const cells: PlayRowCell[] = PLAY_COLUMNS.map((position) => ({
      position,
      card: null,
    }));
    trickPlays.forEach((play, playIndex) => {
      const column = start + playIndex;
      if (column < cells.length) {
        cells[column] = { position: PLAY_COLUMNS[column], card: play.card };
      }
    });
    rows.push({
      index: rows.length,
      leader,
      winner: resolveTrickWinner(trickPlays),
      cells,
    });
  }
  return rows;
}

export interface DealRoundScoreSource {
  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly score: {
    readonly teams: TeamValues;
    readonly isSlam: boolean;
    readonly slamSeat: Seat | null;
    readonly slamAllLit: boolean;
  };
}

export interface DealRoundScore {
  /** 本副开始前的本局累计小分。 */
  readonly before: TeamValues;
  /** 本副对局分的变化量；后局总分 = 前局总分 + 本副小分。 */
  readonly deal: TeamValues;
  /** 本副结束后的本局累计小分。 */
  readonly after: TeamValues;
}

function applyDealScore(before: TeamValues, deal: DealRoundScoreSource): TeamValues {
  // A slam replaces the round total instead of adding to it (R-64/R-65).
  if (deal.score.isSlam && deal.score.slamSeat) {
    return slamRoundScores(deal.score.slamSeat, deal.score.slamAllLit);
  }
  return {
    A: before.A + deal.score.teams.A,
    B: before.B + deal.score.teams.B,
  };
}

/**
 * Rebuild the round-total progression for one deal.
 *
 * `DealRecord` only stores the settled deal itself, so replay the earlier deals
 * of the same round (from zero) to recover the before/after totals.
 */
export function buildDealRoundScore(
  deals: readonly DealRoundScoreSource[] | null | undefined,
  target: Pick<DealRoundScoreSource, 'roundNumber' | 'dealNumber'> | null | undefined,
): DealRoundScore | null {
  if (!target) return null;
  const roundDeals = [...(deals ?? [])]
    .filter((deal) => deal.roundNumber === target.roundNumber)
    .sort((left, right) => left.dealNumber - right.dealNumber);
  let before: TeamValues = { A: 0, B: 0 };
  for (const deal of roundDeals) {
    const after = applyDealScore(before, deal);
    if (deal.dealNumber === target.dealNumber) {
      return {
        before,
        // Keep before + deal === after for slam deals too, where the round
        // total is reset rather than accumulated.
        deal: {
          A: after.A - before.A,
          B: after.B - before.B,
        },
        after,
      };
    }
    before = after;
  }
  return null;
}

export interface CapturedCardsSource {
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
}

/**
 * List each seat's captured goods for the review dialog.
 *
 * "Goods" means every scoring card: pig, sheep, transformer and all hearts.
 * Plain non-scoring cards are intentionally omitted because they do not affect
 * the deal's score.
 */
export function buildSeatGoods(
  deal: CapturedCardsSource | null | undefined,
): Record<Seat, CardCode[]> {
  const result = {} as Record<Seat, CardCode[]>;
  for (const seat of SEATS) {
    result[seat] = [...(deal?.capturedCards[seat] ?? [])]
      .filter((card) => isScoringCard(card))
      .sort((left, right) => {
        const suitDiff = SUITS.indexOf(cardSuit(left)) - SUITS.indexOf(cardSuit(right));
        return suitDiff !== 0 ? suitDiff : cardRank(right) - cardRank(left);
      });
  }
  return result;
}
