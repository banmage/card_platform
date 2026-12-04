<script setup lang="ts">
import type { CardCode, Seat } from '@card-platform/pig-domain';
import type { RevealedLight } from '@card-platform/pig-domain';
import PlayingCard from './PlayingCard.vue';

const props = defineProps<{
  cards: readonly RevealedLight[];
  seat: Seat;
  playedCards: readonly CardCode[];
}>();

const seatCards = () => props.cards.filter((light) => light.seat === props.seat);
</script>

<template>
  <div v-if="seatCards().length > 0" class="seat-lit-cards" :aria-label="`${seat} 家亮出的牌`">
    <span class="lit-label">已亮</span>
    <span
      v-for="light in seatCards()"
      :key="light.card"
      class="lit-card"
      :class="{ played: playedCards.includes(light.card) }"
    >
      <PlayingCard
        :card="light.card"
        size="sm"
        show-key-icon
        :auto-lit="light.isAuto"
        :title="light.isAuto ? '系统自动亮牌' : '已亮牌'"
      />
      <i v-if="light.isAuto" class="auto-tag">自动</i>
    </span>
  </div>
</template>

<style scoped>
.seat-lit-cards {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  min-height: 92px;
  padding: 4px 9px;
  border: 1px solid rgba(255, 214, 102, 0.3);
  border-radius: 7px;
  background: rgba(4, 24, 16, 0.35);
}

.lit-label {
  color: #ffe19a;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}

.lit-card {
  position: relative;
  display: flex;
  flex: none;
  padding: 2px;
  border-radius: 7px;
  background: rgba(217, 163, 0, 0.2);
  box-shadow:
    0 0 0 1px rgba(255, 214, 102, 0.75),
    0 0 8px rgba(255, 214, 102, 0.4);
}

.lit-card :deep(.pc) {
  width: 62px;
  height: 87px;
  border-radius: 7px;
  --pc-rank: 18px;
  --pc-suit: 15px;
  --pc-center: 31px;
  filter: brightness(1.08) saturate(1.1);
}

.lit-card.played {
  opacity: 0.42;
  filter: grayscale(0.55);
}

.auto-tag {
  position: absolute;
  top: -5px;
  left: -5px;
  z-index: 2;
  border-radius: 3px;
  background: #d9a300;
  color: #2c2200;
  padding: 0 2px;
  font-size: 8px;
  font-style: normal;
  font-weight: 800;
  line-height: 1.4;
}

@media (max-width: 760px) {
  .seat-lit-cards {
    min-height: 82px;
    gap: 5px;
    padding: 3px 6px;
  }

  .lit-card :deep(.pc) {
    width: 54px;
    height: 76px;
    --pc-rank: 16px;
    --pc-suit: 13px;
    --pc-center: 27px;
  }
}
</style>
