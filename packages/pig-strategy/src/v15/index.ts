export {
  cardValue,
  isHighestRemaining,
  isTeammate,
  knownPlayedSet,
  knownTrickWinner,
  projectTrickWinner,
  remainingGoodsValue,
  trickRawValue,
  trickTeamValue,
  type TrickWinnerProjection,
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
export { chooseLightingV15, evaluateLightingV15, type LightingChoiceOptions } from './lighting';
export {
  defaultLightingExitTarget,
  estimateLightingExit,
} from './lightingExit';
export {
  choosePlayV15,
  choosePlayV15WithTrace,
  hasV15PlayFields,
  type PlayTrace,
} from './play';
export { evaluateLightingPosture } from './posture';
export {
  evaluateCardWithTaskPlan,
  TASK_SCORE,
  type TaskCardEvaluation,
} from './planner';
export {
  buildTaskPlan,
  formatTaskPlan,
  isOwnSellTaskKind,
  TASK_PRIORITY,
  TASK_RELEVANCE_THRESHOLD,
  type PlanTask,
  type TaskKind,
  type TaskPlan,
  type TaskStatus,
} from './tasks';
export { createV15CoreSession, V15_CORE_VERSION } from './session';
export {
  collectSignalLogsV15,
  passesSignalFreedomGate,
  V15_SIGNAL_SYSTEM,
  type SignalLogEntry,
} from './signals';
export type {
  HandStructure,
  LightGrade,
  LightingCandidate,
  LightingEvaluation,
  LightingExitEstimate,
  LightingExitRoute,
  LightingExitTarget,
} from './types';
export * from './dynamic';
