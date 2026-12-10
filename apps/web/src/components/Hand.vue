<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { HAND_SUIT_ORDER, KEY_CARD_NAMES, cardLabel, cardRank, cardSuit, isKeyCard, type CardCode, type Seat } from '@card-platform/pig-domain';
import PlayingCard from './PlayingCard.vue';
import TurnArrow from './TurnArrow.vue';
import type { RecommendationDetail } from '../recommendation';

const props = withDefaults(
  defineProps<{
    cards: readonly CardCode[];
    /** 显示牌背（其他座位 / 四 AI 模式） */
    faceDown?: boolean;
    /** 牌背数量；未提供时使用 cards.length */
    count?: number;
    /** 牌背尺寸；四 AI 观察模式会放大 */
    backSize?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
    /** 四 AI 观察模式：使用统一的自适应牌面尺寸 */
    fourAi?: boolean;
    position?: Seat;
    clickable?: boolean;
    /** 当前可点击的牌；为空表示没有可点击的牌 */
    selectable?: readonly CardCode[];
    /** 亮牌阶段已选中的牌 */
    selected?: readonly CardCode[];
    /** 亮牌选择模式 */
    lighting?: boolean;
    /** 本副已经公开的亮牌 */
    litCards?: readonly CardCode[];
    /** 本副由系统自动补亮的牌 */
    autoLitCards?: readonly CardCode[];
    /** 首引限制中不能主动领出或跟出的已亮牌 */
    firstRoundBannedCards?: readonly CardCode[];
    /** 当前 AI 推荐的牌；轮到该座位时将箭头指向此牌 */
    recommendedCard?: CardCode | null;
    /** 推荐出牌的浮动说明；仅在推荐牌被悬浮时展示 */
    recommendation?: RecommendationDetail | null;
  }>(),
  {
    faceDown: false,
    count: undefined,
    backSize: 'xs',
    fourAi: false,
    position: 'S',
    clickable: false,
    selectable: () => [],
    selected: () => [],
    lighting: false,
    litCards: () => [],
    autoLitCards: () => [],
    firstRoundBannedCards: () => [],
    recommendedCard: null,
    recommendation: null,
  },
);

const emit = defineEmits<{
  (e: 'card-click', card: CardCode): void;
  (e: 'card-contextmenu', card: CardCode): void;
  (e: 'card-dblclick', card: CardCode): void;
}>();

const groups = computed(() => {
  const sorted = [...props.cards].sort((left, right) => {
    const suitDiff = HAND_SUIT_ORDER.indexOf(cardSuit(left)) - HAND_SUIT_ORDER.indexOf(cardSuit(right));
    if (suitDiff !== 0) return suitDiff;
    return cardRank(right) - cardRank(left);
  });
  return HAND_SUIT_ORDER.map((suit) => ({
    suit,
    cards: sorted.filter((card) => cardSuit(card) === suit),
  })).filter((group) => group.cards.length > 0);
});

const downCount = computed(() => props.count ?? props.cards.length);

function isSelectable(card: CardCode): boolean {
  return props.clickable && props.selectable.includes(card);
}

function isFirstRoundBanned(card: CardCode): boolean {
  return props.firstRoundBannedCards.includes(card);
}

const banTip = ref<{ left: number; top: number } | null>(null);
let banTipTimer: number | undefined;

const recommendationTip = ref<{
  left: number;
  top: number;
  width: number;
  below: boolean;
} | null>(null);

function showRecommendationTip(card: CardCode, event: MouseEvent): void {
  const detail = props.recommendation;
  if (!detail || detail.card !== card || props.recommendedCard !== card) return;
  const target = event.currentTarget as HTMLElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const width = Math.min(360, Math.max(240, window.innerWidth - 24));
  const left = Math.min(
    Math.max(rect.left + rect.width / 2, width / 2 + 12),
    window.innerWidth - width / 2 - 12,
  );
  const below = rect.top < 360;
  recommendationTip.value = {
    left,
    top: below ? rect.bottom + 10 : rect.top - 10,
    width,
    below,
  };
}

