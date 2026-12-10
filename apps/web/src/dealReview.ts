import {
  SEATS,
  SUITS,
  cardRank,
  cardSuit,
  isScoringCard,
  resolveTrickWinner,
  slamRoundScores,
  type CardCode,
  type DealRecord,
  type RevealedLight,
  type Seat,
  type TeamValues,
  type TrickPlay,
} from '@card-platform/pig-domain';
import type { DealCorrection } from './dealAnnotations';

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
  /** Zero-based index into the deal's `playedCards`; null for empty columns. */
  readonly playIndex: number | null;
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
      playIndex: null,
    }));
    trickPlays.forEach((play, playIndex) => {
      const column = start + playIndex;
      if (column < cells.length) {
        cells[column] = { position: PLAY_COLUMNS[column], card: play.card, playIndex: offset + playIndex };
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
  /** 本副开始前的累计小分；有值时作为该副的真实起点。 */
  readonly scoresBefore?: TeamValues;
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
 * `DealRecord` stores each deal's pre-deal total, so a single imported trial
 * deal keeps its own starting score instead of assuming the round began at 0.
 * Older callers without `scoresBefore` still fall back to the original
 * "replay from zero" behaviour.
 */
export function buildDealRoundScore(
  deals: readonly DealRoundScoreSource[] | null | undefined,
  target: Pick<DealRoundScoreSource, 'roundNumber' | 'dealNumber'> | null | undefined,
): DealRoundScore | null {
  if (!target) return null;
  const roundDeals = [...(deals ?? [])]
    .filter((deal) => deal.roundNumber === target.roundNumber)
    .sort((left, right) => left.dealNumber - right.dealNumber);
  const first = roundDeals[0];
  let before: TeamValues = first?.scoresBefore
    ? { ...first.scoresBefore }
    : { A: 0, B: 0 };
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

export interface DealExportSource extends DealRoundScoreSource {
  /** 本副开始前的累计小分；试打牌副直接沿用导入值。 */
  readonly scoresBefore?: TeamValues;
  readonly litCards: readonly RevealedLight[];
  readonly playedCards: readonly TrickPlay[];
}

export type DealExportScope =
  | {
    readonly kind: 'deal';
    readonly matchNumber: number;
    readonly roundNumber: number;
    readonly dealNumber: number;
  }
  | { readonly kind: 'round'; readonly matchNumber: number; readonly roundNumber: number }
  | { readonly kind: 'match'; readonly matchNumber: number };

/** 牌副编号：`盘号_局号_副号`，例如 `1_1_1`。 */
export function makeDealId(
  matchNumber: number,
  roundNumber: number,
  dealNumber: number,
): string {
  return `${matchNumber}_${roundNumber}_${dealNumber}`;
}

/** 墩编号：`牌副编号.两位墩号`，例如 `1_1_1.03`。 */
export function makeTrickId(dealId: string, trickNumber: number): string {
  return `${dealId}.${String(trickNumber).padStart(2, '0')}`;
}

export interface ExportedDeal {
  readonly dealId: string;
  readonly matchNumber: number;
  readonly roundNumber: number;
  readonly dealNumber: number;
  /** 本副亮牌前的本局累计小分。 */
  readonly scoresBefore: TeamValues;
  readonly litCards: ReadonlyArray<Pick<RevealedLight, 'seat' | 'card' | 'isAuto'>>;
  readonly playedCards: ReadonlyArray<Pick<TrickPlay, 'seat' | 'card'>>;
  /** Human correction annotations for this deal, ordered by play index. */
  readonly corrections: readonly ExportedCorrection[];
}

/**
 * A single human correction in the play-data export. The payload stays
 * self-describing so a training pipeline can use it without loading the UI
 * storage format.
 */
export interface ExportedCorrection {
  readonly dealId: string;
  readonly trickId: string;
  readonly playIndex: number;
  readonly trickNumber: number;
  readonly playInTrick: number;
  readonly seat: Seat;
  readonly originalCard: CardCode;
  readonly correctedCard: CardCode;
  readonly errorReason: string;
  readonly recommendationReason: string;
}

export interface DealExportData {
  /** Seat display names, team names and control type are declared first. */
  readonly seats: Readonly<
    Record<Seat, { readonly name: string; readonly team: string }>
  >;
  readonly scope: DealExportScope['kind'];
  /** 盘号（盘序号），用于导出编号。 */
  readonly matchNumber: number;
  readonly roundNumber?: number;
  readonly deals: readonly ExportedDeal[];
}

export interface DealExportOptions {
  /** Seats controlled by a human in the current match. */
  readonly humanSeats?: readonly Seat[];
  /** Human correction annotations loaded for the current match. */
  readonly corrections?: readonly DealCorrection[];
}

/**
 * A finished 盘 (match) snapshotted for play-data export. Only completed
 * matches can be exported so every 盘 always contains its full five rounds.
 */
export interface CompletedMatchExport {
  /** 1-based 盘号 within this browser session. */
  readonly matchNumber: number;
  /** Stable annotation key for this match. */
  readonly matchKey: string;
  readonly humanSeats: readonly Seat[];
  readonly deals: readonly DealRecord[];
  /** Corrections snapshotted when the match finished. */
  readonly corrections: readonly DealCorrection[];
}

const EXPORT_SEAT_NAMES: Readonly<Record<Seat, string>> = {
  E: '东家',
  S: '南家',
  W: '西家',
  N: '北家',
};

const EXPORT_SEAT_TEAMS: Readonly<Record<Seat, string>> = {
  E: 'B队',
  S: 'A队',
  W: 'B队',
  N: 'A队',
};

function exportSeat(seat: Seat, humanSeats: readonly Seat[]): { name: string; team: string } {
  return {
    name: `${EXPORT_SEAT_NAMES[seat]}（${humanSeats.includes(seat) ? '真人' : 'AI'}）`,
    team: EXPORT_SEAT_TEAMS[seat],
  };
}

/**
 * Build the raw play-data export for one deal, one round, or one whole match
 * (盘). A match export contains every completed deal of that 盘's five rounds.
 * The payload intentionally omits strategy recommendations, scores after the
 * deal, captured cards and hand breakdowns.
 */
export function buildDealExportData(
  deals: readonly DealExportSource[] | null | undefined,
  scope: DealExportScope,
  options: DealExportOptions = {},
): DealExportData {
  const humanSeats = options.humanSeats ?? [];
  const corrections = options.corrections ?? [];
  const matchNumber = scope.matchNumber;
  const sorted = [...(deals ?? [])].sort(
    (left, right) =>
      left.roundNumber - right.roundNumber || left.dealNumber - right.dealNumber,
  );
  const selected = sorted.filter((deal) => {
    if (scope.kind === 'match') return true;
    if (deal.roundNumber !== scope.roundNumber) return false;
    return scope.kind === 'round' || deal.dealNumber === scope.dealNumber;
  });
  return {
    seats: {
      E: exportSeat('E', humanSeats),
      S: exportSeat('S', humanSeats),
      W: exportSeat('W', humanSeats),
      N: exportSeat('N', humanSeats),
    },
    scope: scope.kind,
    matchNumber,
    ...(scope.kind === 'match' ? {} : { roundNumber: scope.roundNumber }),
    deals: selected.map((deal) => {
      const dealId = makeDealId(matchNumber, deal.roundNumber, deal.dealNumber);
      const roundScore = buildDealRoundScore(sorted, deal);
      return {
        dealId,
        matchNumber,
        roundNumber: deal.roundNumber,
        dealNumber: deal.dealNumber,
        scoresBefore: {
          ...(deal.scoresBefore ?? roundScore?.before ?? { A: 0, B: 0 }),
        },
        litCards: deal.litCards.map(({ seat, card, isAuto }) => ({ seat, card, isAuto })),
        playedCards: deal.playedCards.map(({ seat, card }) => ({ seat, card })),
        corrections: corrections
          .filter(
            (correction) =>
              correction.roundNumber === deal.roundNumber &&
              correction.dealNumber === deal.dealNumber,
          )
          .sort((left, right) => left.playIndex - right.playIndex)
          .map((correction) => ({
            dealId,
            trickId: makeTrickId(dealId, correction.trickNumber),
            playIndex: correction.playIndex,
            trickNumber: correction.trickNumber,
            playInTrick: correction.playInTrick,
            seat: correction.seat,
            originalCard: correction.originalCard,
            correctedCard: correction.correctedCard,
            errorReason: correction.errorReason,
            recommendationReason: correction.recommendationReason,
          })),
      };
    }),
  };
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
