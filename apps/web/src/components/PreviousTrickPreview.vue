<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  cardLabel,
  resolveTrickWinner,
  type CardCode,
  type RevealedLight,
  type Seat,
  type TrickPlay,
} from '@card-platform/pig-domain';
import PlayingCard from './PlayingCard.vue';

const props = defineProps<{
  trick: readonly TrickPlay[] | null;
  litCards: readonly RevealedLight[];
  roundNumber: number;
  dealNumber: number;
  trickNumber: number;
}>();

const SEAT_NAMES: Record<Seat, string> = { S: '南', E: '东', N: '北', W: '西' };

const leader = computed(() => props.trick?.[0]?.seat ?? null);
const winner = computed(() =>
  props.trick && props.trick.length === 4 ? resolveTrickWinner(props.trick) : null,
);
const litSet = computed(() => new Set(props.litCards.map(({ card }) => card)));
const autoLitSet = computed(
  () => new Set(props.litCards.filter(({ isAuto }) => isAuto).map(({ card }) => card)),
);

const playedBySeat = computed(() => {
  const result: Partial<Record<Seat, CardCode>> = {};
  for (const play of props.trick ?? []) result[play.seat] = play.card;
  return result;
});

const orderBySeat = computed(() => {
  const result: Partial<Record<Seat, number>> = {};
  (props.trick ?? []).forEach((play, index) => {
    result[play.seat] = index + 1;
  });
  return result;
});

/** 回放出牌顺序的间隔；在原有节奏上加快一倍。 */
const PLAY_GAP_MS = 200;

const visiblePlayCount = ref(0);
let playTimers: number[] = [];

const trickKey = computed(() =>
  (props.trick ?? []).map(({ seat, card }) => `${seat}:${card}`).join('|'),
);

const visiblePlays = computed(() =>
  (props.trick ?? []).slice(0, visiblePlayCount.value),
);

const visibleSeats = computed(() =>
  new Set(visiblePlays.value.map(({ seat }) => seat)),
);

function clearPlayTimers(): void {
  for (const timer of playTimers) window.clearTimeout(timer);
  playTimers = [];
}

function startPlayback(): void {
  clearPlayTimers();
  const plays = props.trick ?? [];
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  if (reduceMotion || plays.length <= 1) {
    visiblePlayCount.value = plays.length;
    return;
  }
  visiblePlayCount.value = 1;
  for (let index = 1; index < plays.length; index += 1) {
    playTimers.push(window.setTimeout(() => {
      visiblePlayCount.value = index + 1;
    }, index * PLAY_GAP_MS));
  }
}

watch(trickKey, startPlayback, { immediate: true });
onBeforeUnmount(clearPlayTimers);
</script>

<template>
  <div class="previous-trick-preview">
    <div v-if="!trick || trick.length === 0" class="preview-empty">暂无上一墩</div>

    <template v-else>
      <header class="preview-header">
        <div>
          <strong>上一墩 · 第 {{ roundNumber }} 局 · 第 {{ dealNumber }} 副</strong>
          <span>第 {{ trickNumber }} 墩</span>
        </div>
      </header>

      <div class="mini-trick-board">
        <div
          class="mini-slot mini-slot-n"
          :style="{ zIndex: orderBySeat.N ?? 0 }"
        >
          <PlayingCard
            v-if="visibleSeats.has('N') && playedBySeat.N !== undefined"
            class="preview-card-play"
            :card="playedBySeat.N"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.N ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.N ?? -1)"
          />
          <span v-if="visibleSeats.has('N') && orderBySeat.N" class="mini-order">{{ orderBySeat.N }}</span>
        </div>
        <div
          class="mini-slot mini-slot-w"
          :style="{ zIndex: orderBySeat.W ?? 0 }"
        >
          <PlayingCard
            v-if="visibleSeats.has('W') && playedBySeat.W !== undefined"
            class="preview-card-play"
            :card="playedBySeat.W"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.W ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.W ?? -1)"
          />
          <span v-if="visibleSeats.has('W') && orderBySeat.W" class="mini-order">{{ orderBySeat.W }}</span>
        </div>
        <div
          class="mini-slot mini-slot-e"
          :style="{ zIndex: orderBySeat.E ?? 0 }"
        >
          <PlayingCard
            v-if="visibleSeats.has('E') && playedBySeat.E !== undefined"
            class="preview-card-play"
            :card="playedBySeat.E"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.E ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.E ?? -1)"
          />
          <span v-if="visibleSeats.has('E') && orderBySeat.E" class="mini-order">{{ orderBySeat.E }}</span>
        </div>
        <div
          class="mini-slot mini-slot-s"
          :style="{ zIndex: orderBySeat.S ?? 0 }"
        >
          <PlayingCard
            v-if="visibleSeats.has('S') && playedBySeat.S !== undefined"
            class="preview-card-play"
            :card="playedBySeat.S"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.S ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.S ?? -1)"
          />
          <span v-if="visibleSeats.has('S') && orderBySeat.S" class="mini-order">{{ orderBySeat.S }}</span>
        </div>
      </div>

      <footer class="preview-footer">
        <span v-if="leader">领出 {{ SEAT_NAMES[leader] }}家</span>
        <span v-if="winner">赢家 {{ SEAT_NAMES[winner] }}家</span>
        <span class="preview-order-list">
          <template v-for="(play, index) in visiblePlays" :key="`order-${index}`">
            <b>{{ SEAT_NAMES[play.seat] }}</b>{{ cardLabel(play.card) }}<i v-if="index < visiblePlays.length - 1">→</i>
          </template>
        </span>
      </footer>
    </template>
  </div>