function hideRecommendationTip(): void {
  recommendationTip.value = null;
}

watch(
  () => props.recommendedCard,
  () => hideRecommendationTip(),
);

function showBanTip(event: MouseEvent): void {
  banTip.value = {
    left: Math.min(Math.max(event.clientX, 92), window.innerWidth - 92),
    top: Math.max(event.clientY, 42),
  };
  if (banTipTimer !== undefined) window.clearTimeout(banTipTimer);
  banTipTimer = window.setTimeout(() => {
    banTip.value = null;
    banTipTimer = undefined;
  }, 1_600);
}

function handleCardClick(card: CardCode, event: MouseEvent): void {
  if (isFirstRoundBanned(card) && !isSelectable(card)) {
    showBanTip(event);
    return;
  }
  emit('card-click', card);
}

onBeforeUnmount(() => {
  if (banTipTimer !== undefined) window.clearTimeout(banTipTimer);
});

function cardClass(card: CardCode): Record<string, boolean> {
  return {
    'can-play': isSelectable(card),
    illegal: props.clickable && props.selectable.length > 0 && !props.selectable.includes(card),
    selected: !props.lighting && props.selected.includes(card),
    'light-selected': props.lighting && props.selected.includes(card),
    lit: props.litCards.includes(card),
    'key-card': props.lighting && isKeyCard(card),
    'first-round-banned': isFirstRoundBanned(card),
  };
}

function flagText(card: CardCode): string {
  if (props.lighting && isKeyCard(card)) {
    return props.selected.includes(card) ? '亮' : '可亮';
  }
  return '亮';
}

function cardFlag(card: CardCode): string {
  if (props.lighting && isKeyCard(card)) return 'light';
  if (props.litCards.includes(card)) return 'lit';
  return '';
}

function cardTitle(card: CardCode): string {
  const parts = [cardLabel(card)];
  if (isKeyCard(card)) parts.push(KEY_CARD_NAMES[card]);
  if (isFirstRoundBanned(card)) parts.push('首轮禁出');
  return parts.join(' · ');
}
</script>

<template>
  <div
    class="hand"
    :class="[`pos-${position}`, { 'face-down': faceDown, 'is-four-ai': fourAi }]"
  >
    <div v-if="faceDown" class="backs" :aria-label="`${downCount} 张牌`">
      <span v-for="index in downCount" :key="index" class="back-slot">
        <PlayingCard back :size="backSize" />
      </span>
      <span v-if="downCount === 0" class="empty-hand">无牌</span>
    </div>

    <div v-else class="hand-row" :class="{ clickable, lighting }">
      <span v-for="group in groups" :key="group.suit" class="suit-group">
        <span
          v-for="card in group.cards"
          :key="card"
          class="card-slot"
          :class="cardClass(card)"
          :title="
            recommendation && recommendation.card === card && recommendedCard === card
              ? undefined
              : cardTitle(card)
          "
          @mouseenter="showRecommendationTip(card, $event)"
          @mouseleave="hideRecommendationTip"
        >
          <TurnArrow
            v-if="recommendedCard === card"
            :position="position"
            variant="card"
            label="AI 推荐出牌"
          />
          <span
            v-if="isFirstRoundBanned(card)"
            class="first-round-ban"
            aria-hidden="true"
          >
            <svg viewBox="0 0 24 24" focusable="false">
              <circle cx="12" cy="12" r="10" />
              <line x1="5.5" y1="18.5" x2="18.5" y2="5.5" />
            </svg>
          </span>
          <span v-if="cardFlag(card)" class="card-flag" :class="`${cardFlag(card)}-flag`">
            {{ flagText(card) }}
          </span>
          <PlayingCard
            :card="card"
            size="xxl"
            :clickable="isSelectable(card) || (clickable && isFirstRoundBanned(card))"
            :selected="selected.includes(card) && !lighting"
            :show-key-icon="litCards.includes(card)"
            :auto-lit="autoLitCards.includes(card)"
            @click="handleCardClick(card, $event)"
            @contextmenu.prevent="emit('card-contextmenu', card)"
            @dblclick="emit('card-dblclick', card)"
          />
          <span class="card-name">{{ cardLabel(card) }}</span>
        </span>
      </span>
      <span v-if="groups.length === 0" class="empty-hand">无牌</span>
    </div>
  </div>

  <Teleport to="body">
    <span
      v-if="banTip"
      class="first-round-ban-tip"
      role="status"
      aria-live="polite"
      :style="{ left: `${banTip.left}px`, top: `${banTip.top}px` }"
    >
      首轮禁出
    </span>
  </Teleport>

  <Teleport to="body">
    <div
      v-if="recommendationTip && recommendation && recommendedCard === recommendation.card"
      class="recommendation-tip"
      :class="{ below: recommendationTip.below }"
      role="tooltip"
      :style="{
        left: `${recommendationTip.left}px`,
        top: `${recommendationTip.top}px`,
        width: `${recommendationTip.width}px`,
      }"
    >
      <div class="recommendation-tip-head">
        <strong>{{ recommendation.cardName }}</strong>
        <span>{{ recommendation.sourceLabel }} · AI 推荐</span>
      </div>
      <p class="recommendation-tip-headline">{{ recommendation.headline }}</p>
    </div>
  </Teleport>
