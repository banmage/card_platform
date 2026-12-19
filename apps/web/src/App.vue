<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { HEART_A, PIG, SHEEP, TRANSFORMER, cardLabel, cardSuit, type CardCode, type Seat, type StrategySession } from '@card-platform/pig-domain';
import { MatchController, type ControlMode, type MatchGameState, type TrickPlay } from '@card-platform/pig-domain';
import { getLegalCards } from '@card-platform/pig-domain';
import { resolveStrategyImplementation } from '@card-platform/pig-strategy';
import type { ResolvedStrategy } from '@card-platform/strategy-runtime';
import PlayingCard from './components/PlayingCard.vue';
import Hand from './components/Hand.vue';
import CapturedCards from './components/CapturedCards.vue';
import SeatLitCards from './components/SeatLitCards.vue';
import TurnArrow from './components/TurnArrow.vue';
import DealDetailsDialog from './components/DealDetailsDialog.vue';
import DealSummary from './components/DealSummary.vue';
import MatchScoreBoard from './components/MatchScoreBoard.vue';
import PreviousTrickPreview from './components/PreviousTrickPreview.vue';
import DynamicAnalysisDialog from './components/DynamicAnalysisDialog.vue';
import DecisionTraceDialog from './components/DecisionTraceDialog.vue';
import StrategyPanel from './components/StrategyPanel.vue';
import StrategySystemsPanel from './components/StrategySystemsPanel.vue';
import SeatInfoTip from './components/SeatInfoTip.vue';
import TrainingPage from './TrainingPage.vue';
import type { TrainingReplayRequest } from './training';
import {
  dismissMigrationWarnings,
  exportLegacyStrategySystems,
  listStrategySystems,
  strategyMigrationState,
  strategyMigrationWarnings,
  strategySystemsRevision,
} from './strategySystems';
import {
  listSignalSystems,
  signalSystemsRevision,
} from './signalSystems';
import {
  createTeamMountedSession,
  previewTeamMount,
  signalModeLabel,
  signalMountOptions,
  type TeamMountPreview,
} from './mounting';
import { buildRecommendationDetail } from './recommendation';
import { isV2PlayDecisionTrace } from './decisionTrace';
import type { V2PlayDecisionTrace } from '@card-platform/pig-strategy';
import { buildDealRoundScore, type CompletedMatchExport } from './dealReview';
import { loadDealCorrections } from './dealAnnotations';
import { nextMatchNumber } from './matchReview';
import { parseTrialFile, type ImportedTrialFile } from './trialImport';
import { shouldRevealOtherSeatHands } from './fastFinishReveal';

const keyCards = [PIG, SHEEP, TRANSFORMER, HEART_A];
type AppRoute = 'home' | 'training';

function readRoute(): AppRoute {
  return window.location.hash === '#/training' ? 'training' : 'home';
}

const route = ref<AppRoute>(readRoute());
/** Home is split into the primary play view and secondary management views. */
type HomeView = 'play' | 'manage';
type ManageTab = 'systems' | 'parameters';
const homeView = ref<HomeView>('play');
const manageTab = ref<ManageTab>('systems');
const teamEditorOpen = ref(false);
/** True while the table is showing a replay launched from the training page. */
const trainingReplayActive = ref(false);
const trainingReplayLabel = ref('');
const requestedSeed = new URLSearchParams(window.location.search).get('seed') ?? undefined;

const migrationDetailsOpen = ref(false);

