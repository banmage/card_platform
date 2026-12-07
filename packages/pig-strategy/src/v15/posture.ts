import { teamForSeat, type Seat, type TeamValues } from '@card-platform/pig-domain';
import {
  LATE_DEAL_NUMBER,
  STRATEGY_BUFFER_THRESHOLD,
  STRATEGY_DANGER_THRESHOLD,
  STRATEGY_SAFE_THRESHOLD,
  STRATEGY_SURGE_THRESHOLD,
} from './constants';

export type PostureKind =
  | 'OWN_DANGER'
  | 'OWN_BUFFER'
  | 'OPP_SURGE'
  | 'OPP_BUFFER'
  | 'OWN_SURGE'
  | 'OPP_DANGER'
  | 'OWN_SAFE'
  | 'OPP_SAFE'
  | 'EVEN';

export interface LightingPosture {
  readonly kind: PostureKind;
  readonly ownScore: number;
  readonly opponentScore: number;
  readonly lateDeal: boolean;
}

/**
 * Merge order is fixed by V1.5.1 §5.2:
 * own danger > opponent surge > opponent buffer > own surge >
 * opponent danger > own safe > opponent safe > even.
 */
export function evaluateLightingPosture(
  teamScores: TeamValues,
  seat: Seat,
  dealNumber: number,
): LightingPosture {
  const ownScore = teamScores[teamForSeat(seat)];
  const opponentScore = teamScores[teamForSeat(seat) === 'A' ? 'B' : 'A'];
  const own = band(ownScore);
  const opponent = band(opponentScore);

  let kind: PostureKind = 'EVEN';
  if (own === 'DANGER') kind = 'OWN_DANGER';
  else if (own === 'BUFFER') kind = 'OWN_BUFFER';
  else if (opponent === 'SURGE') kind = 'OPP_SURGE';
  else if (opponent === 'BUFFER') kind = 'OPP_BUFFER';
  else if (own === 'SURGE') kind = 'OWN_SURGE';
  else if (opponent === 'DANGER') kind = 'OPP_DANGER';
  else if (own === 'SAFE') kind = 'OWN_SAFE';
  else if (opponent === 'SAFE') kind = 'OPP_SAFE';

  return {
    kind,
    ownScore,
    opponentScore,
    lateDeal: dealNumber >= LATE_DEAL_NUMBER,
  };
}

type Band = 'DANGER' | 'BUFFER' | 'SURGE' | 'SAFE' | 'EVEN';

function band(score: number): Band {
  if (score <= STRATEGY_DANGER_THRESHOLD) return 'DANGER';
  if (score < STRATEGY_BUFFER_THRESHOLD) return 'BUFFER';
  if (score >= STRATEGY_SURGE_THRESHOLD) return 'SURGE';
  if (score > STRATEGY_SAFE_THRESHOLD) return 'SAFE';
  return 'EVEN';
}
