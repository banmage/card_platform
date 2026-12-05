<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { SEATS, cardLabel, type CardCode, type Seat } from '@card-platform/pig-domain';
import type { DealRecord } from '@card-platform/pig-domain';
import { resolveTrickWinner, type TrickPlay } from '@card-platform/pig-domain';
import PlayingCard from './PlayingCard.vue';

const props = defineProps<{
  deal: DealRecord | null;
}>();

const SEAT_NAMES: Record<Seat, string> = { S: '南', E: '东', N: '北', W: '西' };
const TRICK_INTERVAL_MS = 1600;
const trickIndex = ref(0);
let timer: number | undefined;

interface TrickView {
  index: number;
  leader: Seat;
  winner: Seat;
  plays: readonly TrickPlay[];
}

const tricks = computed<TrickView[]>(() => {
  const plays = props.deal?.playedCards ?? [];
  const result: TrickView[] = [];
  for (let offset = 0; offset + 4 <= plays.length; offset += 4) {
    const trickPlays = plays.slice(offset, offset + 4);
    result.push({
      index: result.length,
      leader: trickPlays[0].seat,
      winner: resolveTrickWinner(trickPlays),
      plays: trickPlays,
    });
  }
  return result;
});

const currentTrick = computed(() => tricks.value[trickIndex.value] ?? null);
const litSet = computed(() => new Set(props.deal?.litCards.map(({ card }) => card) ?? []));
const autoLitSet = computed(
  () => new Set(props.deal?.litCards.filter(({ isAuto }) => isAuto).map(({ card }) => card) ?? []),
);
const seatScores = computed(() =>
  SEATS.map((seat) => ({
    seat,
    name: SEAT_NAMES[seat],
    finalScore: props.deal?.score.players[seat].finalScore ?? 0,
  })),
);
const teamScores = computed(() => props.deal?.score.teams ?? { A: 0, B: 0 });

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

const playedBySeat = computed(() => {
  const result: Partial<Record<Seat, CardCode>> = {};
  for (const play of currentTrick.value?.plays ?? []) result[play.seat] = play.card;
  return result;
});

const orderBySeat = computed(() => {
  const result: Partial<Record<Seat, number>> = {};
  (currentTrick.value?.plays ?? []).forEach((play, index) => {
    result[play.seat] = index + 1;
  });
  return result;
});

function stopTimer(): void {
  if (timer !== undefined) {
    window.clearInterval(timer);
    timer = undefined;
  }
}

function startTimer(): void {
  stopTimer();
  if (tricks.value.length <= 1) return;
  timer = window.setInterval(() => {
    trickIndex.value = (trickIndex.value + 1) % tricks.value.length;
  }, TRICK_INTERVAL_MS);
}

function step(delta: number): void {
  if (tricks.value.length === 0) return;
  trickIndex.value = (trickIndex.value + delta + tricks.value.length) % tricks.value.length;
  startTimer();
}

watch(
  () => props.deal,
  () => {
    trickIndex.value = 0;
    startTimer();
  },
);

onMounted(startTimer);
onBeforeUnmount(stopTimer);
</script>

<template>
  <div class="previous-deal-preview">
    <div v-if="!deal || tricks.length === 0" class="preview-empty">暂无已完成的牌副</div>

    <template v-else>
      <header class="preview-header">
        <div>
          <strong>上一副 · 第 {{ deal.roundNumber }} 局 · 第 {{ deal.dealNumber }} 副</strong>
          <span>第 {{ trickIndex + 1 }} / {{ tricks.length }} 墩</span>
        </div>
        <div class="preview-step">
          <button type="button" aria-label="上一墩" @click="step(-1)">‹</button>
          <button type="button" aria-label="下一墩" @click="step(1)">›</button>
        </div>
      </header>

      <div v-if="currentTrick" class="mini-trick-board">
        <div class="mini-slot mini-slot-n">
          <PlayingCard
            v-if="playedBySeat.N !== undefined"
            :card="playedBySeat.N"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.N ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.N ?? -1)"
          />
          <span v-if="orderBySeat.N" class="mini-order">{{ orderBySeat.N }}</span>
        </div>
        <div class="mini-slot mini-slot-w">
          <PlayingCard
            v-if="playedBySeat.W !== undefined"
            :card="playedBySeat.W"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.W ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.W ?? -1)"
          />
          <span v-if="orderBySeat.W" class="mini-order">{{ orderBySeat.W }}</span>
        </div>
        <div class="mini-slot mini-slot-e">
          <PlayingCard
            v-if="playedBySeat.E !== undefined"
            :card="playedBySeat.E"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.E ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.E ?? -1)"
          />
          <span v-if="orderBySeat.E" class="mini-order">{{ orderBySeat.E }}</span>
        </div>
        <div class="mini-slot mini-slot-s">
          <PlayingCard
            v-if="playedBySeat.S !== undefined"
            :card="playedBySeat.S"
            size="md"
            :show-key-icon="litSet.has(playedBySeat.S ?? -1)"
            :auto-lit="autoLitSet.has(playedBySeat.S ?? -1)"
          />
          <span v-if="orderBySeat.S" class="mini-order">{{ orderBySeat.S }}</span>
        </div>
      </div>

      <footer v-if="currentTrick" class="preview-footer">
        <span>领出 {{ SEAT_NAMES[currentTrick.leader] }}家</span>
        <span>赢家 {{ SEAT_NAMES[currentTrick.winner] }}家</span>
        <span class="preview-order-list">
          <template v-for="(play, index) in currentTrick.plays" :key="`order-${index}`">
            <b>{{ SEAT_NAMES[play.seat] }}</b>{{ cardLabel(play.card) }}<i v-if="index < currentTrick.plays.length - 1">→</i>
          </template>
        </span>
      </footer>

      <div class="preview-scores" aria-label="本副个人与队伍小分">
        <span v-for="row in seatScores" :key="`score-${row.seat}`">
          {{ row.name }} <b>{{ formatSigned(row.finalScore) }}</b>
        </span>
        <span class="preview-team-score">
          A 队 {{ formatSigned(teamScores.A) }} · B 队 {{ formatSigned(teamScores.B) }}
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.previous-deal-preview {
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

.preview-step {
  display: flex;
  gap: 3px;
}

.preview-step button {
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.08);
  color: #eaf5ee;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.preview-step button:hover {
  background: rgba(255, 225, 154, 0.18);
  color: #ffe19a;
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

.preview-scores {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 9px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(234, 245, 238, 0.72);
  font-size: 10px;
}

.preview-scores b {
  color: #ffe19a;
  font-weight: 800;
}

.preview-team-score {
  flex-basis: 100%;
  color: #eaf5ee;
  font-weight: 700;
}
</style>
