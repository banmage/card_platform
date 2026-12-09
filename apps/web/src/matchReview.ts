import type { DealRecord, Seat } from '@card-platform/pig-domain';
import type { DealCorrection } from './dealAnnotations';
import type { CompletedMatchExport } from './dealReview';

/**
 * The deals/corrections that the review dialog should render.
 *
 * A live match always uses the controller's current deals and the localStorage
 * annotations of its own match key. A completed match uses its archived
 * snapshot and is read-only, because localStorage only keeps one correction set
 * at a time and switching matches must not overwrite the live one.
 */
export interface MatchReviewSource {
  readonly matchNumber: number;
  readonly matchKey: string | null;
  readonly deals: readonly DealRecord[];
  readonly humanSeats: readonly Seat[];
  /** Annotations captured when the match was archived. */
  readonly snapshotCorrections: readonly DealCorrection[];
  /** True when the reviewed match is not the live match. */
  readonly archived: boolean;
}

export interface MatchReviewInput {
  readonly selectedMatchNumber: number | null;
  readonly currentMatchNumber: number | null;
  readonly currentMatchKey?: string | null;
  readonly currentDeals: readonly DealRecord[];
  readonly currentHumanSeats?: readonly Seat[];
  readonly completedMatches: readonly CompletedMatchExport[];
}

/** Next 1-based 盘号 based on the archived matches, not on array length. */
export function nextMatchNumber(
  completedMatches: readonly Pick<CompletedMatchExport, 'matchNumber'>[],
): number {
  return completedMatches.reduce(
    (highest, match) => Math.max(highest, match.matchNumber),
    0,
  ) + 1;
}

/**
 * Resolve the selected 盘 to the data the review dialog should show. An unknown
 * or missing selection falls back to the live match so a stale selector value
 * never blanks the dialog.
 */
export function resolveMatchReview(input: MatchReviewInput): MatchReviewSource {
  const selected = input.completedMatches.find(
    (match) => match.matchNumber === input.selectedMatchNumber,
  );
  if (selected) {
    return {
      matchNumber: selected.matchNumber,
      matchKey: selected.matchKey,
      deals: selected.deals,
      humanSeats: selected.humanSeats,
      snapshotCorrections: selected.corrections,
      archived: selected.matchKey !== (input.currentMatchKey ?? null),
    };
  }

  const currentMatchNumber = input.currentMatchNumber ?? 1;
  return {
    matchNumber: currentMatchNumber,
    matchKey: input.currentMatchKey ?? null,
    deals: input.currentDeals,
    humanSeats: input.currentHumanSeats ?? [],
    snapshotCorrections: [],
    archived: false,
  };
}
