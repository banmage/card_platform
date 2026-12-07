export {
  cardValue,
  isHighestRemaining,
  isTeammate,
  knownPlayedSet,
  knownTrickWinner,
  trickRawValue,
  trickTeamValue,
} from './evaluate';
export {
  deriveAbSeed,
  runAbComparison,
  type AbAggregate,
  type AbMatchSummary,
  type AbOptions,
  type AbReport,
  type AbSeedResult,
} from './ab';
export { chooseLightingV15 } from './lighting';
export {
  choosePlayV15,
  choosePlayV15WithTrace,
  hasV15PlayFields,
  type PlayTrace,
} from './play';
export { evaluateLightingPosture } from './posture';
export { createV15CoreSession, V15_CORE_VERSION } from './session';
export {
  collectSignalLogsV15,
  passesSignalFreedomGate,
  type SignalLogEntry,
} from './signals';
export type { HandStructure, LightGrade, LightingCandidate, LightingEvaluation } from './types';