</template>

<style scoped>
.hand {
  --hand-card-w: 160px;
  --hand-card-h: 223px;
  --hand-card-step: 54px;
  --card-overlap: calc(var(--hand-card-step) - var(--hand-card-w));
  position: relative;
  display: flex;
  justify-content: center;
  min-width: 0;
  max-width: 100%;
  padding-top: 18px;
}

/* 四 AI 观察模式：四家共用同一套牌面尺寸，随视口宽高自适应，避免出现滚动条 */
.hand.is-four-ai {
  --hand-card-w: clamp(52px, min(8vw, 13.2vh), 118px);
  --hand-card-h: calc(var(--hand-card-w) * 1.4);
  --hand-card-step: clamp(17px, min(2.25vw, 3.8vh), 32px);
  padding-top: 30px;
}

/* 牌背与牌面占用相同尺寸，开牌/闭牌切换不会改变牌桌布局 */
.hand.is-four-ai :deep(.backs .pc) {
  --pc-w: var(--hand-card-w);
  --pc-h: var(--hand-card-h);
  --pc-radius: clamp(8px, calc(var(--hand-card-w) * 0.1), 14px);
}

.hand.is-four-ai .backs {
  min-height: var(--hand-card-h);
  padding-left: 6px;
}

.hand.is-four-ai .hand-row {
  padding-left: 6px;
}

.hand.is-four-ai .back-slot + .back-slot {
  margin-left: var(--card-overlap);
}

/* 四家手牌总宽一致：观察模式不再为花色组额外加间距 */
.hand.is-four-ai .suit-group + .suit-group {
  margin-left: var(--card-overlap);
}

.hand.is-four-ai :deep(.pc.size-xxl) {
  --pc-radius: clamp(8px, calc(var(--hand-card-w) * 0.1), 14px);
  --pc-rank: clamp(20px, calc(var(--hand-card-w) * 0.22), 32px);
  --pc-suit: clamp(15px, calc(var(--hand-card-w) * 0.16), 23px);
  --pc-center: clamp(32px, calc(var(--hand-card-w) * 0.35), 50px);
}

.hand-row {
  display: flex;
  align-items: flex-end;
  min-height: var(--hand-card-h);
  max-width: 100%;
  padding-left: 8px;
}

.hand :deep(.pc.size-xxl) {
  --pc-w: var(--hand-card-w);
  --pc-h: var(--hand-card-h);
  --pc-radius: 14px;
  --pc-rank: 32px;
  --pc-suit: 23px;
  --pc-center: 50px;
}

.suit-group {
  display: flex;
  flex: none;
  align-items: flex-end;
}

