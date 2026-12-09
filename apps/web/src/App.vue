<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { HEART_A, PIG, SHEEP, TRANSFORMER, cardSuit, type CardCode, type Seat } from '@card-platform/pig-domain';
import { MatchController, type ControlMode, type MatchGameState, type TrickPlay } from '@card-platform/pig-domain';
import { getLegalCards } from '@card-platform/pig-domain';
import {
  createSessionFromResolvedStrategy,
  createStrategySession,
  resolveStrategyImplementation,
} from '@card-platform/pig-strategy';
import type { ResolvedStrategy } from '@card-platform/strategy-runtime';
import PlayingCard from './components/PlayingCard.vue';
import Hand from './components/Hand.vue';
import CapturedCards from './components/CapturedCards.vue';
import SeatLitCards from './components/SeatLitCards.vue';
import TurnArrow from './components/TurnArrow.vue';
import DealDetailsDialog from './components/DealDetailsDialog.vue';
import DealSummary from './components/DealSummary.vue';
import PreviousTrickPreview from './components/PreviousTrickPreview.vue';
import DynamicAnalysisDialog from './components/DynamicAnalysisDialog.vue';
import StrategyPanel from './components/StrategyPanel.vue';
import { buildRecommendationDetail } from './recommendation';
import { buildDealRoundScore, type CompletedMatchExport } from './dealReview';
import { loadDealCorrections } from './dealAnnotations';
import { nextMatchNumber } from './matchReview';

const keyCards = [PIG, SHEEP, TRANSFORMER, HEART_A];
const requestedSeed = new URLSearchParams(window.location.search).get('seed') ?? undefined;
const requestedImplementation = resolveStrategyImplementation(import.meta.env.VITE_STRATEGY_IMPL);
const activeBinding = shallowRef<ResolvedStrategy | null>(null);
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
const matchKey = ref<string | null>(null);
/** 已打完的盘快照，供复盘“按盘导出”选择；只保存本次浏览器会话。 */
const completedMatches = ref<CompletedMatchExport[]>([]);
/** 当前盘的盘号；未打完时先占用“下一个盘号”。 */
const activeMatchNumber = ref<number | null>(null);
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
const roundRows = computed(() =>
  Array.from({ length: 5 }, (_, index) => {
    const roundNumber = index + 1;
    return {
      roundNumber,
      record: gameState.value?.rounds.find((round) => round.roundNumber === roundNumber) ?? null,
    };
  }),
);

