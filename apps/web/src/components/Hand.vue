<script setup lang="ts">
import { computed } from 'vue';
import { HAND_SUIT_ORDER, KEY_CARD_NAMES, cardLabel, cardRank, cardSuit, isKeyCard, type CardCode, type Seat } from '@card-platform/pig-domain';
import PlayingCard from './PlayingCard.vue';
import TurnArrow from './TurnArrow.vue';

const props = withDefaults(
  defineProps<{
    cards: readonly CardCode[];
    /** 显示牌背（其他座位 / 四 AI 模式） */
    faceDown?: boolean;
    /** 牌背数量；未提供时使用 cards.length */
    count?: number;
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
    /** 当前 AI 推荐的牌；轮到该座位时将箭头指向此牌 */
    recommendedCard?: CardCode | null;
  }>(),
  {
    faceDown: false,
    count: undefined,
    position: 'S',
    clickable: false,
    selectable: () => [],
    selected: () => [],
    lighting: false,
    litCards: () => [],
    autoLitCards: () => [],
    recommendedCard: null,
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

function cardClass(card: CardCode): Record<string, boolean> {
  return {
    'can-play': isSelectable(card),
    illegal: props.clickable && props.selectable.length > 0 && !props.selectable.includes(card),
    selected: !props.lighting && props.selected.includes(card),
    'light-selected': props.lighting && props.selected.includes(card),
    lit: props.litCards.includes(card),
    'key-card': props.lighting && isKeyCard(card),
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
</script>

<template>
  <div class="hand" :class="[`pos-${position}`, { 'face-down': faceDown }]">
    <div v-if="faceDown" class="backs" :aria-label="`${downCount} 张牌`">
      <span v-for="index in downCount" :key="index" class="back-slot">
        <PlayingCard back size="xs" />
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
          :title="`${cardLabel(card)}${isKeyCard(card) ? ` · ${KEY_CARD_NAMES[card]}` : ''}`"
        >
          <TurnArrow
            v-if="recommendedCard === card"
            :position="position"
            variant="card"
            label="AI 推荐出牌"
          />
          <span v-if="cardFlag(card)" class="card-flag" :class="`${cardFlag(card)}-flag`">
            {{ flagText(card) }}
          </span>
          <PlayingCard
            :card="card"
            size="xxl"
            :clickable="isSelectable(card)"
            :selected="selected.includes(card) && !lighting"
            :show-key-icon="litCards.includes(card)"
            :auto-lit="autoLitCards.includes(card)"
            @click="emit('card-click', card)"
            @contextmenu.prevent="emit('card-contextmenu', card)"
            @dblclick="emit('card-dblclick', card)"
          />
          <span class="card-name">{{ cardLabel(card) }}</span>
        </span>
      </span>
      <span v-if="groups.length === 0" class="empty-hand">无牌</span>
    </div>
  </div>
</template>

<style scoped>
.hand {
  --hand-card-w: 160px;
  --hand-card-h: 223px;
  --hand-card-step: 54px;
  --card-overlap: calc(var(--hand-card-step) - var(--hand-card-w));
  display: flex;
  justify-content: center;
  min-width: 0;
  max-width: 100%;
  padding-top: 18px;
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