function openManage(tab: ManageTab = 'systems'): void {
  homeView.value = 'manage';
  manageTab.value = tab;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeManage(): void {
  homeView.value = 'play';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function downloadLegacyStrategySystems(): void {
  const raw = exportLegacyStrategySystems();
  if (!raw) return;
  const blob = new Blob([raw], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'strategy-systems-v1-backup.json';
  anchor.click();
  URL.revokeObjectURL(url);
}

function openTraining(): void {
  // A hidden table must not keep auto-playing while the training page is open.
  trialReplayPlaying.value = false;
  route.value = 'training';
  window.location.hash = '#/training';
}

function returnToTraining(): void {
  trainingReplayActive.value = false;
  trainingReplayLabel.value = '';
  returnToStart();
  route.value = 'training';
  window.location.hash = '#/training';
}

function closeTraining(): void {
  route.value = 'home';
  if (window.location.hash === '#/training') window.location.hash = '#/';
}

function onHashChange(): void {
  route.value = readRoute();
  if (route.value !== 'training') trainingReplayActive.value = false;
}

/**
 * Opens one completed training run as an in-place replay overlay. The training
 * page stays mounted with all results and expansion state intact underneath.
 * The replay uses the original hands, lighting, scores and play order; training
 * never re-decides during playback.
 */
function replayTrainingDeal(request: TrainingReplayRequest): void {
  trainingReplayActive.value = true;
  trainingReplayLabel.value = request.label;
  pendingTrialImport.value = {
    scope: 'deal',
    matchNumber: 1,
    deals: [request.deal],
  };
  void (async () => {
    await startTrial(0);
    // Skip the deal animation and start paused at the first recorded play, so
    // the user can inspect the hands before choosing to play the replay.
    stopDealAnimation();
    await seekTrialPlayback(0);
  })();
}
const requestedImplementation = resolveStrategyImplementation(import.meta.env.VITE_STRATEGY_IMPL);
const activeBinding = shallowRef<ResolvedStrategy | null>(null);
/**
 * Team-level strategy mounting. `inherit` keeps the previous single-strategy
 * behaviour, while `builtin:<impl>` and `system:<id>@<version>` mount a fresh
 * session per seat. NS and EW can pick the same system; sessions are never
 * shared, so a mirror self-play stays fair.
 */
const snStrategyMount = ref('inherit');
const ewStrategyMount = ref('inherit');
const snSignalMount = ref('inherit');
const ewSignalMount = ref('inherit');
const strategyMountOptions = computed(() => {
  void strategySystemsRevision.value;
  const options = [
    { value: 'inherit', label: '跟随策略设置（默认）' },
    { value: 'builtin:v15-core', label: '内置 v15-core' },
    { value: 'builtin:v2-core', label: '内置 v2-core（实验·内嵌约定）' },
    { value: 'builtin:baseline', label: '内置 baseline' },
  ];
  for (const system of listStrategySystems()) {
    for (const version of [...system.versions].reverse()) {
      options.push({
        value: `system:${system.id}@${version.version}`,
        label: `${system.name} · v${version.version}${version.source.kind === 'TRAINED' ? '（训练）' : ''}`,
      });
    }
  }
  return options;
});
const signalMountOptionList = computed(() => {
  void signalSystemsRevision.value;
  return signalMountOptions(listSignalSystems());
});
const snMountPreview = computed(() =>
  previewTeamMount(
    snStrategyMount.value,
    snSignalMount.value,
    activeBinding.value,
    requestedImplementation,
  ),
);
const ewMountPreview = computed(() =>
  previewTeamMount(
    ewStrategyMount.value,
    ewSignalMount.value,
    activeBinding.value,
    requestedImplementation,
  ),
);
const mountBlocked = computed(
  () => Boolean(snMountPreview.value.error || ewMountPreview.value.error),
);
const teamMountSummaries = computed(() => [
  {
    key: 'NS',
    label: '南北队',
    seats: 'S/N',
    preview: snMountPreview.value,
  },
  {
    key: 'EW',
    label: '东西队',
    seats: 'E/W',
    preview: ewMountPreview.value,
  },
]);

function strategyShortLabel(preview: TeamMountPreview): string {
  const id = preview.strategy.strategySystemId;
  if (preview.strategy.decisionPackage) {
    return `内置 ${id.replace('builtin:', '')} · 包 ${preview.strategy.decisionPackage.version}`;
  }
  if (id.startsWith('builtin:')) return id.replace('builtin:', '内置 ');
  return id;
}
/** Frozen at match start; later edits never change what this match used. */
const frozenTeamMounts = shallowRef<{ NS: TeamMountPreview; EW: TeamMountPreview } | null>(null);

watch(strategyMountOptions, (options) => {
  const values = new Set(options.map((option) => option.value));
  if (!values.has(snStrategyMount.value)) snStrategyMount.value = 'inherit';
  if (!values.has(ewStrategyMount.value)) ewStrategyMount.value = 'inherit';
});

watch(signalMountOptionList, (options) => {
  const values = new Set(options.map((option) => option.value));
  if (!values.has(snSignalMount.value)) snSignalMount.value = 'inherit';
  if (!values.has(ewSignalMount.value)) ewSignalMount.value = 'inherit';
});

/** Four independent sessions: S/N share a pairing, E/W share another. */
async function createMountedSeatStrategies(): Promise<Record<Seat, StrategySession>> {
  const [s, n, e, w] = await Promise.all([
    createTeamMountedSession(
      snStrategyMount.value,
      snSignalMount.value,
      activeBinding.value,
      requestedImplementation,
    ),
    createTeamMountedSession(
      snStrategyMount.value,
      snSignalMount.value,
      activeBinding.value,
      requestedImplementation,
    ),
    createTeamMountedSession(
      ewStrategyMount.value,
      ewSignalMount.value,
      activeBinding.value,
      requestedImplementation,
    ),
    createTeamMountedSession(
      ewStrategyMount.value,
      ewSignalMount.value,
      activeBinding.value,
      requestedImplementation,
    ),
  ]);
  frozenTeamMounts.value = { NS: s.preview, EW: e.preview };
  return { S: s.session, N: n.session, E: e.session, W: w.session };
}
const gameMode = ref<ControlMode>('HUMAN_SOUTH');
const matchController = shallowRef<MatchController | null>(null);
const gameState = shallowRef<MatchGameState | null>(null);
const selectedLighting = ref<CardCode[]>([]);
const prefilledLightingDeal = ref<string | null>(null);
const selectedPlayCard = ref<CardCode | null>(null);
const gameError = ref('');
const gameBusy = ref(false);
const dealing = ref(false);
const dealProgress = ref(0);
const autoPilot = ref(false);
const autoContinue = ref(false);
const fastFinishRunning = ref(false);
const showRecommendation = ref(true);
const detailsVisible = ref(false);
const previousPreviewOpen = ref(false);
const dynamicAnalysisVisible = ref(false);
const decisionTraceVisible = ref(false);
const matchKey = ref<string | null>(null);
/** 已打完的盘快照，供复盘“按盘导出”选择；只保存本次浏览器会话。 */
const completedMatches = ref<CompletedMatchExport[]>([]);
/** 当前盘的盘号；未打完时先占用“下一个盘号”。 */
const activeMatchNumber = ref<number | null>(null);
const matchMenuOpen = ref(false);
const importInput = ref<HTMLInputElement | null>(null);
const pendingTrialImport = shallowRef<ImportedTrialFile | null>(null);
const importPickerVisible = ref(false);
const importError = ref('');
/** 回放控制是否接管牌桌（暂停时仍为 true，避免 AI/人工插入动作）。 */
const trialReplayRunning = ref(false);
/** 回放是否正在自动推进。 */
const trialReplayPlaying = ref(false);
/** 当前回放位置：从本副第 0 手到第 52 手。 */
const trialReplayPosition = ref(0);
let trialReplayToken = 0;
let trialSeeking = false;
let advancingCpu = false;
let advancePending = false;
const AI_PLAY_DELAY_MS = 500;
const FAST_FINISH_CARD_DELAY_MS = 200;
const TRICK_DISPLAY_MS = 1_000;
const SINGLE_CARD_AUTO_MS = 300;
let dealTimer: number | undefined;
let singleCardTimer: number | undefined;
const DEAL_SEAT_ORDER: readonly Seat[] = ['S', 'E', 'N', 'W'];
const lastCompletedDeal = computed(() => {
  const deals = gameState.value?.deals ?? [];
  return deals.length > 0 ? deals[deals.length - 1] : null;
});
/**
 * A/B 队在本副产生的小分变化。普通副直接取本副团队分；满贯置分会重置
 * 本局累计，因此复用复盘口径的 after-before，避免结算卡显示为 0。
 */
const lastCompletedDealTeamScores = computed(() => {
  const deal = lastCompletedDeal.value;
  if (!deal) return null;
  return buildDealRoundScore(gameState.value?.deals, deal)?.deal ?? deal.score.teams;
});

/**
 * Only the most recent settled trick of the current deal is previewable.
 * `playedCards` also contains the in-progress trick, so subtract it first.
 * At the first trick of a deal this is null; never fall back to a previous deal.
 */
const previousTrick = computed<readonly TrickPlay[] | null>(() => {
  const state = gameState.value;
  if (!state) return null;
  const settledPlayCount = state.playedCards.length - state.currentTrick.length;
  const completedTricks = Math.floor(settledPlayCount / 4);
  if (completedTricks === 0) return null;
  return state.playedCards.slice((completedTricks - 1) * 4, completedTricks * 4);
});

const previousTrickNumber = computed(() => {
  const state = gameState.value;
  if (!state) return 0;
  return Math.floor((state.playedCards.length - state.currentTrick.length) / 4);
});

/** True when the table advances from DEAL_END without waiting for a click. */
const autoAdvanceDeal = computed(
  () => autoContinue.value || autoPilot.value,
);

function onAutoPilotChange(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    autoPilot.value = target.checked;
    if (autoPilot.value) selectedPlayCard.value = null;
  }
}

function onAutoContinueChange(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    autoContinue.value = target.checked;
  }
}

function onRecommendationChange(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) {
    showRecommendation.value = target.checked;
  }
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

function formatSignedScore(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

const legalHumanCards = computed(() => {
  const state = gameState.value;
  if (
    !state ||
    dealing.value ||
    fastFinishRunning.value ||
    state.fastFinish !== null ||
    state.phase !== 'PLAYING' ||
    state.mode !== 'HUMAN_SOUTH' ||
    state.turnSeat !== 'S' ||
    state.currentTrick.length >= 4
  ) {
    return [];
  }
  return getLegalCards(
    state.hand,
    state.currentTrick,
    state.litCards.map(({ card }) => card),
    state.firstLedSuitStatus,
  );
});
const humanLightableCards = computed(() =>
  gameState.value?.phase === 'LIGHTING' && !dealing.value
    ? keyCards.filter((card) => gameState.value?.hand.includes(card))
    : [],
);
const humanLightingPending = computed(() => {
  const state = gameState.value;
  return (
    !dealing.value &&
    state?.phase === 'LIGHTING' &&
    state.mode === 'HUMAN_SOUTH' &&
    !state.lightingStatus.some(({ seat, submitted }) => seat === 'S' && submitted)
  );
});
const humanHandInteractive = computed(() => {
  const state = gameState.value;
  if (
    !state ||
    dealing.value ||
    gameBusy.value ||
    autoPilot.value ||
    trialReplayRunning.value ||
    fastFinishRunning.value ||
    state.fastFinish !== null ||
    state.mode !== 'HUMAN_SOUTH'
  ) {
    return false;
  }
  if (state.phase === 'LIGHTING') return humanLightableCards.value.length > 0;
  return state.phase === 'PLAYING' && state.turnSeat === 'S';
});
const handSelectableCards = computed(() =>
  humanLightingPending.value ? humanLightableCards.value : legalHumanCards.value,
);
/**
 * R-28/R-30：某花色首次被领出的那一墩，该花色的已亮牌不能主动领出或跟出。
 * 领出时若过滤后没有任何合法领出牌（R-31 兜底），不标记禁出；
 * 跟牌时若手中该花色只剩这张亮牌，则强制跟出，不标记禁出；
 * 缺门垫牌不受此限制。
 */
const firstRoundBannedCards = computed<readonly CardCode[]>(() => {
  const state = gameState.value;
  if (!state || dealing.value || state.phase !== 'PLAYING' || state.mode !== 'HUMAN_SOUTH') return [];
  const lit = new Set(state.litCards.map(({ card }) => card));

  if (state.currentTrick.length === 0) {
    const canLeadAny = state.hand.some(
      (card) => !lit.has(card) || state.firstLedSuitStatus[cardSuit(card)] === 'LED',
    );
    if (!canLeadAny) return [];
    return state.hand.filter(
      (card) => lit.has(card) && state.firstLedSuitStatus[cardSuit(card)] === 'NOT_LED',
    );
  }

  const leadSuit = cardSuit(state.currentTrick[0].card);
  if (state.firstLedSuitStatus[leadSuit] !== 'NOT_LED') return [];
  const followingSuit = state.hand.filter((card) => cardSuit(card) === leadSuit);
  if (followingSuit.length === 0) return [];
  if (followingSuit.some((card) => !lit.has(card))) {
    return followingSuit.filter((card) => lit.has(card));
  }
  return [];
});
const handSelectedCards = computed<readonly CardCode[]>(() => {
  if (humanLightingPending.value) return selectedLighting.value;
  return selectedPlayCard.value === null ? [] : [selectedPlayCard.value];
});
const visibleSouthHand = computed(() => {
  const state = gameState.value;
  if (!state || state.mode !== 'HUMAN_SOUTH') return [];
  if (!dealing.value) return state.hand;
  return state.hand.slice(0, dealtCountFor('S'));
});
/**
 * 四 AI 观察模式：四家手牌可分别开牌/闭牌。
 * 默认只翻开南家，其他三家保持牌背；点按钮可单独观察。
 */
const fourAiSeatOpen = ref<Record<Seat, boolean>>({ S: true, E: false, N: false, W: false });
const fourAiActive = computed(() => gameState.value?.mode === 'FOUR_AI');
/** 快速收尾/自动打牌阶段：打开其他三家的手牌供观察。 */
const fastFinishReveal = computed(() =>
  shouldRevealOtherSeatHands(gameState.value, fastFinishRunning.value),
);
const otherSeatHandOpen = computed<Record<'E' | 'N' | 'W', boolean>>(() => ({
  N: fastFinishReveal.value || (fourAiActive.value && fourAiSeatOpen.value.N),
  W: fastFinishReveal.value || (fourAiActive.value && fourAiSeatOpen.value.W),
  E: fastFinishReveal.value || (fourAiActive.value && fourAiSeatOpen.value.E),
}));
/** 当前牌桌是否来自导入文件的独立试打。 */
const trialMode = computed(() => matchController.value?.trialMode === true);
/** 导入牌副是否带有可供「回放」使用的完整出牌顺序。 */
const trialReplayAvailable = computed(
  () => trialMode.value && (matchController.value?.trialReplayAvailable ?? false),
);
/** 当前导入牌副的总出牌数（通常为 52）。 */
const trialReplayPlayCount = computed(
  () => matchController.value?.trialReplayPlayCount ?? 0,
);
/** 回放控制条显示的当前位置；未进入回放时跟随当前已出牌数。 */
const trialReplayCursor = computed(() =>
  trialReplayRunning.value
    ? trialReplayPosition.value
    : (gameState.value?.playedCards.length ?? 0),
);
/** 当前副结束后是否还有可进入的下一副（试打到最后一副即为 false）。 */
const canAdvanceDeal = computed(() => {
  const phase = gameState.value?.phase;
  if (!phase) return false;
  return matchController.value?.canAdvanceDeal() ?? false;
});
function toggleSeatHand(seat: Seat): void {
  fourAiSeatOpen.value = {
    ...fourAiSeatOpen.value,
    [seat]: !fourAiSeatOpen.value[seat],
  };
}
const fourAiSeatHands = computed<Record<Seat, readonly CardCode[]>>(() => {
  const state = gameState.value;
  const controller = matchController.value;
  const read = (seat: Seat): readonly CardCode[] => {
    if (!state) return [];
    if (seat === 'S' && state.mode === 'HUMAN_SOUTH') return state.hand;
    const hand = controller?.handFor(seat) ?? [];
    return dealing.value ? hand.slice(0, dealtCountFor(seat)) : hand;
  };
  return { S: read('S'), E: read('E'), N: read('N'), W: read('W') };
});
const currentTrickNumber = computed(() => {
  const state = gameState.value;
  if (!state) return 1;
  return Math.min(Math.max(state.trickNumber, 1), 13);
});
const litCardCodes = computed(() => gameState.value?.litCards.map(({ card }) => card) ?? []);
const autoLitCardCodes = computed(
  () => gameState.value?.litCards.filter(({ isAuto }) => isAuto).map(({ card }) => card) ?? [],
);
const playedBySeat = computed(() => {
  const plays = gameState.value?.currentTrick ?? [];
  return Object.fromEntries(plays.map((play) => [play.seat, play.card])) as Partial<Record<'S' | 'E' | 'N' | 'W', CardCode>>;
});
const playOrderBySeat = computed(() => {
  const plays = gameState.value?.currentTrick ?? [];
  return Object.fromEntries(plays.map((play, index) => [play.seat, index + 1])) as Partial<
    Record<'S' | 'E' | 'N' | 'W', number>
  >;
});
const recommendedLighting = computed(() => {
  const state = gameState.value;
  if (!state || dealing.value || !humanLightingPending.value) return null;
  return matchController.value?.recommendHumanLighting() ?? null;
});
/**
 * Human-facing summary of the structured V1.8 lighting evaluation. The engine
 * still owns the decision; this only surfaces L-Grade, route, forced auto
 * reveal and the leading structural reason so the player can audit it.
 */
const lightingRecommendationView = computed(() => {
  const decision = recommendedLighting.value;
  const detail = decision?.evaluation;
  if (!decision || !detail || detail.candidates.length === 0) return null;
  const selected = new Set(decision.cards);
  const primary =
    detail.candidates.find(({ card }) => selected.has(card)) ??
    detail.candidates.find(
      ({ recommendation }) => recommendation === 'recommend' || recommendation === 'force',
    ) ??
    detail.candidates[0];
  const reason = (primary?.reasons ?? [])
    .filter(
      (line) =>
        !line.startsWith('档位') &&
        !line.startsWith('路线') &&
        !line.startsWith('姿态') &&
        !line.startsWith('否决码') &&
        !line.startsWith('五张套约定'),
    )
    .join('；');
  const cards = decision.cards.map((card) => cardLabel(card)).join('、');
  return {
    headline: decision.cards.length > 0 ? `AI 推荐亮 ${cards}` : 'AI 建议不亮',
    grade: detail.lGrade ? `L-${detail.lGrade}` : 'L-?',
    heuristic: detail.heuristic,
    reason,
    autoForced:
      detail.autoReveal.certainty === 'CERTAIN_AUTO'
        ? detail.autoReveal.forcedAutoCards.map((card) => cardLabel(card)).join('、')
        : '',
  };
});
/**
 * Recommendation plus optional structured trace for the current human turn.
 * The controller reuses the exact recommendation context, legal set and
 * legality assertion for both paths, so the UI can never see a different
 * decision than the plain recommendation.
 */
const humanPlayRecommendation = computed(() => {
  const state = gameState.value;
  if (
    !state ||
    state.phase !== 'PLAYING' ||
    state.mode !== 'HUMAN_SOUTH' ||
    state.turnSeat !== 'S' ||
    state.currentTrick.length >= 4
  ) {
    return null;
  }
  return matchController.value?.recommendHumanPlayWithTrace() ?? null;
});
const recommendedPlay = computed(() =>
  showRecommendation.value ? humanPlayRecommendation.value?.decision ?? null : null,
);
const recommendedTrace = computed<V2PlayDecisionTrace | null>(() => {
  const trace = humanPlayRecommendation.value?.trace;
  return isV2PlayDecisionTrace(trace) ? trace : null;
});
const recommendedHumanCard = computed(() => recommendedPlay.value?.card ?? null);
const recommendedPlayDetail = computed(() => {
  const state = gameState.value;
  const decision = recommendedPlay.value;
  return state && decision
    ? buildRecommendationDetail(state, decision, recommendedTrace.value)
    : null;
});

function isSeatTurn(seat: Seat): boolean {
  const state = gameState.value;
  return !!state &&
    state.phase === 'PLAYING' &&
    state.currentTrick.length < 4 &&
    state.turnSeat === seat;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

/** Invalidate any in-flight trial replay loop and let AI drivers stop. */
function cancelTrialReplay(): void {
  trialReplayToken += 1;
  trialReplayRunning.value = false;
  trialReplayPlaying.value = false;
}

async function waitForAiDriverToStop(): Promise<void> {
  while (advancingCpu) {
    await wait(20);
  }
}

async function waitForTrialSeekToFinish(): Promise<void> {
  while (trialSeeking) {
    await wait(10);
  }
}

async function settleDisplayedTrick(controller: MatchController): Promise<void> {
  if (matchController.value !== controller) return;
  if (gameState.value?.currentTrick.length !== 4) return;
  await nextTick();
  await wait(prefersReducedMotion() ? 120 : TRICK_DISPLAY_MS);
  if (matchController.value !== controller) return;
  await controller.settleCurrentTrick();
  refreshGameState();
}

async function playFastFinishTrick(controller: MatchController): Promise<void> {
  fastFinishRunning.value = true;
  for (let index = 0; index < 4; index += 1) {
    if (matchController.value !== controller || trialReplayRunning.value) {
      fastFinishRunning.value = false;
      return;
    }
    const state = gameState.value;
    if (!state || state.phase !== 'PLAYING' || state.currentTrick.length >= 4) {
      fastFinishRunning.value = false;
      return;
    }
    await wait(prefersReducedMotion() ? 80 : FAST_FINISH_CARD_DELAY_MS);
    if (matchController.value !== controller || trialReplayRunning.value) {
      fastFinishRunning.value = false;
      return;
    }
    await controller.advanceFastFinishCard();
    refreshGameState();
  }
  // Keep the fourth card visible for the same duration as a normal trick.
  await wait(prefersReducedMotion() ? 120 : TRICK_DISPLAY_MS);
  if (matchController.value !== controller || trialReplayRunning.value) {
    fastFinishRunning.value = false;
    return;
  }
  const state = gameState.value;
  if (!state || state.phase !== 'PLAYING' || state.currentTrick.length !== 4) {
    fastFinishRunning.value = false;
    return;
  }
  await controller.settleCurrentTrick();
  fastFinishRunning.value = false;
  refreshGameState();
}

async function advanceCpuUntilHuman(controller: MatchController): Promise<void> {
  if (advancingCpu) {
    advancePending = true;
    return;
  }
  advancingCpu = true;
  try {
    while (matchController.value === controller) {
      if (trialReplayRunning.value) break;
      while (dealing.value && matchController.value === controller) {
        await wait(80);
      }
      if (trialReplayRunning.value) break;

      const state = gameState.value;
      if (!state) break;
      if (state.phase === 'DEAL_END') {
        // Four-AI, auto-pilot and the explicit「自动续开」switch keep flowing;
        // a human table otherwise pauses here for the「下一副」button.
        if (!autoAdvanceDeal.value) break;
        // Imported trial play stops after the last file deal instead of looping.
        if (!controller.canAdvanceDeal()) break;
        await wait(AI_PLAY_DELAY_MS);
        if (trialReplayRunning.value) break;
        if (matchController.value !== controller) break;
        // The switch may have been turned off during the short display delay.
        if (gameState.value?.phase === 'DEAL_END' && !autoAdvanceDeal.value) break;
        await controller.advanceToNextDeal();
        refreshGameState();
        continue;
      }
      if (state.phase === 'PLAYING' && state.currentTrick.length === 0 && state.fastFinish !== null) {
        await playFastFinishTrick(controller);
        const after = gameState.value;
        if (!after || after.phase !== 'PLAYING' || after.fastFinish === null) {
          fastFinishRunning.value = false;
        }
        continue;
      }
      if (state.phase !== 'PLAYING' || state.currentTrick.length >= 4) break;
      if (state.mode === 'HUMAN_SOUTH' && state.turnSeat === 'S' && !autoPilot.value) break;

      await wait(AI_PLAY_DELAY_MS);
      if (trialReplayRunning.value) break;
      if (matchController.value !== controller) break;
      const current = gameState.value;
      if (!current || current.phase !== 'PLAYING' || current.currentTrick.length >= 4) break;

      if (current.mode === 'HUMAN_SOUTH' && current.turnSeat === 'S') {
        if (!autoPilot.value) break;
        const recommended = controller.recommendHumanCard();
        if (recommended === null) break;
        await controller.playHumanCard(recommended);
      } else {
        await controller.advanceAi();
      }

      if (matchController.value !== controller) break;
      refreshGameState();
      await settleDisplayedTrick(controller);
    }
  } finally {
    advancingCpu = false;
    if (advancePending) {
      advancePending = false;
      const current = matchController.value;
      if (current) void advanceCpuUntilHuman(current);
    }
  }
}

function dealtCountFor(seat: Seat): number {
  const state = gameState.value;
  if (!state) return 0;
  const total = state.handCounts[seat];
  if (!dealing.value) return total;
  const dealtBase = Math.floor(dealProgress.value / DEAL_SEAT_ORDER.length);
  const dealtExtra = dealProgress.value % DEAL_SEAT_ORDER.length;
  const seatIndex = DEAL_SEAT_ORDER.indexOf(seat);
  return Math.min(total, dealtBase + (seatIndex < dealtExtra ? 1 : 0));
}

function stopDealAnimation(): void {
  if (dealTimer !== undefined) {
    window.clearInterval(dealTimer);
    dealTimer = undefined;
  }
  dealing.value = false;
}

function stopSingleCardAutoPlay(): void {
  if (singleCardTimer !== undefined) {
    window.clearTimeout(singleCardTimer);
    singleCardTimer = undefined;
  }
}

function startDealAnimation(): void {
  stopDealAnimation();
  dealProgress.value = 0;
  if (prefersReducedMotion()) {
    dealProgress.value = 52;
    dealing.value = false;
    return;
  }
  dealing.value = true;
  dealTimer = window.setInterval(() => {
    dealProgress.value = Math.min(52, dealProgress.value + 2);
    if (dealProgress.value >= 52) stopDealAnimation();
  }, 35);
}

function handleHandCard(card: CardCode): void {
  const state = gameState.value;
  if (!state || !humanHandInteractive.value) return;
  if (state.phase === 'LIGHTING') {
    if (humanLightableCards.value.includes(card)) toggleLighting(card);
    return;
  }
  if (!legalHumanCards.value.includes(card)) return;
  selectedPlayCard.value = selectedPlayCard.value === card ? null : card;
}

function handleHandContextMenu(card: CardCode): void {
  if (selectedPlayCard.value !== card) return;
  if (!legalHumanCards.value.includes(card)) return;
  void playCard(card);
}

function handleHandDoubleClick(card: CardCode): void {
  if (!legalHumanCards.value.includes(card)) return;
  void playCard(card);
}

watch(legalHumanCards, (legal) => {
  if (selectedPlayCard.value !== null && !legal.includes(selectedPlayCard.value)) {
    selectedPlayCard.value = null;
  }
});

watch(
  () => {
    const state = gameState.value;
    return state ? `${state.roundNumber}-${state.dealNumber}` : null;
  },
  (key, previous) => {
    if (!key || previous === undefined) return;
    startDealAnimation();
  },
);

watch(
  () => [
    humanLightingPending.value,
    humanLightableCards.value.length,
    dealing.value,
    gameBusy.value,
    autoPilot.value,
  ] as const,
  ([pending, lightable, isDealing, busy, pilot]) => {
    if (!pending || isDealing || busy) return;
    if (pilot) {
      void submitAutoLighting();
      return;
    }
    if (lightable > 0) return;
    void submitLighting();
  },
  { flush: 'post' },
);

/**
 * Pre-select the strategy's recommended lights once per deal so the player can
 * confirm immediately. The guard key prevents re-selecting after the player
 * manually deselects a recommended card.
 */
watch(
  () => [
    humanLightingPending.value,
    humanLightableCards.value.length,
    dealing.value,
    gameBusy.value,
    autoPilot.value,
    `${gameState.value?.roundNumber ?? 0}-${gameState.value?.dealNumber ?? 0}`,
  ] as const,
  ([pending, lightable, isDealing, busy, pilot, key]) => {
    if (!pending || isDealing || busy || pilot || lightable === 0) return;
    if (prefilledLightingDeal.value === key) return;
    prefilledLightingDeal.value = key;
    const controller = matchController.value;
    if (controller?.trialMode) {
      // Trial play reproduces the imported lighting choice for the human seat.
      selectedLighting.value = controller
        .trialLightingCards('S')
        .filter((card) => humanLightableCards.value.includes(card));
      return;
    }
    const recommendation = recommendedLighting.value;
    selectedLighting.value = recommendation
      ? recommendation.cards.filter((card) => humanLightableCards.value.includes(card))
      : [];
  },
  { flush: 'post' },
);

watch(autoPilot, (enabled) => {
  if (!enabled) return;
  const controller = matchController.value;
  const state = gameState.value;
  if (!controller || !state) return;
  if (state.phase === 'LIGHTING') {
    void submitAutoLighting();
    return;
  }
  if (state.phase === 'PLAYING') void advanceCpuUntilHuman(controller);
});

/** Turning the switch on while a deal is already settled continues immediately. */
watch(autoContinue, (enabled) => {
  if (!enabled) return;
  const controller = matchController.value;
  const state = gameState.value;
  if (!controller || !state || state.phase !== 'DEAL_END') return;
  void advanceCpuUntilHuman(controller);
});

onBeforeUnmount(() => {
  stopDealAnimation();
  stopSingleCardAutoPlay();
  document.removeEventListener('click', handleDocumentClick);
  window.removeEventListener('hashchange', onHashChange);
});

onMounted(() => {
  document.addEventListener('click', handleDocumentClick);
  window.addEventListener('hashchange', onHashChange);
});

function handleDocumentClick(event: MouseEvent): void {
  if (!matchMenuOpen.value) return;
  const target = event.target;
  if (target instanceof Element && target.closest('.match-action-menu')) return;
  matchMenuOpen.value = false;
}

function refreshGameState(): void {
  gameState.value = matchController.value?.state ?? null;
}

/** Each completed 盘 is snapshotted once, even when the same seed is replayed. */
const archivedControllers = new WeakSet<MatchController>();
watch(
  () => gameState.value?.phase,
  (phase) => {
    if (phase !== 'MATCH_END') return;
    const state = gameState.value;
    const controller = matchController.value;
    const key = matchKey.value;
    if (!state || !controller || !key) return;
    if (archivedControllers.has(controller)) return;
    archivedControllers.add(controller);
    completedMatches.value = [
      ...completedMatches.value,
      {
        matchNumber: activeMatchNumber.value ?? nextMatchNumber(completedMatches.value),
        matchKey: key,
        humanSeats: [...controller.humanSeatList],
        deals: [...state.deals],
        corrections: loadDealCorrections(key),
      },
    ];
  },
);

/** The current match keeps its archived 盘号 after it finishes. */
const currentMatchNumber = computed(() => activeMatchNumber.value);
/** 整盘胜负文案：A/B 队获胜，无胜者时显示战平。 */
const matchWinnerText = computed(() => {
  const winner = gameState.value?.matchResult?.winner;
  if (winner === 'A') return 'A 队获胜！';
  if (winner === 'B') return 'B 队获胜！';
  return '双方战平';
});
const matchWinnerEmoji = computed(() =>
  gameState.value?.matchResult?.winner === 'A' || gameState.value?.matchResult?.winner === 'B'
    ? '🏆'
    : '🤝',
);
/** 下一盘号：当前盘归档后（或已归档的最后一盘之后）继续递增。 */
const nextMatch = computed(() => nextMatchNumber(completedMatches.value));

/** Scope human annotations to one match; seeded matches stay recoverable after reload. */
function createMatchKey(): string {
  if (requestedSeed) return `seed:${requestedSeed}`;
  const randomId =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `local:${randomId}`;
}

async function startMatch(): Promise<void> {
  const state = gameState.value;
  if (state && state.phase !== 'MATCH_END') {
    const confirmed = window.confirm(
      '当前盘尚未结束，开新盘会放弃本盘进度。确定继续吗？',
    );
    if (!confirmed) return;
  }
  gameError.value = '';
  gameBusy.value = true;
  trainingReplayActive.value = false;
  fastFinishRunning.value = false;
  cancelTrialReplay();
  stopDealAnimation();
  stopSingleCardAutoPlay();
  let controller: MatchController | null = null;
  try {
    const strategies = await createMountedSeatStrategies();
    controller = await MatchController.create({
      mode: gameMode.value,
      strategies,
      autoCompleteFastFinish: false,
      ...(requestedSeed ? { seed: requestedSeed } : {}),
    });
    matchController.value = controller;
    matchKey.value = createMatchKey();
    activeMatchNumber.value = nextMatchNumber(completedMatches.value);
    selectedLighting.value = [];
    prefilledLightingDeal.value = null;
    selectedPlayCard.value = null;
    fourAiSeatOpen.value = { S: true, E: false, N: false, W: false };
    autoContinue.value = gameMode.value === 'FOUR_AI';
    refreshGameState();
    if (gameState.value) startDealAnimation();
  } catch (error) {
    matchController.value = null;
    gameState.value = null;
    frozenTeamMounts.value = null;
    activeMatchNumber.value = null;
    gameError.value = error instanceof Error ? error.message : String(error);
  } finally {
    gameBusy.value = false;
  }
  if (controller && matchController.value === controller && gameState.value?.phase === 'PLAYING') {
    void advanceCpuUntilHuman(controller);
  }
}

function returnToStart(): void {
  cancelTrialReplay();
  stopDealAnimation();
  stopSingleCardAutoPlay();
  homeView.value = 'play';
  trainingReplayActive.value = false;
  matchController.value = null;
  gameState.value = null;
  frozenTeamMounts.value = null;
  matchKey.value = null;
  activeMatchNumber.value = null;
  selectedLighting.value = [];
  prefilledLightingDeal.value = null;
  selectedPlayCard.value = null;
  gameError.value = '';
  autoPilot.value = false;
  autoContinue.value = false;
  fastFinishRunning.value = false;
  detailsVisible.value = false;
  previousPreviewOpen.value = false;
  decisionTraceVisible.value = false;
  matchMenuOpen.value = false;
  importPickerVisible.value = false;
  pendingTrialImport.value = null;
  importError.value = '';
}

function startNewMatchFromMenu(): void {
  matchMenuOpen.value = false;
  void startMatch();
}

function chooseImportFile(): void {
  matchMenuOpen.value = false;
  importInput.value?.click();
}

function closeImportPicker(): void {
  importPickerVisible.value = false;
  pendingTrialImport.value = null;
  importError.value = '';
}

async function onImportFileChange(event: Event): Promise<void> {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  importError.value = '';
  trainingReplayActive.value = false;
  pendingTrialImport.value = null;
  try {
    const parsed = parseTrialFile(await file.text());
    if (parsed.deals.length === 1) {
      pendingTrialImport.value = parsed;
      await startTrial(0);
      return;
    }
    pendingTrialImport.value = parsed;
    importPickerVisible.value = true;
  } catch (error) {
    importError.value = error instanceof Error ? error.message : String(error);
    importPickerVisible.value = true;
  }
}

/**
 * Start independent trial play from one imported deal. Choosing an index plays
 * that deal and then continues in file order; each deal is rebuilt from its own
 * `scoresBefore`, so results never accumulate across deals.
 */
async function startTrial(startIndex: number): Promise<void> {
  const imported = pendingTrialImport.value;
  if (!imported || startIndex < 0 || startIndex >= imported.deals.length) return;
  const state = gameState.value;
  if (state && state.phase !== 'MATCH_END' && !trainingReplayActive.value) {
    const confirmed = window.confirm(
      '当前牌桌尚未结束，导入试打会放弃当前进度。确定继续吗？',
    );
    if (!confirmed) return;
  }
  gameError.value = '';
  importError.value = '';
  importPickerVisible.value = false;
  gameBusy.value = true;
  fastFinishRunning.value = false;
  cancelTrialReplay();
  stopDealAnimation();
  stopSingleCardAutoPlay();
  let controller: MatchController | null = null;
  try {
    const strategies = await createMountedSeatStrategies();
    controller = await MatchController.create({
      mode: gameMode.value,
      strategies,
      autoCompleteFastFinish: false,
      ...(requestedSeed ? { seed: requestedSeed } : {}),
      trial: { deals: imported.deals, startIndex },
    });
    matchController.value = controller;
    matchKey.value = `trial:${imported.matchNumber}:${Date.now().toString(36)}`;
    activeMatchNumber.value = null;
    selectedLighting.value = [];
    prefilledLightingDeal.value = null;
    selectedPlayCard.value = null;
    fourAiSeatOpen.value = { S: true, E: false, N: false, W: false };
    autoContinue.value = gameMode.value === 'FOUR_AI';
    autoPilot.value = false;
    refreshGameState();
    if (gameState.value) startDealAnimation();
    pendingTrialImport.value = null;
  } catch (error) {
    matchController.value = null;
    gameState.value = null;
    activeMatchNumber.value = null;
    gameError.value = error instanceof Error ? error.message : String(error);
  } finally {
    gameBusy.value = false;
  }
  if (controller && matchController.value === controller && gameState.value?.phase === 'PLAYING') {
    void advanceCpuUntilHuman(controller);
  }
}

function prepareTrialDealRestart(): void {
  stopSingleCardAutoPlay();
  selectedLighting.value = [];
  prefilledLightingDeal.value = null;
  selectedPlayCard.value = null;
  fastFinishRunning.value = false;
  gameError.value = '';
}

/** 重打：把当前导入牌副恢复到亮牌前，其他已完成牌副保持可复盘。 */
async function restartTrialDeal(): Promise<void> {
  const controller = matchController.value;
  if (!controller?.trialMode || dealing.value) return;
  cancelTrialReplay();
  await waitForAiDriverToStop();
  await waitForTrialSeekToFinish();
  if (matchController.value !== controller) return;
  prepareTrialDealRestart();
  trialReplayPosition.value = 0;
  gameBusy.value = true;
  try {
    controller.restartTrialDeal();
    refreshGameState();
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
    return;
  } finally {
    gameBusy.value = false;
  }
  if (matchController.value !== controller || !gameState.value) return;
  startDealAnimation();
  if (gameState.value.phase === 'PLAYING') {
    void advanceCpuUntilHuman(controller);
  }
}

/**
 * 回放控制：把当前导入牌副定位到第 `position` 手。
 *
 * 每次定位都由控制器从导入初始状态重建，因此后退同样是确定性的。
 * `shouldPlay` 为 true 时定位完成后自动开始推进。
 */
async function seekTrialPlayback(position: number, shouldPlay = false): Promise<boolean> {
  const controller = matchController.value;
  if (
    !controller?.trialMode ||
    !controller.trialReplayAvailable ||
    dealing.value ||
    trialSeeking
  ) {
    return false;
  }
  const total = controller.trialReplayPlayCount;
  const target = Math.max(0, Math.min(total, Math.trunc(position)));
  const token = ++trialReplayToken;
  trialSeeking = true;
  trialReplayPlaying.value = false;
  trialReplayRunning.value = true;
  // 回放拥有全部出牌权，停掉可能正在进行的托管自动出牌。
  autoPilot.value = false;
  await waitForAiDriverToStop();
  if (token !== trialReplayToken || matchController.value !== controller) {
    trialSeeking = false;
    return false;
  }

  prepareTrialDealRestart();
  try {
    await controller.seekTrialReplay(target);
    trialReplayPosition.value = target;
    refreshGameState();
    // At the settled end there is nothing left to control; release the table
    // so the normal「自动续开」/DEAL_END flow can resume.
    if (target >= total) trialReplayRunning.value = false;
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
    if (token === trialReplayToken) trialReplayRunning.value = false;
    return false;
  } finally {
    trialSeeking = false;
  }
  if (token !== trialReplayToken || matchController.value !== controller) return false;

  if (shouldPlay) {
    trialReplayPlaying.value = true;
    void runTrialPlaybackLoop(controller, token);
  }
  return true;
}

async function runTrialPlaybackLoop(
  controller: MatchController,
  token: number,
): Promise<void> {
  try {
    while (
      matchController.value === controller &&
      token === trialReplayToken &&
      trialReplayPlaying.value
    ) {
      const total = controller.trialReplayPlayCount;
      if (trialReplayPosition.value >= total) break;
      await wait(prefersReducedMotion() ? 80 : AI_PLAY_DELAY_MS);
      if (
        token !== trialReplayToken ||
        matchController.value !== controller ||
        !trialReplayPlaying.value
      ) {
        return;
      }
      const target = trialReplayPosition.value + 1;
      trialSeeking = true;
      try {
        await controller.seekTrialReplay(target);
        trialReplayPosition.value = target;
        refreshGameState();
      } finally {
        trialSeeking = false;
      }
    }
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (token === trialReplayToken) {
      trialReplayPlaying.value = false;
      if (trialReplayPosition.value >= controller.trialReplayPlayCount) {
        trialReplayRunning.value = false;
      }
    }
  }
}

/** ⏮ 回到本副开头（亮牌已按原结果应用，停在第一手）。 */
async function restartTrialPlayback(): Promise<void> {
  await seekTrialPlayback(0);
}

/** ◀ 后退一手并暂停。 */
async function stepTrialPlaybackBack(): Promise<void> {
  const current = trialReplayRunning.value
    ? trialReplayPosition.value
    : (gameState.value?.playedCards.length ?? 0);
  await seekTrialPlayback(current - 1);
}

/** ⏭ 前进一手并暂停。 */
async function stepTrialPlaybackForward(): Promise<void> {
  const current = trialReplayRunning.value
    ? trialReplayPosition.value
    : (gameState.value?.playedCards.length ?? 0);
  await seekTrialPlayback(current + 1);
}

/** ▶ / ⏸ 播放或暂停自动回放。 */
async function toggleTrialPlayback(): Promise<void> {
  const controller = matchController.value;
  if (
    !controller?.trialMode ||
    !controller.trialReplayAvailable ||
    dealing.value
  ) {
    return;
  }
  if (trialReplayPlaying.value) {
    trialReplayPlaying.value = false;
    return;
  }
  if (trialSeeking) return;
  const total = controller.trialReplayPlayCount;
  const current = trialReplayRunning.value
    ? trialReplayPosition.value
    : (gameState.value?.playedCards.length ?? 0);
  // 首次播放、播到结尾或尚未进入回放时，都从本副开头开始。
  if (!trialReplayRunning.value || current >= total) {
    await seekTrialPlayback(0, true);
    return;
  }
  trialReplayPlaying.value = true;
  void runTrialPlaybackLoop(controller, trialReplayToken);
}

function toggleLighting(card: CardCode): void {
  selectedLighting.value = selectedLighting.value.includes(card)
    ? selectedLighting.value.filter((selected) => selected !== card)
    : [...selectedLighting.value, card];
}

async function submitAutoLighting(): Promise<void> {
  const controller = matchController.value;
  const state = gameState.value;
  if (!controller || !state || !humanLightingPending.value || dealing.value || gameBusy.value) return;
  if (trialReplayRunning.value) return;
  gameError.value = '';
  gameBusy.value = true;
  try {
    const decision = controller.activeStrategy.chooseLighting(state.hand);
    controller.submitHumanLighting(decision.cards);
    selectedLighting.value = [];
    refreshGameState();
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
  } finally {
    gameBusy.value = false;
  }
  if (controller === matchController.value && gameState.value?.phase === 'PLAYING') {
    void advanceCpuUntilHuman(controller);
  }
}

async function submitLighting(cards: readonly CardCode[] = selectedLighting.value): Promise<void> {
  const controller = matchController.value;
  if (!controller || trialReplayRunning.value) return;
  gameError.value = '';
  gameBusy.value = true;
  try {
    controller.submitHumanLighting(cards);
    selectedLighting.value = [];
    refreshGameState();
    if (gameState.value?.phase === 'PLAYING') {
      await advanceCpuUntilHuman(controller);
    }
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
  } finally {
    gameBusy.value = false;
  }
}

async function playCard(card: CardCode): Promise<void> {
  const controller = matchController.value;
  if (!controller || trialReplayRunning.value) return;
  gameError.value = '';
  gameBusy.value = true;
  selectedPlayCard.value = null;
  stopSingleCardAutoPlay();
  try {
    await controller.playHumanCard(card);
    refreshGameState();
    await settleDisplayedTrick(controller);
    const phase = gameState.value?.phase;
    if (phase === 'PLAYING' || phase === 'DEAL_END') {
      await advanceCpuUntilHuman(controller);
    }
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
  } finally {
    gameBusy.value = false;
  }
}

async function continueToNextDeal(): Promise<void> {
  const controller = matchController.value;
  const state = gameState.value;
  if (!controller || !state || state.phase !== 'DEAL_END' || gameBusy.value) return;
  if (!controller.canAdvanceDeal()) return;
  cancelTrialReplay();
  gameError.value = '';
  gameBusy.value = true;
  selectedPlayCard.value = null;
  selectedLighting.value = [];
  prefilledLightingDeal.value = null;
  try {
    await controller.advanceToNextDeal();
    refreshGameState();
  } catch (error) {
    gameError.value = error instanceof Error ? error.message : String(error);
    return;
  } finally {
    gameBusy.value = false;
  }
  if (controller === matchController.value && gameState.value) {
    startDealAnimation();
    if (gameState.value.phase === 'PLAYING') {
      await advanceCpuUntilHuman(controller);
    }
  }
}

const singleLegalCardKey = computed(() => {
  const state = gameState.value;
  const legal = legalHumanCards.value;
  return [
    state?.phase ?? '',
    state?.turnSeat ?? '',
    state?.currentTrick.length ?? -1,
    legal.length === 1 ? legal[0] : '',
    gameBusy.value,
    dealing.value,
    autoPilot.value,
    trialReplayRunning.value,
  ].join(':');
});

watch(singleLegalCardKey, () => {
  stopSingleCardAutoPlay();
  const state = gameState.value;
  const legal = legalHumanCards.value;
  if (
    !state ||
    state.phase !== 'PLAYING' ||
    state.mode !== 'HUMAN_SOUTH' ||
    state.turnSeat !== 'S' ||
    legal.length !== 1 ||
    gameBusy.value ||
    dealing.value ||
    autoPilot.value ||
    trialReplayRunning.value
  ) {
    return;
  }

  const [card] = legal;
  singleCardTimer = window.setTimeout(() => {
    singleCardTimer = undefined;
    const currentLegal = legalHumanCards.value;
    if (
      gameState.value?.phase === 'PLAYING' &&
      gameState.value.mode === 'HUMAN_SOUTH' &&
      gameState.value.turnSeat === 'S' &&
      currentLegal.length === 1 &&
      currentLegal[0] === card &&
      !gameBusy.value &&
      !dealing.value &&
      !autoPilot.value &&
      !trialReplayRunning.value
    ) {
      void playCard(card);
    }
  }, SINGLE_CARD_AUTO_MS);
});

</script>

<template>
  <KeepAlive>
    <TrainingPage
      v-if="route === 'training'"
      :inert="trainingReplayActive || undefined"
      :aria-hidden="trainingReplayActive ? 'true' : undefined"
      @back="closeTraining"
      @replay="replayTrainingDeal"
    />
  </KeepAlive>
  <main
    v-if="route === 'home' || trainingReplayActive"
    class="page-shell"
    :class="{
      'has-four-ai': fourAiActive,
      'is-home': !gameState,
      'is-training-replay': trainingReplayActive,
    }"
  >
    <div v-if="trainingReplayActive" class="training-replay-bar" role="region" aria-label="训练回放">
      <div>
        <strong>训练回放</strong>
        <span>{{ trainingReplayLabel }}</span>
      </div>
      <button class="ghost-button" type="button" @click="returnToTraining">
        返回训练结果
      </button>
    </div>
    <header class="page-header" :class="{ 'has-game': gameState }">
      <div class="brand">
        <h1>
          <button
            class="brand-home-button"
            type="button"
            title="返回开始的设置页面"
            @click="returnToStart"
          >
            拱猪🐷GongZhu
          </button>
        </h1>
      </div>
      <div v-if="gameState" class="header-match-info" aria-live="polite">
        <strong class="header-match-number" :class="{ 'is-trial': trialMode }">
          {{ trialMode ? '试打' : `第 ${currentMatchNumber ?? 1} 盘` }}
        </strong>
        <strong>第 {{ gameState.roundNumber }} 局</strong>
        <span>第 {{ gameState.dealNumber }} 副</span>
        <span>第 {{ currentTrickNumber }} 墩</span>
      </div>
      <div v-else-if="homeView !== 'play'" class="home-nav" aria-label="主页导航">
        <button
          class="header-tool-button"
          type="button"
          @click="closeManage"
        >
          ← 返回开局
        </button>
      </div>
      <div v-if="gameState" class="header-actions">
        <button
          v-if="trainingReplayActive"
          class="header-tool-button"
          type="button"
          title="返回本次训练结果，训练状态已保留"
          @click="returnToTraining"
        >
          返回训练结果
        </button>
        <label
          class="pilot-switch"
          :class="{
            on: autoContinue,
          }"
          title="开启后本副结束不显示「下一副」，自动发下一副；四 AI 模式也可关闭后手动进入下一副"
        >
          <input
            type="checkbox"
            :checked="autoContinue"
            @change="onAutoContinueChange"
          >
          <span class="pilot-track" aria-hidden="true"><i /></span>
          <span>自动续开</span>
        </label>
        <label
          class="pilot-switch"
          :class="{ on: autoPilot || gameState.mode === 'FOUR_AI', disabled: gameState.mode === 'FOUR_AI' }"
          title="开启后南家也由 AI 自动出牌"
        >
          <input
            type="checkbox"
            :checked="autoPilot || gameState.mode === 'FOUR_AI'"
            :disabled="gameState.mode === 'FOUR_AI'"
            @change="onAutoPilotChange"
          >
          <span class="pilot-track" aria-hidden="true"><i /></span>
          <span>托管</span>
        </label>
        <label
          class="pilot-switch"
          :class="{
            on: showRecommendation && gameState.mode === 'HUMAN_SOUTH',
            disabled: gameState.mode === 'FOUR_AI',
          }"
          title="显示当前推荐出牌；推荐只读且不改变正式动作"
        >
          <input
            type="checkbox"
            :checked="showRecommendation"
            :disabled="gameState.mode === 'FOUR_AI'"
            @change="onRecommendationChange"
          >
          <span class="pilot-track" aria-hidden="true"><i /></span>
          <span>推荐</span>
        </label>
        <button
          class="header-tool-button"
          type="button"
          title="按盘查看已完成牌副、纠错标注与导出"
          :disabled="!lastCompletedDeal && completedMatches.length === 0"
          @click="detailsVisible = true"
        >
          打牌详情
        </button>
        <div class="match-action-menu">
          <button
            class="primary-button match-menu-trigger"
            type="button"
            :disabled="gameBusy"
            aria-haspopup="menu"
            :aria-expanded="matchMenuOpen"
            title="新建对局，或导入导出的牌局数据进行试打"
            @click.stop="matchMenuOpen = !matchMenuOpen"
          >
            {{ gameBusy ? '准备中' : '新建对局' }}
            <span class="match-menu-caret" aria-hidden="true">▾</span>
          </button>
          <div v-if="matchMenuOpen" class="match-menu-list" role="menu">
            <button type="button" role="menuitem" @click="startNewMatchFromMenu">
              新建对局
            </button>
            <button type="button" role="menuitem" @click="chooseImportFile">
              导入牌局
            </button>
          </div>
        </div>
      </div>
    </header>

    <div
      v-if="strategyMigrationState !== 'idle'"
      class="migration-banner"
      :class="strategyMigrationState === 'failed' ? 'is-warning' : 'is-info'"
      role="status"
    >
      <div>
        <strong>
          {{
            strategyMigrationState === 'failed'
              ? '旧版策略迁移失败，已回退到内置系统'
              : '已把旧版策略迁移到 v2，旧数据仍保留'
          }}
        </strong>
        <p v-if="strategyMigrationWarnings.length > 0">
          共 {{ strategyMigrationWarnings.length }} 条迁移告警
          <template v-if="strategyMigrationWarnings.length > 0">
            ：{{ strategyMigrationWarnings[0]?.message }}
            <template v-if="strategyMigrationWarnings.length > 1">…</template>
          </template>
        </p>
      </div>
      <div class="migration-actions">
        <button
          v-if="strategyMigrationWarnings.length > 0"
          class="inline-link"
          type="button"
          :aria-expanded="migrationDetailsOpen"
          @click="migrationDetailsOpen = !migrationDetailsOpen"
        >
          {{ migrationDetailsOpen ? '收起详情' : '查看详情' }}
        </button>
        <button
          v-if="exportLegacyStrategySystems()"
          class="ghost-button small"
          type="button"
          @click="downloadLegacyStrategySystems"
        >
          导出旧数据
        </button>
        <button class="inline-link" type="button" @click="dismissMigrationWarnings">
          关闭
        </button>
      </div>
      <ul v-if="migrationDetailsOpen" class="migration-details">
        <li v-for="(warning, index) in strategyMigrationWarnings" :key="`${warning.code}-${index}`">
          <code>{{ warning.code }}</code>
          {{ warning.systemId }}
          <template v-if="warning.version !== undefined">v{{ warning.version }}</template>
          · {{ warning.message }}
        </li>
      </ul>
    </div>

    <template v-if="!gameState && homeView === 'play'">
      <section class="welcome-panel" aria-labelledby="welcome-title">
        <div class="welcome-copy">
          <p class="section-label">固定五局 · 本地对战</p>
          <h2 id="welcome-title">开始一场拱猪</h2>
          <p class="welcome-lede">
            南家真人与三家 AI 对战，或运行四家 AI 自动对局。规则引擎统一处理亮牌、合法出牌、计分和盘终。
          </p>
          <p class="welcome-hint">
            点击「新建对局」后自动洗牌发牌，南家手牌会直接摊在牌桌上；出牌时先点击自己的手牌使其弹起，再右键打出，或直接双击出牌；变灰的牌当前不合法。
          </p>
          <p v-if="completedMatches.length > 0" class="welcome-history">
            本次会话已完成 {{ completedMatches.length }} 盘。新建对局将开始第 {{ nextMatch }} 盘；
            <button class="inline-review-link" type="button" @click="detailsVisible = true">
              按盘查看复盘
            </button>
            。
          </p>
        </div>
        <div class="match-start">
          <div class="start-primary">
            <p class="start-kicker">对局设置</p>
            <label>
              对局模式
              <select v-model="gameMode">
                <option value="HUMAN_SOUTH">南家真人 · 其余 AI</option>
                <option value="FOUR_AI">四家 AI 自动对局</option>
              </select>
            </label>
            <button
              class="primary-button"
              type="button"
              :disabled="gameBusy || mountBlocked"
              :title="mountBlocked ? '请先修复队伍配置中的信号挂载告警' : undefined"
              @click="startMatch"
            >
              {{
                gameBusy
                  ? '准备中…'
                  : completedMatches.length > 0
                    ? `开新盘（第 ${nextMatch} 盘）`
                    : '新建对局'
              }}
            </button>
          </div>

          <div class="team-config">
            <div class="team-config-head">
              <div>
                <strong>队伍挂载</strong>
                <span>南北 / 东西各自独立，开局后冻结</span>
              </div>
              <button
                class="inline-link"
                type="button"
                :aria-expanded="teamEditorOpen"
                @click="teamEditorOpen = !teamEditorOpen"
              >
                {{ teamEditorOpen ? '收起配置' : '调整配置' }}
              </button>
            </div>

            <div v-if="!teamEditorOpen" class="team-summary-table-wrap">
              <table class="team-summary-table" aria-label="队伍挂载摘要">
                <thead>
                  <tr>
                    <th>队伍</th>
                    <th>策略</th>
                    <th>信号</th>
                    <th>信号模式</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="team in teamMountSummaries" :key="team.key">
                    <td>
                      <strong>{{ team.label }}</strong>
                      <small>{{ team.seats }}</small>
                    </td>
                    <td>
                      {{ strategyShortLabel(team.preview) }} · v{{ team.preview.strategy.strategyVersion }}
                    </td>
                    <td>
                      {{ team.preview.signal.systemName }} · v{{ team.preview.signal.version.version }}
                    </td>
                    <td>
                      <span
                        class="signal-mode"
                        :class="{ 'is-hint': team.preview.snapshot?.hintMode === 'PUBLIC_HINTS' }"
                      >
                        {{ signalModeLabel(team.preview) }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div v-else class="team-editor">
              <fieldset class="team-mount-card">
                <legend>南北队（S/N）</legend>
                <label>
                  南北队策略（S/N）
                  <select v-model="snStrategyMount">
                    <option v-for="option in strategyMountOptions" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                </label>
                <label>
                  南北队信号（S/N）
                  <select v-model="snSignalMount">
                    <option v-for="option in signalMountOptionList" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                </label>
              </fieldset>
              <fieldset class="team-mount-card">
                <legend>东西队（E/W）</legend>
                <label>
                  东西队策略（E/W）
                  <select v-model="ewStrategyMount">
                    <option v-for="option in strategyMountOptions" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                </label>
                <label>
                  东西队信号（E/W）
                  <select v-model="ewSignalMount">
                    <option v-for="option in signalMountOptionList" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                </label>
              </fieldset>
            </div>

            <div v-if="snMountPreview.error || ewMountPreview.error" class="mount-alert" role="alert">
              <p v-if="snMountPreview.error" class="mount-error">南北队：{{ snMountPreview.error }}</p>
              <p v-if="ewMountPreview.error" class="mount-error">东西队：{{ ewMountPreview.error }}</p>
            </div>
            <div v-if="snMountPreview.warnings.length > 0 || ewMountPreview.warnings.length > 0" class="mount-alert is-warning" role="status">
              <p v-if="snMountPreview.warnings.length > 0">
                南北队告警：{{ snMountPreview.warnings.map((warning) => warning.message).join('；') }}
              </p>
              <p v-if="ewMountPreview.warnings.length > 0">
                东西队告警：{{ ewMountPreview.warnings.map((warning) => warning.message).join('；') }}
              </p>
            </div>

            <details class="mount-snapshot">
              <summary>查看本次挂载快照</summary>
              <div
                v-for="team in teamMountSummaries"
                :key="team.key"
                class="snapshot-row"
              >
                <strong>{{ team.label }}</strong>
                <template v-if="team.preview.snapshot">
                  <span>
                    策略 {{ team.preview.snapshot.strategySystemId }} v{{ team.preview.snapshot.strategyVersion }}
                    · {{ team.preview.snapshot.strategyConfigHash.slice(0, 12) }}
                  </span>
                  <span>
                    信号 {{ team.preview.snapshot.signalSystemId }} v{{ team.preview.snapshot.signalVersion }}
                    · {{ team.preview.snapshot.signalConfigHash.slice(0, 12) }}
                  </span>
                  <span>
                    {{ team.preview.snapshot.hintMode === 'NONE' ? '只记录' : '影响选牌' }} ·
                    有效信任 {{ Object.keys(team.preview.snapshot.effectiveTrust).length }} 项 ·
                    快照 {{ team.preview.snapshot.configurationHash.slice(0, 12) }}
                  </span>
                </template>
                <span v-else class="mount-error">{{ team.preview.error || '无法生成挂载快照' }}</span>
              </div>
            </details>
          </div>
        </div>
      </section>

      <section class="home-categories" aria-label="功能分类">
        <article class="home-category">
          <button class="home-category-button" type="button" @click="openManage('systems')">
            策略与信号
          </button>
          <p>策略决定怎么打，信号决定怎么读或表达；任何编辑都会生成新版本。</p>
        </article>
        <article class="home-category">
          <button class="home-category-button" type="button" @click="openManage('parameters')">
            策略配置
          </button>
          <p>维护参数包、Profile revision 与下局绑定，用于实验与快速调参。</p>
        </article>
        <article class="home-category">
          <button class="home-category-button" type="button" @click="openTraining">
            策略训练
          </button>
          <p>A/B 交换南北重打同一副牌，记录冻结的策略与信号快照。</p>
        </article>
        <article class="home-category">
          <button
            class="home-category-button"
            type="button"
            :disabled="gameBusy"
            title="选择导出的牌局 JSON，进行亮牌与出牌分析"
            @click="chooseImportFile"
          >
            牌局分析
          </button>
          <p>导入导出的牌局 JSON，进行亮牌与出牌分析。</p>
        </article>
      </section>
    </template>

    <section v-if="!gameState && homeView === 'manage'" class="manage-page" aria-labelledby="manage-title">
      <div class="manage-header">
        <div>
          <p class="section-label">SYSTEM MANAGEMENT</p>
          <h2 id="manage-title">系统管理</h2>
          <p>按功能分组：版本化策略与信号用于正式挂载，参数化策略用于实验绑定。</p>
        </div>
        <div class="manage-tabs" role="tablist" aria-label="系统管理分类">
          <button
            id="manage-tab-systems"
            class="manage-tab"
            :class="{ active: manageTab === 'systems' }"
            type="button"
            role="tab"
            :aria-selected="manageTab === 'systems'"
            aria-controls="manage-panel-systems"
            @click="manageTab = 'systems'"
          >
            版本化系统
          </button>
          <button
            id="manage-tab-parameters"
            class="manage-tab"
            :class="{ active: manageTab === 'parameters' }"
            type="button"
            role="tab"
            :aria-selected="manageTab === 'parameters'"
            aria-controls="manage-panel-parameters"
            @click="manageTab = 'parameters'"
          >
            参数化策略
          </button>
        </div>
      </div>
      <div
        v-show="manageTab === 'systems'"
        id="manage-panel-systems"
        role="tabpanel"
        aria-labelledby="manage-tab-systems"
      >
        <StrategySystemsPanel />
      </div>
      <div
        v-show="manageTab === 'parameters'"
        id="manage-panel-parameters"
        role="tabpanel"
        aria-labelledby="manage-tab-parameters"
      >
        <p class="manage-note">
          实验功能：这里维护参数包与 Profile revision。主页“跟随策略设置”会使用当前绑定的 Profile。
        </p>
        <StrategyPanel @update:binding="activeBinding = $event" />
      </div>
    </section>

    <section v-if="gameState" class="game-panel" aria-label="拱猪牌桌">
      <div
        class="card-table"
        :class="{ 'is-dealing': dealing, 'is-four-ai': fourAiActive, 'is-fast-finish-reveal': fastFinishReveal }"
        aria-label="牌桌座位"
      >
        <aside class="table-info" aria-label="对局比分与局数">
          <MatchScoreBoard
            :team-scores="gameState.teamScores"
            :rounds="gameState.rounds"
            :round-number="gameState.roundNumber"
            :phase="gameState.phase"
          />
        </aside>

        <div class="table-seat seat-north">
          <div class="seat-plate">
            <strong>北</strong>
            <SeatInfoTip
              v-if="frozenTeamMounts"
              seat="N"
              :preview="frozenTeamMounts.NS"
              :is-human="false"
              :card-count="dealtCountFor('N')"
            />
            <button
              v-if="fourAiActive"
              class="seat-reveal-toggle"
              type="button"
              :aria-pressed="fourAiSeatOpen.N"
              :title="fourAiSeatOpen.N ? '收起北家手牌，改为只看牌背' : '翻开北家手牌，观察具体持牌'"
              @click="toggleSeatHand('N')"
            >
              {{ fourAiSeatOpen.N ? '闭牌' : '开牌' }}
            </button>
          </div>
          <div class="seat-hand-row">
            <SeatLitCards
              :cards="gameState.litCards"
              seat="N"
              :played-cards="gameState.playedCards.map(({ card }) => card)"
            />
            <Hand
              :cards="otherSeatHandOpen.N ? fourAiSeatHands.N : []"
              :count="dealtCountFor('N')"
              :face-down="!otherSeatHandOpen.N"
              :back-size="fourAiActive || fastFinishReveal ? 'xxl' : 'xs'"
              position="N"
              :four-ai="fourAiActive || fastFinishReveal"
            />
            <CapturedCards :cards="gameState.capturedCards.N" :auto-lit-cards="autoLitCardCodes" :lit-cards="litCardCodes" />
          </div>
          <TurnArrow v-if="isSeatTurn('N')" position="N" />
        </div>

        <div class="table-seat seat-west">
          <div class="seat-plate">
            <strong>西</strong>
            <SeatInfoTip
              v-if="frozenTeamMounts"
              seat="W"
              :preview="frozenTeamMounts.EW"
              :is-human="false"
              :card-count="dealtCountFor('W')"
            />
            <button
              v-if="fourAiActive"
              class="seat-reveal-toggle"
              type="button"
              :aria-pressed="fourAiSeatOpen.W"
              :title="fourAiSeatOpen.W ? '收起西家手牌，改为只看牌背' : '翻开西家手牌，观察具体持牌'"
              @click="toggleSeatHand('W')"
            >
              {{ fourAiSeatOpen.W ? '闭牌' : '开牌' }}
            </button>
          </div>
          <SeatLitCards
            :cards="gameState.litCards"
            seat="W"
            :played-cards="gameState.playedCards.map(({ card }) => card)"
          />
          <div class="seat-hand-row">
            <Hand
              :cards="otherSeatHandOpen.W ? fourAiSeatHands.W : []"
              :count="dealtCountFor('W')"
              :face-down="!otherSeatHandOpen.W"
              :back-size="fourAiActive || fastFinishReveal ? 'xxl' : 'xs'"
              position="W"
              :four-ai="fourAiActive || fastFinishReveal"
            />
            <TurnArrow v-if="isSeatTurn('W')" position="W" />
          </div>
          <CapturedCards :cards="gameState.capturedCards.W" :auto-lit-cards="autoLitCardCodes" :lit-cards="litCardCodes" />
        </div>

        <div class="table-center">
          <template v-if="dealing">
            <div class="deck-stack" aria-hidden="true">
              <PlayingCard
                v-for="layer in 5"
                :key="layer"
                back
                size="lg"
                :style="{ transform: `translate(${layer * 2}px, ${-layer * 4}px)` }"
              />
            </div>
            <div class="deal-progress">
              <strong>{{ dealProgress }} / 52</strong>
              <div class="deal-bar"><i :style="{ width: `${(dealProgress / 52) * 100}%` }" /></div>
            </div>
          </template>

          <template v-else>
            <DealSummary
              v-if="gameState.phase === 'DEAL_END' && lastCompletedDeal"
              :deal="lastCompletedDeal"
              :team-scores="lastCompletedDealTeamScores"
            />
            <div v-if="gameState.phase === 'PLAYING'" class="trick-area">
              <div class="trick-slot slot-n" :style="{ zIndex: playOrderBySeat.N ?? 0 }">
                <PlayingCard
                  v-if="playedBySeat.N !== undefined"
                  :card="playedBySeat.N"
                  size="xxl"
                  :show-key-icon="litCardCodes.includes(playedBySeat.N ?? -1)"
                  :auto-lit="autoLitCardCodes.includes(playedBySeat.N ?? -1)"
                />
                <span v-if="playOrderBySeat.N" class="play-order">{{ playOrderBySeat.N }}</span>
              </div>
              <div class="trick-slot slot-w" :style="{ zIndex: playOrderBySeat.W ?? 0 }">
                <PlayingCard
                  v-if="playedBySeat.W !== undefined"
                  :card="playedBySeat.W"
                  size="xxl"
                  :show-key-icon="litCardCodes.includes(playedBySeat.W ?? -1)"
                  :auto-lit="autoLitCardCodes.includes(playedBySeat.W ?? -1)"
                />
                <span v-if="playOrderBySeat.W" class="play-order">{{ playOrderBySeat.W }}</span>
              </div>
              <div class="trick-slot slot-e" :style="{ zIndex: playOrderBySeat.E ?? 0 }">
                <PlayingCard
                  v-if="playedBySeat.E !== undefined"
                  :card="playedBySeat.E"
                  size="xxl"
                  :show-key-icon="litCardCodes.includes(playedBySeat.E ?? -1)"
                  :auto-lit="autoLitCardCodes.includes(playedBySeat.E ?? -1)"
                />
                <span v-if="playOrderBySeat.E" class="play-order">{{ playOrderBySeat.E }}</span>
              </div>
              <div class="trick-slot slot-s" :style="{ zIndex: playOrderBySeat.S ?? 0 }">
                <PlayingCard
                  v-if="playedBySeat.S !== undefined"
                  :card="playedBySeat.S"
                  size="xxl"
                  :show-key-icon="litCardCodes.includes(playedBySeat.S ?? -1)"
                  :auto-lit="autoLitCardCodes.includes(playedBySeat.S ?? -1)"
                />
                <span v-if="playOrderBySeat.S" class="play-order">{{ playOrderBySeat.S }}</span>
              </div>
            </div>
          </template>
        </div>

        <TurnArrow
          v-if="isSeatTurn('S') && gameState.mode === 'FOUR_AI'"
          position="S"
        />

        <div class="table-seat seat-east">
          <div class="seat-plate">
            <strong>东</strong>
            <SeatInfoTip
              v-if="frozenTeamMounts"
              seat="E"
              :preview="frozenTeamMounts.EW"
              :is-human="false"
              :card-count="dealtCountFor('E')"
            />
            <button
              v-if="fourAiActive"
              class="seat-reveal-toggle"
              type="button"
              :aria-pressed="fourAiSeatOpen.E"
              :title="fourAiSeatOpen.E ? '收起东家手牌，改为只看牌背' : '翻开东家手牌，观察具体持牌'"
              @click="toggleSeatHand('E')"
            >
              {{ fourAiSeatOpen.E ? '闭牌' : '开牌' }}
            </button>
          </div>
          <SeatLitCards
            :cards="gameState.litCards"
            seat="E"
            :played-cards="gameState.playedCards.map(({ card }) => card)"
          />
          <div class="seat-hand-row">
            <Hand
              :cards="otherSeatHandOpen.E ? fourAiSeatHands.E : []"
              :count="dealtCountFor('E')"
              :face-down="!otherSeatHandOpen.E"
              :back-size="fourAiActive || fastFinishReveal ? 'xxl' : 'xs'"
              position="E"
              :four-ai="fourAiActive || fastFinishReveal"
            />
            <TurnArrow v-if="isSeatTurn('E')" position="E" />
          </div>
          <CapturedCards :cards="gameState.capturedCards.E" :auto-lit-cards="autoLitCardCodes" :lit-cards="litCardCodes" />
        </div>

        <div class="south-area">
          <div class="south-hand-row">
            <SeatLitCards
              :cards="gameState.litCards"
              seat="S"
              :played-cards="gameState.playedCards.map(({ card }) => card)"
            />
            <Hand
              :cards="
                gameState.mode === 'HUMAN_SOUTH'
                  ? visibleSouthHand
                  : fourAiSeatOpen.S
                    ? fourAiSeatHands.S
                    : []
              "
              :count="fourAiActive ? dealtCountFor('S') : undefined"
              :face-down="fourAiActive && !fourAiSeatOpen.S"
              :back-size="fourAiActive ? 'xxl' : 'xs'"
              position="S"
              :four-ai="fourAiActive"
              :clickable="humanHandInteractive"
              :selectable="handSelectableCards"
              :selected="handSelectedCards"
              :lighting="humanLightingPending"
              :lit-cards="gameState.litCards.map(({ card }) => card)"
              :auto-lit-cards="autoLitCardCodes"
              :first-round-banned-cards="firstRoundBannedCards"
              :recommended-card="recommendedHumanCard"
              :recommendation="recommendedPlayDetail"
              @card-click="handleHandCard"
              @card-contextmenu="handleHandContextMenu"
              @card-dblclick="handleHandDoubleClick"
            />
            <CapturedCards :cards="gameState.capturedCards.S" :auto-lit-cards="autoLitCardCodes" :lit-cards="litCardCodes" />
          </div>
          <div class="south-meta">
            <div class="south-meta-center">
              <span class="seat-plate south-plate">
                <strong>南</strong>
                <SeatInfoTip
                  v-if="frozenTeamMounts"
                  seat="S"
                  :preview="frozenTeamMounts.NS"
                  :is-human="gameState.mode === 'HUMAN_SOUTH'"
                  :card-count="dealtCountFor('S')"
                />
                <button
                  v-if="fourAiActive"
                  class="seat-reveal-toggle"
                  type="button"
                  :aria-pressed="fourAiSeatOpen.S"
                  :title="fourAiSeatOpen.S ? '收起南家手牌，改为只看牌背' : '翻开南家手牌，观察具体持牌'"
                  @click="toggleSeatHand('S')"
                >
                  {{ fourAiSeatOpen.S ? '闭牌' : '开牌' }}
                </button>
              </span>
              <button
                v-if="humanLightingPending && humanLightableCards.length > 0"
                class="lighting-submit"
                type="button"
                :disabled="gameBusy || dealing || trialReplayRunning"
                @click="submitLighting()"
              >
                {{ selectedLighting.length > 0 ? '提交亮牌' : '不亮' }}
              </button>
              <button
                v-if="humanLightingPending && humanLightableCards.length > 0 && selectedLighting.length > 0"
                class="lighting-skip"
                type="button"
                :disabled="gameBusy || dealing || trialReplayRunning"
                @click="submitLighting([])"
              >
                不亮
              </button>
              <span v-if="humanLightingPending" class="turn-hint">
                <template v-if="lightingRecommendationView">
                  {{ lightingRecommendationView.headline }}
                  <span class="lighting-recommendation-grade">
                    {{ lightingRecommendationView.grade }}
                  </span>
                  <span v-if="lightingRecommendationView.heuristic" class="lighting-recommendation-heuristic">
                    启发式，未校准
                  </span>
                  <span
                    v-if="lightingRecommendationView.reason"
                    class="lighting-recommendation-reason"
                    :title="lightingRecommendationView.reason"
                  >
                    · {{ lightingRecommendationView.reason }}
                  </span>
                  <span v-if="lightingRecommendationView.autoForced" class="lighting-recommendation-auto">
                    · 全亮将自动补亮 {{ lightingRecommendationView.autoForced }}
                  </span>
                  <span class="lighting-recommendation-actions">
                    · 点击关键牌可调整；取消全部选择后可选“不亮”
                  </span>
                </template>
                <template v-else>
                  点击可亮的关键牌
                </template>
              </span>
              <span
                v-else-if="
                  gameState.mode === 'HUMAN_SOUTH' &&
                  gameState.phase === 'PLAYING' &&
                  gameState.turnSeat === 'S'
                "
                class="turn-hint"
              >
                轮到你出牌 · 点击选中后右键打出，或双击直接出牌
              </span>
              <span
                v-else-if="gameState.phase === 'PLAYING' && gameState.mode !== 'FOUR_AI'"
                class="muted-light"
              >
                等待 {{ gameState.turnSeat }} 家行动
              </span>
              <span
                v-else-if="gameState.phase === 'DEAL_END' && gameState.mode !== 'FOUR_AI'"
                class="turn-hint"
              >
                {{
                  !canAdvanceDeal
                    ? '导入试打结束：文件中的牌副已全部打完'
                    : autoAdvanceDeal
                      ? '本副结束，正在自动续开下一副…'
                      : '本副结束，点击右下方「下一副」继续'
                }}
              </span>
            </div>
            <div class="south-meta-actions">
              <button
                v-if="gameState.phase === 'DEAL_END' && !autoAdvanceDeal && canAdvanceDeal"
                class="next-deal-button"
                type="button"
                :disabled="gameBusy || dealing || trialReplayRunning"
                @click="continueToNextDeal"
              >
                下一副
              </button>
              <button
                v-if="
                  (gameState.phase === 'PLAYING' || gameState.phase === 'LIGHTING') &&
                  gameState.hand.length > 0
                "
                class="previous-deal-button dynamic-analysis-button"
                type="button"
                @click="dynamicAnalysisVisible = true"
              >
                动态分析
              </button>
              <button
                v-if="recommendedTrace"
                class="previous-deal-button decision-trace-button"
                type="button"
                @click="decisionTraceVisible = true"
              >
                V2 决策追踪
              </button>
              <div
                class="previous-deal-widget"
                @mouseenter="previousPreviewOpen = true"
                @mouseleave="previousPreviewOpen = false"
              >
                <button
                  class="previous-deal-button"
                  type="button"
                  :disabled="!previousTrick"
                  @focus="previousPreviewOpen = true"
                  @blur="previousPreviewOpen = false"
                >
                  查看上墩牌
                </button>
                <div v-if="previousPreviewOpen && previousTrick" class="previous-deal-popover">
                  <PreviousTrickPreview
                    :trick="previousTrick"
                    :lit-cards="gameState?.litCards ?? []"
                    :round-number="gameState?.roundNumber ?? 0"
                    :deal-number="gameState?.dealNumber ?? 0"
                    :trick-number="previousTrickNumber"
                  />
                </div>
              </div>
              <template v-if="trialMode">
                <div class="trial-playback" role="group" aria-label="导入牌副回放控制">
                  <span class="trial-playback-position" aria-live="polite">
                    {{ trialReplayCursor }} / {{ trialReplayPlayCount }}
                  </span>
                  <button
                    class="previous-deal-button trial-playback-button"
                    type="button"
                    :disabled="!trialReplayAvailable || gameBusy || dealing"
                    title="回到本副开头（单步定位）"
                    aria-label="回到本副开头"
                    @click="restartTrialPlayback"
                  >
                    ⏮
                  </button>
                  <button
                    class="previous-deal-button trial-playback-button"
                    type="button"
                    :disabled="
                      !trialReplayAvailable ||
                      gameBusy ||
                      dealing ||
                      trialReplayCursor <= 0
                    "
                    title="后退一手（单步）"
                    aria-label="后退一手"
                    @click="stepTrialPlaybackBack"
                  >
                    ◀
                  </button>
                  <button
                    class="previous-deal-button trial-playback-button trial-playback-toggle"
                    :class="{ 'is-playing': trialReplayPlaying }"
                    type="button"
                    :disabled="!trialReplayAvailable || gameBusy || dealing"
                    :aria-pressed="trialReplayPlaying"
                    :title="trialReplayPlaying ? '暂停连续回放' : '连续回放'"
                    :aria-label="trialReplayPlaying ? '暂停回放' : '播放回放'"
                    @click="toggleTrialPlayback"
                  >
                    {{ trialReplayPlaying ? '⏸' : '▶' }}
                  </button>
                  <button
                    class="previous-deal-button trial-playback-button"
                    type="button"
                    :disabled="
                      !trialReplayAvailable ||
                      gameBusy ||
                      dealing ||
                      trialReplayCursor >= trialReplayPlayCount
                    "
                    title="前进一手（单步）"
                    aria-label="前进一手"
                    @click="stepTrialPlaybackForward"
                  >
                    ⏭
                  </button>
                </div>
                <button
                  class="previous-deal-button trial-restart-button"
                  type="button"
                  :disabled="gameBusy || dealing"
                  title="把本副恢复到导入时的初始手牌并重新开始亮牌"
                  @click="restartTrialDeal"
                >
                  重打
                </button>
              </template>
            </div>
          </div>
        </div>

        <div v-if="gameState.phase === 'MATCH_END'" class="match-result-overlay">
          <div class="match-result-card">
            <p class="match-result-kicker">MATCH RESULT · 五局制</p>
            <h3 class="match-result-title">
              <span class="match-result-trophy" aria-hidden="true">{{ matchWinnerEmoji }}</span>
              <span>第 {{ currentMatchNumber ?? 1 }} 盘：{{ matchWinnerText }}</span>
            </h3>
            <div class="match-result-scoreboard">
              <MatchScoreBoard
                :team-scores="gameState.teamScores"
                :rounds="gameState.rounds"
                :round-number="gameState.roundNumber"
                :phase="gameState.phase"
              />
            </div>
            <div class="match-result-actions">
              <button class="primary-button" type="button" :disabled="gameBusy" @click="startMatch">
                开新盘（第 {{ nextMatch }} 盘）
              </button>
              <button class="ghost-button" type="button" @click="detailsVisible = true">
                查看本盘复盘
              </button>
              <button class="ghost-button" type="button" @click="returnToStart">
                返回开始页
              </button>
            </div>
          </div>
        </div>

        <p v-if="gameError" class="table-error" role="alert">{{ gameError }}</p>
      </div>
    </section>

    <footer v-if="!gameState" class="page-footer">
      <span>单机规则基线 · 固定五局</span>
      <span>单用户对局与四 AI 自动对弈共用规则核心</span>
    </footer>

    <input
      ref="importInput"
      class="visually-hidden"
      type="file"
      accept="application/json,.json"
      @change="onImportFileChange"
    >

    <div
      v-if="importPickerVisible"
      class="trial-import-backdrop"
      @click.self="closeImportPicker"
    >
      <section
        class="trial-import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trial-import-title"
      >
        <header class="trial-import-header">
          <p class="deal-dialog-kicker">导入试打</p>
          <h2 id="trial-import-title">
            {{ pendingTrialImport ? '选择起始牌副' : '无法读取文件' }}
          </h2>
        </header>

        <p v-if="importError" class="trial-import-error" role="alert">{{ importError }}</p>

        <template v-else-if="pendingTrialImport">
          <p class="trial-import-hint">
            每副牌都使用文件里记录的副前总分独立试打，试打结果不会累加到下一副，也不会修改导入数据。
          </p>
          <p class="trial-import-meta">
            范围：
            {{
              pendingTrialImport.scope === 'match'
                ? '整盘牌局'
                : pendingTrialImport.scope === 'round'
                  ? '整局（多副）'
                  : '单副牌'
            }}
            · 共 {{ pendingTrialImport.deals.length }} 副
          </p>
          <ul class="trial-deal-list">
            <li
              v-for="(deal, index) in pendingTrialImport.deals"
              :key="`${deal.roundNumber}-${deal.dealNumber}-${index}`"
              class="trial-deal-row"
            >
              <div class="trial-deal-copy">
                <strong>第 {{ deal.roundNumber }} 局 · 第 {{ deal.dealNumber }} 副</strong>
                <span>
                  副前总分 A {{ formatSignedScore(deal.scoresBefore.A) }} ·
                  B {{ formatSignedScore(deal.scoresBefore.B) }}
                </span>
              </div>
              <button
                class="primary-button"
                type="button"
                :disabled="gameBusy"
                @click="startTrial(index)"
              >
                {{ index === 0 ? '从头开始' : '从这副开始' }}
              </button>
            </li>
          </ul>
        </template>

        <footer class="trial-import-actions">
          <button class="header-tool-button" type="button" @click="chooseImportFile">
            重新选择文件
          </button>
          <button class="ghost-button" type="button" @click="closeImportPicker">
            取消
          </button>
        </footer>
      </section>
    </div>

    <DealDetailsDialog
      v-model="detailsVisible"
      :deals="gameState?.deals ?? []"
      :current-round-number="gameState?.roundNumber ?? null"
      :current-deal-number="gameState?.dealNumber ?? null"
      :human-seats="matchController?.humanSeatList ?? []"
      :match-key="matchKey"
      :current-match-number="currentMatchNumber"
      :completed-matches="completedMatches"
    />

    <DynamicAnalysisDialog
      v-model="dynamicAnalysisVisible"
      :state="gameState"
    />

    <DecisionTraceDialog
      v-model="decisionTraceVisible"
      :trace="recommendedTrace"
    />
  </main>
</template>