/** True when the table advances from DEAL_END without waiting for a click. */
const autoAdvanceDeal = computed(
  () => autoContinue.value || autoPilot.value || gameState.value?.mode === 'FOUR_AI',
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

function scoreSignClass(value: number): string {
  if (value > 0) return 'score-positive';
  if (value < 0) return 'score-negative';
  return 'score-zero';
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
const phaseLabel = computed(
  () =>
    ({
      LIGHTING: '亮牌阶段',
      PLAYING: '出牌阶段',
      DEAL_END: '本副结束',
      MATCH_END: '盘终结算',
    })[gameState.value?.phase ?? 'LIGHTING'],
);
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
const recommendedPlay = computed(() => {
  const state = gameState.value;
  if (
    !showRecommendation.value ||
    !state ||
    state.phase !== 'PLAYING' ||
    state.mode !== 'HUMAN_SOUTH' ||
    state.turnSeat !== 'S' ||
    state.currentTrick.length >= 4
  ) {
    return null;
  }
  return matchController.value?.recommendHumanPlayDecision() ?? null;
});
const recommendedHumanCard = computed(() => recommendedPlay.value?.card ?? null);
const recommendedPlayDetail = computed(() => {
  const state = gameState.value;
  const decision = recommendedPlay.value;
  return state && decision ? buildRecommendationDetail(state, decision) : null;
});
const lightingMatchesRecommendation = computed(() => {
  const recommended = recommendedLighting.value?.cards ?? [];
  if (recommended.length !== selectedLighting.value.length) return false;
  const selected = new Set(selectedLighting.value);
  return recommended.every((card) => selected.has(card));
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
    if (matchController.value !== controller) return;
    const state = gameState.value;
    if (!state || state.phase !== 'PLAYING' || state.currentTrick.length >= 4) return;
    await wait(prefersReducedMotion() ? 80 : FAST_FINISH_CARD_DELAY_MS);
    if (matchController.value !== controller) return;
    await controller.advanceFastFinishCard();
    refreshGameState();
  }
  // Keep the fourth card visible for the same duration as a normal trick.
  await wait(prefersReducedMotion() ? 120 : TRICK_DISPLAY_MS);
  if (matchController.value !== controller) return;
  const state = gameState.value;
  if (!state || state.phase !== 'PLAYING' || state.currentTrick.length !== 4) return;
  await controller.settleCurrentTrick();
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
      while (dealing.value && matchController.value === controller) {
        await wait(80);
      }

      const state = gameState.value;
      if (!state) break;
      if (state.phase === 'DEAL_END') {
        // Four-AI, auto-pilot and the explicit「自动续开」switch keep flowing;
        // a human table otherwise pauses here for the「下一副」button.
        if (!autoAdvanceDeal.value) break;
        await wait(AI_PLAY_DELAY_MS);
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
});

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
  fastFinishRunning.value = false;
  let controller: MatchController | null = null;
  try {
    const strategy = activeBinding.value
      ? await createSessionFromResolvedStrategy(activeBinding.value)
      : await createStrategySession(null, requestedImplementation);
    controller = await MatchController.create({
      mode: gameMode.value,
      strategy,
      autoCompleteFastFinish: false,
      ...(requestedSeed ? { seed: requestedSeed } : {}),
    });
    matchController.value = controller;
    matchKey.value = createMatchKey();
    activeMatchNumber.value = nextMatchNumber(completedMatches.value);
    selectedLighting.value = [];
    prefilledLightingDeal.value = null;
    selectedPlayCard.value = null;
    refreshGameState();
    if (gameState.value) startDealAnimation();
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

function returnToStart(): void {
  stopDealAnimation();
  stopSingleCardAutoPlay();
  matchController.value = null;
  gameState.value = null;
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
  if (!controller) return;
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
  if (!controller) return;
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
    autoPilot.value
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
      !autoPilot.value
    ) {
      void playCard(card);
    }
  }, SINGLE_CARD_AUTO_MS);
});

</script>

