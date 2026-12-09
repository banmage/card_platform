<script setup lang="ts">
import { computed } from 'vue';
import {
  PIG,
  SHEEP,
  TRANSFORMER,
  SUITS,
  cardLabel,
  cardRank,
  cardSuit,
  isKeyCard,
  type CardCode,
} from '@card-platform/pig-domain';
import PlayingCard from './PlayingCard.vue';

const props = withDefaults(
  defineProps<{
    cards: readonly CardCode[];
    /** 由系统自动补亮的牌，用于保留牌面标记 */
    autoLitCards?: readonly CardCode[];
    /** 本副已公开亮出的牌；未亮的关键牌只在右上角显示小图标 */
    litCards?: readonly CardCode[];
  }>(),
  { autoLitCards: () => [], litCards: () => [] },
);

const scoringCards = computed(() =>
  props.cards
    .filter((card) => cardSuit(card) === '♥' || card === PIG || card === SHEEP || card === TRANSFORMER)
    .sort((left, right) => {
      const suitDiff = SUITS.indexOf(cardSuit(left)) - SUITS.indexOf(cardSuit(right));
      return suitDiff !== 0 ? suitDiff : cardRank(right) - cardRank(left);
    }),
);

const cardStep = computed(() => {
  const count = scoringCards.value.length;
  if (count <= 2) return 32;
  if (count <= 5) return 25;
  if (count <= 9) return 19;
  return 14;
});

/** 13 张红桃全部进入同一家的收货区时，标记“齐”。 */
const hasCollectedAllHearts = computed(() =>
  props.cards.filter((card) => cardSuit(card) === '♥').length === 13,
);
</script>

<template>
  <div
    v-if="scoringCards.length > 0"
    class="captured-cards"
    :style="{ '--captured-step': `${cardStep}px` }"
    :aria-label="`已收计分牌 ${scoringCards.length} 张`"
  >
    <PlayingCard
      v-for="card in scoringCards"
      :key="card"
      :card="card"
      size="sm"
      :show-key-icon="isKeyCard(card) && litCards.includes(card)"
      :auto-lit="autoLitCards.includes(card)"
      :title="cardLabel(card)"
    />
    <span
      v-if="hasCollectedAllHearts"
      class="full-red-badge"
      role="img"
      aria-label="收齐红桃"
      title="收齐红桃"
    >齐</span>
  </div>
</template>

<style scoped>
.captured-cards {
  display: flex;
  flex: none;
  align-items: flex-end;
  max-width: 100%;
  min-height: 67px;
  padding: 2px;
  pointer-events: none;
}

.captured-cards :deep(.pc) {
  width: 48px;
  height: 67px;
  border-radius: 6px;
  box-shadow:
    0 2px 5px rgba(0, 0, 0, 0.3),
    inset 0 0 0 1px rgba(255, 255, 255, 0.85);
}

.captured-cards :deep(.pc + .pc) {
  margin-left: calc(var(--captured-step, 19px) - 48px);
}

/* 叠放时，小图标贴在该牌露出的右上角 */
.captured-cards :deep(.pc:not(:last-child) .key-tag) {
  right: calc(48px - var(--captured-step, 19px) + 3px);
}

.full-red-badge {
  display: inline-flex;
  width: 38px;
  height: 38px;
  flex: none;
  align-items: center;
  justify-content: center;
  align-self: center;
  margin-left: 7px;
  border: 2px solid #d23737;
  border-radius: 50%;
  background: rgba(255, 246, 246, 0.94);
  box-shadow: 0 1px 5px rgba(80, 0, 0, 0.22);
  color: #d23737;
  font-size: 23px;
  font-weight: 800;
  line-height: 1;
}

@media (max-width: 760px) {
  .captured-cards {
    min-height: 58px;
  }

  .captured-cards :deep(.pc) {
    width: 42px;
    height: 58px;
  }

  .captured-cards :deep(.pc + .pc) {
    margin-left: calc(var(--captured-step, 16px) - 42px);
  }

  .full-red-badge {
    width: 33px;
    height: 33px;
    margin-left: 5px;
    font-size: 20px;
  }
}
</style>