.suit-group + .suit-group {
  margin-left: calc(var(--card-overlap) + 8px);
}

.card-slot {
  position: relative;
  z-index: 1;
  display: flex;
  flex: none;
  align-items: flex-end;
  --card-visible-width: calc(100% + var(--card-overlap));
  transition: transform 0.12s ease;
}

.card-slot + .card-slot {
  margin-left: var(--card-overlap);
}

/* 叠放时，小图标贴在该牌露出的右上角，避免被右侧牌盖住 */
.hand-row .card-slot :deep(.key-tag) {
  right: calc(var(--hand-card-w) - var(--hand-card-step) + 4px);
}

.hand-row .suit-group:last-child .card-slot:last-child :deep(.key-tag) {
  right: 4px;
}

.card-slot.selected,
.card-slot.light-selected {
  z-index: 7;
  transform: translateY(-24px);
}

.card-slot.lit :deep(.pc) {
  outline: 2px solid rgba(255, 214, 102, 0.95);
  outline-offset: -2px;
  box-shadow:
    0 0 0 2px rgba(217, 163, 0, 0.38),
    0 0 16px rgba(255, 214, 102, 0.7),
    0 2px 5px rgba(0, 0, 0, 0.22);
  filter: brightness(1.08) saturate(1.12);
}

.card-slot.lit :deep(.pc.black) {
  color: #17251d;
}

/* 当前不可出的牌只禁用交互，不改变牌面颜色，保留花色辨识 */
.card-slot.illegal {
  cursor: default;
}

.card-slot :deep(.turn-arrow) {
  z-index: 20;
}

.card-slot.key-card .light-flag {
  animation: lightable-label 0.9s ease-in-out infinite;
}

.card-slot.key-card :deep(.pc) {
  outline: 2px solid rgba(255, 214, 102, 0.85);
  outline-offset: 1px;
  animation:
    card-in 0.16s ease-out both,
    lightable-card 0.9s ease-in-out infinite;
}

@keyframes lightable-card {
  0%,
  100% {
    box-shadow:
      0 0 0 1px rgba(255, 214, 102, 0.45),
      0 0 5px rgba(255, 214, 102, 0.3),
      0 2px 5px rgba(0, 0, 0, 0.22);
  }
  50% {
    box-shadow:
      0 0 0 3px rgba(255, 214, 102, 0.95),
      0 0 18px rgba(255, 214, 102, 0.9),
      0 2px 5px rgba(0, 0, 0, 0.22);
  }
}

@keyframes lightable-label {
  0%,
  100% {
    filter: brightness(0.9);
  }
  50% {
    filter: brightness(1.2);
  }
}

.card-slot :deep(.pc) {
  animation: card-in 0.16s ease-out both;
}

@keyframes card-in {
  from {
    opacity: 0;
    transform: translateY(10px) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

.card-flag {
  position: absolute;
  top: -17px;
  left: 50%;
  z-index: 8;
  transform: translateX(-50%);
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 800;
  line-height: 1.5;
  white-space: nowrap;
  pointer-events: none;
}

.light-flag {
  left: 6px;
  transform: none;
  border: 1px solid rgba(255, 255, 255, 0.4);
  background: rgba(255, 255, 255, 0.2);
  color: #f2fbf5;
}

.key-card .light-flag,
.card-slot.selected .light-flag {
  border-color: #ffdf7e;
  background: #d9a300;
  color: #2c2200;
}

.lit-flag {
  background: #d9a300;
  color: #2c2200;
}

/* 首引限制：已亮牌在该花色第一次领出时不能主动领出或跟出 */
.first-round-ban {
  position: absolute;
  top: -10px;
  left: -3px;
  z-index: 9;
  display: block;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.36);
  pointer-events: none;
}

.first-round-ban svg {
  display: block;
  width: 100%;
  height: 100%;
}

.first-round-ban circle,
.first-round-ban line {
  fill: none;
  stroke: #c62828;
  stroke-width: 2.6;
  stroke-linecap: round;
}

.first-round-banned :deep(.pc) {
  cursor: help;
}

.first-round-ban-tip {
  position: fixed;
  z-index: 1000;
  transform: translate(-50%, calc(-100% - 10px));
  padding: 5px 10px;
  border-radius: 6px;
  background: rgba(44, 8, 8, 0.94);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.4);
  color: #ffe2e2;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.02em;
  white-space: nowrap;
  pointer-events: none;
}