</template>

<style scoped>
.previous-trick-preview {
  width: 276px;
  padding: 10px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 12px;
  background:
    radial-gradient(ellipse at 50% 20%, rgba(72, 167, 112, 0.32), transparent 62%),
    rgba(4, 24, 16, 0.94);
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.42);
  color: #eaf5ee;
}

.preview-empty {
  padding: 18px 8px;
  color: rgba(234, 245, 238, 0.7);
  font-size: 12px;
  text-align: center;
}

.preview-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.preview-header > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.preview-header strong {
  color: #ffe19a;
  font-size: 12px;
}

.preview-header span {
  color: rgba(234, 245, 238, 0.7);
  font-size: 10px;
}

.mini-trick-board {
  position: relative;
  width: 100%;
  height: 184px;
  margin: 0 auto;
}

.mini-slot {
  position: absolute;
  top: 50%;
  left: 50%;
  display: flex;
  width: 66px;
  height: 92px;
  align-items: center;
  justify-content: center;
  transform: translate(-50%, -50%);
}

.mini-slot-n {
  transform: translate(-50%, calc(-50% - 42px));
}

.mini-slot-s {
  transform: translate(-50%, calc(-50% + 42px));
}

.mini-slot-w {
  transform: translate(calc(-50% - 52px), -50%);
}

.mini-slot-e {
  transform: translate(calc(-50% + 52px), -50%);
}

.mini-slot :deep(.pc) {
  --pc-w: 58px;
  --pc-h: 81px;
  --pc-radius: 6px;
  --pc-rank: 17px;
  --pc-suit: 14px;
  --pc-center: 27px;
}

.preview-card-play {
  animation: preview-card-play 90ms ease-out both;
}

@keyframes preview-card-play {
  from {
    opacity: 0;
    transform: translateY(7px) scale(0.86);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .preview-card-play {
    animation: none;
  }
}

.mini-order {
  position: absolute;
  z-index: 2;
  display: grid;
  min-width: 18px;
  height: 18px;
  place-items: center;
  padding: 0 4px;
  border-radius: 999px;
  background: #ffe19a;
  color: #2c2200;
  font-size: 10px;
  font-weight: 900;
  line-height: 1;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
}

.mini-slot-n .mini-order,
.mini-slot-e .mini-order {
  top: -5px;
  right: -5px;
}

.mini-slot-s .mini-order,
.mini-slot-w .mini-order {
  bottom: -5px;
  left: -5px;
}

.preview-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  padding-top: 7px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(234, 245, 238, 0.74);
  font-size: 10px;
}

.preview-order-list {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px;
  color: rgba(234, 245, 238, 0.9);
}

.preview-order-list b {
  color: #ffe19a;
  font-weight: 800;
}

.preview-order-list i {
  margin: 0 2px;
  color: rgba(234, 245, 238, 0.4);
  font-style: normal;
}
</style>