<template>
  <main class="page-shell">
    <header class="page-header" :class="{ 'has-game': gameState }">
      <div class="brand">
        <p class="eyebrow">GONGZHU · SINGLE PLAYER</p>
        <h1>拱猪单机版</h1>
      </div>
      <div v-if="gameState" class="header-match-info" aria-live="polite">
        <strong class="header-match-number">第 {{ currentMatchNumber ?? 1 }} 盘</strong>
        <span class="header-info-divider" aria-hidden="true">·</span>
        <strong>第 {{ gameState.roundNumber }} / 5 局</strong>
        <span>第 {{ gameState.dealNumber }} / {{ gameState.dealLimit }} 副</span>
        <span class="header-phase">{{ phaseLabel }}</span>
        <span class="header-message">{{ gameState.message }}</span>
      </div>
      <span v-else class="build-status">MVP 可玩</span>
      <div v-if="gameState" class="header-actions">
        <label
          class="pilot-switch"
          :class="{
            on: autoContinue || gameState.mode === 'FOUR_AI',
            disabled: gameState.mode === 'FOUR_AI',
          }"
          title="开启后本副结束不显示「下一副」，自动发下一副"
        >
          <input
            type="checkbox"
            :checked="autoContinue || gameState.mode === 'FOUR_AI'"
            :disabled="gameState.mode === 'FOUR_AI'"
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
        <button class="primary-button" type="button" :disabled="gameBusy" @click="startMatch">
          {{ gameBusy ? '准备中' : '新建对局' }}
        </button>
      </div>
    </header>

    <section v-if="!gameState" class="welcome-panel" aria-labelledby="welcome-title">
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
        <label>
          对局模式
          <select v-model="gameMode">
            <option value="HUMAN_SOUTH">南家真人 · 其余 AI</option>
            <option value="FOUR_AI">四家 AI 自动对局</option>
          </select>
        </label>
        <button class="primary-button" type="button" :disabled="gameBusy" @click="startMatch">
          {{
            gameBusy
              ? '准备中…'
              : completedMatches.length > 0
                ? `开新盘（第 ${nextMatch} 盘）`
                : '新建对局'
          }}
        </button>
      </div>
    </section>

    <section v-if="gameState" class="game-panel" aria-label="拱猪牌桌">
      <div class="card-table" :class="{ 'is-dealing': dealing }" aria-label="牌桌座位">
        <aside class="table-info" aria-label="对局比分与局数">
          <div class="score-board">
            <div class="score-board-row score-board-current">
              <span class="score-row-label score-row-label-empty" aria-hidden="true"></span>
              <span class="score-column-divider is-major" aria-hidden="true"></span>
              <div class="score-team team-a">
                <span class="score-team-name">A 队</span>
                <strong class="score-value" :class="scoreSignClass(gameState.teamScores.A)">
                  {{ formatSignedScore(gameState.teamScores.A) }}
                </strong>
              </div>
              <span class="score-column-divider" aria-hidden="true"></span>
              <div class="score-team team-b">
                <span class="score-team-name">B 队</span>
                <strong class="score-value" :class="scoreSignClass(gameState.teamScores.B)">
                  {{ formatSignedScore(gameState.teamScores.B) }}
                </strong>
              </div>
            </div>
            <div
              v-for="row in roundRows"
              :key="row.roundNumber"
              class="score-board-row score-board-round"
              :class="{ current: gameState.phase !== 'MATCH_END' && gameState.roundNumber === row.roundNumber }"
            >
              <span class="score-row-label">{{ row.roundNumber }}局</span>
              <span class="score-column-divider is-major" aria-hidden="true"></span>
              <div class="round-cell">
                <strong
                  v-if="row.record"
                  class="round-cell-score"
                  :class="scoreSignClass(row.record.scores.A)"
                >{{ formatSignedScore(row.record.scores.A) }}</strong>
                <strong v-else class="round-cell-score score-zero">—</strong>
                <span
                  v-if="row.record"
                  class="pig-icons"
                  :aria-label="`A 队第 ${row.roundNumber} 局 ${row.record.pigHeads.A} 个猪头`"
                >
                  <span
                    v-for="head in row.record.pigHeads.A"
                    :key="`a-${row.roundNumber}-${head}`"
                    aria-hidden="true"
                  >🐷</span>
                </span>
              </div>
              <span class="score-column-divider" aria-hidden="true"></span>
              <div class="round-cell">
                <strong
                  v-if="row.record"
                  class="round-cell-score"
                  :class="scoreSignClass(row.record.scores.B)"
                >{{ formatSignedScore(row.record.scores.B) }}</strong>
                <strong v-else class="round-cell-score score-zero">—</strong>
                <span
                  v-if="row.record"
                  class="pig-icons"
                  :aria-label="`B 队第 ${row.roundNumber} 局 ${row.record.pigHeads.B} 个猪头`"
                >
                  <span
                    v-for="head in row.record.pigHeads.B"
                    :key="`b-${row.roundNumber}-${head}`"
                    aria-hidden="true"
                  >🐷</span>
                </span>
              </div>
            </div>
          </div>
        </aside>

        <div class="table-seat seat-north">
          <div class="seat-plate">
            <strong>北</strong>
            <span>A 队 · AI</span>
            <span class="seat-count">{{ dealtCountFor('N') }} 张</span>
          </div>
          <div class="seat-hand-row">
            <SeatLitCards
              :cards="gameState.litCards"
              seat="N"
              :played-cards="gameState.playedCards.map(({ card }) => card)"
            />
            <Hand :cards="[]" :count="dealtCountFor('N')" face-down position="N" />
            <CapturedCards :cards="gameState.capturedCards.N" :auto-lit-cards="autoLitCardCodes" :lit-cards="litCardCodes" />
          </div>
          <TurnArrow v-if="isSeatTurn('N')" position="N" />
        </div>

        <div class="table-seat seat-west">
          <div class="seat-plate">
            <strong>西</strong>
            <span>B 队 · AI</span>
            <span class="seat-count">{{ dealtCountFor('W') }} 张</span>
          </div>
          <SeatLitCards
            :cards="gameState.litCards"
            seat="W"
            :played-cards="gameState.playedCards.map(({ card }) => card)"
          />
          <div class="seat-hand-row">
            <Hand :cards="[]" :count="dealtCountFor('W')" face-down position="W" />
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
            <span>B 队 · AI</span>
            <span class="seat-count">{{ dealtCountFor('E') }} 张</span>
          </div>
          <SeatLitCards
            :cards="gameState.litCards"
            seat="E"
            :played-cards="gameState.playedCards.map(({ card }) => card)"
          />
          <div class="seat-hand-row">
            <Hand :cards="[]" :count="dealtCountFor('E')" face-down position="E" />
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
              :cards="gameState.mode === 'HUMAN_SOUTH' ? visibleSouthHand : []"
              :count="gameState.mode === 'FOUR_AI' ? dealtCountFor('S') : undefined"
              :face-down="gameState.mode === 'FOUR_AI'"
              position="S"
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
                <span>{{ gameState.mode === 'FOUR_AI' ? 'A 队 · AI' : 'A 队 · 你' }}</span>
              </span>
              <span class="seat-count">{{ dealtCountFor('S') }} 张</span>
              <button
                v-if="humanLightingPending && humanLightableCards.length > 0"
                class="lighting-submit"
                type="button"
                :disabled="gameBusy || dealing"
                @click="submitLighting()"
              >
                {{ selectedLighting.length > 0 ? '提交亮牌' : '不亮' }}
              </button>
              <button
                v-if="humanLightingPending && humanLightableCards.length > 0 && selectedLighting.length > 0"
                class="lighting-skip"
                type="button"
                :disabled="gameBusy || dealing"
                @click="submitLighting([])"
              >
                不亮
              </button>
              <span v-if="humanLightingPending" class="turn-hint">
                {{
                  lightingMatchesRecommendation && selectedLighting.length > 0
                    ? '已按推荐预选亮牌，可点击调整；取消全部选择后可选择不亮'
                    : '点击可亮的关键牌'
                }}
              </span>
              <span v-else-if="gameState.phase === 'PLAYING' && gameState.turnSeat === 'S'" class="turn-hint">
                轮到你出牌 · 点击选中后右键打出，或双击直接出牌
              </span>
              <span v-else-if="gameState.phase === 'PLAYING'" class="muted-light">
                等待 {{ gameState.turnSeat }} 家行动
              </span>
              <span v-else-if="gameState.phase === 'DEAL_END'" class="turn-hint">
                {{
                  autoAdvanceDeal
                    ? '本副结束，正在自动续开下一副…'
                    : '本副结束，点击右下方「下一副」继续'
                }}
              </span>
            </div>
            <div class="south-meta-actions">
              <button
                v-if="gameState.phase === 'DEAL_END' && !autoAdvanceDeal"
                class="next-deal-button"
                type="button"
                :disabled="gameBusy || dealing"
                @click="continueToNextDeal"
              >
                下一副
              </button>
              <button
                v-if="gameState.phase === 'PLAYING' && gameState.hand.length > 0"
                class="previous-deal-button dynamic-analysis-button"
                type="button"
                @click="dynamicAnalysisVisible = true"
              >
                动态分析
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
            </div>
          </div>
        </div>

        <div v-if="gameState.phase === 'MATCH_END'" class="match-result-overlay">
          <div class="match-result-card">
            <p class="match-result-kicker">
              MATCH RESULT · 第 {{ currentMatchNumber ?? 1 }} 盘结束
            </p>
            <h3>{{ gameState.message }}</h3>
            <p>胜局：A 队 {{ gameState.wins.A }} · B 队 {{ gameState.wins.B }}</p>
            <p>最终猪头：A 队 {{ gameState.totalPigHeads.A }} · B 队 {{ gameState.totalPigHeads.B }}</p>
            <p v-if="gameState.lastRound">
              最后一局新增猪头：A 队 {{ gameState.lastRound.pigHeads.A }} · B 队 {{ gameState.lastRound.pigHeads.B }}；
              最后一局小分：A 队 {{ gameState.lastRound.scores.A }} · B 队 {{ gameState.lastRound.scores.B }}
            </p>
            <p v-if="gameState.matchResult">裁决依据：{{ gameState.matchResult.basis }}</p>
            <ol>
              <li v-for="round in gameState.rounds" :key="round.roundNumber">
                第 {{ round.roundNumber }} 局：{{ round.result }} · 猪头 {{ round.pigHeads.A }} : {{ round.pigHeads.B }} · 小分 {{ round.scores.A }} : {{ round.scores.B }}
                <span v-if="round.status.A || round.status.B">
                  · 状态 A {{ round.status.A ?? '-' }} / B {{ round.status.B ?? '-' }}
                </span>
              </li>
            </ol>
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

    <StrategyPanel v-if="!gameState" @update:binding="activeBinding = $event" />

    <footer v-if="!gameState" class="page-footer">
      <span>单机规则基线 · 固定五局</span>
      <span>单用户对局与四 AI 自动对弈共用规则核心</span>
    </footer>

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
  </main>
</template>