.first-round-ban-tip::after {
  content: '';
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 5px solid transparent;
  border-top-color: rgba(44, 8, 8, 0.94);
}

.recommendation-tip {
  position: fixed;
  z-index: 1001;
  max-height: min(70vh, 480px);
  overflow: auto;
  transform: translate(-50%, -100%);
  padding: 11px 13px 12px;
  border: 1px solid rgba(255, 214, 102, 0.42);
  border-radius: 10px;
  background:
    linear-gradient(180deg, rgba(10, 40, 27, 0.98), rgba(5, 24, 16, 0.98));
  box-shadow:
    0 14px 34px rgba(0, 0, 0, 0.46),
    inset 0 0 0 1px rgba(255, 255, 255, 0.05);
  color: #eef8f1;
  font-size: 12px;
  line-height: 1.5;
  pointer-events: none;
}

.recommendation-tip.below {
  transform: translate(-50%, 0);
}

.recommendation-tip-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid rgba(255, 214, 102, 0.2);
}

.recommendation-tip-head strong {
  color: #ffdf7e;
  font-size: 14px;
  letter-spacing: 0.02em;
}

.recommendation-tip-head span {
  color: rgba(214, 235, 222, 0.72);
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.recommendation-tip-headline {
  margin: 8px 0 0;
  color: #f7ffe9;
  font-weight: 700;
}

.recommendation-tip-section {
  margin-top: 9px;
}

.recommendation-tip-section h6 {
  margin: 0 0 4px;
  color: #ffd666;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.recommendation-tip-section ul {
  margin: 0;
  padding-left: 16px;
}

.recommendation-tip-section li + li {
  margin-top: 3px;
}

.recommendation-tip-section dl {
  display: grid;
  gap: 5px;
  margin: 0;
}

.recommendation-tip-section dl > div {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr);
  gap: 8px;
}

.recommendation-tip-section dt {
  color: rgba(214, 235, 222, 0.7);
  font-size: 11px;
  font-weight: 700;
}

.recommendation-tip-section dd {
  margin: 0;
  color: #f2fbf5;
  word-break: break-word;
}

.card-name {
  position: absolute;
  bottom: -17px;
  left: 50%;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(6, 32, 21, 0.82);
  color: #e9f7ed;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
  opacity: 0;
  transform: translateX(-50%);
  transition: opacity 0.12s ease;
  pointer-events: none;
}

.card-slot:hover .card-name {
  opacity: 1;
}

/* 牌背：其他座位 */
.backs {
  display: flex;
  align-items: center;
  min-height: 37px;
  padding-left: 6px;
}

.back-slot {
  display: flex;
  flex: none;
  animation: card-in 0.16s ease-out both;
}

.back-slot + .back-slot {
  margin-left: -12px;
}

.empty-hand {
  padding: 8px 2px;
  color: rgba(234, 245, 238, 0.55);
  font-size: 12px;
}

@media (max-width: 760px) {
  .hand {
    --hand-card-w: 124px;
    --hand-card-h: 173px;
    --hand-card-step: 40px;
    overflow-x: auto;
    justify-content: flex-start;
    padding-bottom: 4px;
  }

  .hand-row {
    min-height: var(--hand-card-h);
    padding-left: 4px;
  }

  .hand :deep(.pc.size-xxl) {
    --pc-radius: 12px;
    --pc-rank: 26px;
    --pc-suit: 19px;
    --pc-center: 44px;
  }

  .suit-group + .suit-group {
    margin-left: calc(var(--card-overlap) + 6px);
  }
}
</style>
