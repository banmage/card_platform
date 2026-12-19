import type { MatchGameState } from '@card-platform/pig-domain';

/**
 * Whether the table is auto-playing the remainder of a deal (a seat is
 * unbeatable or all scoring cards have already been settled). During this
 * phase the other three seats' hands are opened for observation.
 *
 * `fastFinishRunning` keeps the reveal stable between tricks/cards, when the
 * controller's window-only `fastFinish` flag is temporarily null mid-trick.
 */
export function shouldRevealOtherSeatHands(
  state: Pick<MatchGameState, 'phase' | 'fastFinish'> | null | undefined,
  fastFinishRunning: boolean,
): boolean {
  if (!state || state.phase !== 'PLAYING') return false;
  return fastFinishRunning || state.fastFinish !== null;
}
