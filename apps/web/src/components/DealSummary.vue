<script setup lang="ts">
import { computed } from 'vue';
import {
  PIG,
  cardLabel,
  cardSuit,
  isKeyCard,
  type CardCode,
  type DealRecord,
  type Seat,
  type Team,
  type TeamValues,
} from '@card-platform/pig-domain';
import { buildSeatGoods } from '../dealReview';

const props = defineProps<{
  deal: DealRecord;
  /** 本副实际计入本局的小分变化；满贯置分时不能直接使用 score.teams。 */
  teamScores?: TeamValues | null;
}>();

const SEAT_NAMES: Readonly<Record<Seat, string>> = { N: '北', E: '东', S: '南', W: '西' };
const TEAM_ORDER: readonly Team[] = ['A', 'B'];
const TEAM_SEATS: Readonly<Record<Team, readonly Seat[]>> = {
  A: ['S', 'N'],
  B: ['E', 'W'],
};
const TEAM_SEAT_LABELS: Readonly<Record<Team, string>> = {
  A: '南 / 北',
  B: '东 / 西',
};

const seatGoods = computed(() => buildSeatGoods(props.deal));
const players = computed(() => props.deal.score.players);
const teams = computed(() => props.teamScores ?? props.deal.score.teams);
const settlement = computed(() => props.deal.roundSettlement);
const pigHeads = computed(() => settlement.value?.pigHeads ?? { A: 0, B: 0 });
const title = computed(() => (settlement.value ? '本局结束' : '本副结束'));

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function scoreClass(value: number): string {
  return value > 0 ? 'score-positive' : value < 0 ? 'score-negative' : 'score-zero';
}

function isRed(card: CardCode): boolean {
  const suit = cardSuit(card);
  return suit === '♥' || suit === '♦';
}

/** 亮猪者最终自收 ♠Q 时记窝猪（R-54），猪头需标黑并加注。 */
function isNestPig(seat: Seat, card: CardCode): boolean {
  return card === PIG && players.value[seat].pigAdjustment !== 0;
}
</script>

<template>
  <section class="deal-summary" :aria-label="`第 ${deal.roundNumber} 局第 ${deal.dealNumber} 副 ${title}`">
    <header class="deal-summary-head">
      <span class="deal-summary-kicker">第 {{ deal.roundNumber }} 局 · 第 {{ deal.dealNumber }} 副</span>
      <strong class="deal-summary-title" :class="{ 'is-round-end': settlement }">{{ title }}</strong>
    </header>

    <div class="deal-summary-table">
      <div class="deal-summary-table-head">
        <div
          v-for="team in TEAM_ORDER"
          :key="`summary-head-${team}`"
          class="summary-column-head"
          :class="`summary-team-${team === 'A' ? 'a' : 'b'}`"
        >
          <strong>{{ team }} 队</strong>
          <span>{{ TEAM_SEAT_LABELS[team] }}</span>
        </div>
      </div>

      <div class="deal-summary-seats">
        <div
          v-for="team in TEAM_ORDER"
          :key="`summary-seats-${team}`"
          class="summary-seat-column"
        >
          <article
            v-for="seat in TEAM_SEATS[team]"
            :key="`summary-${seat}`"
            class="deal-summary-seat"
          >
            <div class="summary-seat-head">
              <span class="summary-seat-name">{{ SEAT_NAMES[seat] }}家</span>
              <strong class="summary-seat-score" :class="scoreClass(players[seat].finalScore)">
                {{ formatSigned(players[seat].finalScore) }}
              </strong>
            </div>
            <div class="summary-seat-goods">
              <span v-if="seatGoods[seat].length === 0" class="summary-goods-empty">无货</span>
              <span
                v-for="card in seatGoods[seat]"
                :key="`summary-${seat}-${card}`"
                class="summary-goods-chip"
                :class="{
                  red: isRed(card),
                  key: isKeyCard(card),
                  'is-nest-pig': isNestPig(seat, card),
                }"
                :title="cardLabel(card)"
              >
                <i
                  v-if="card === PIG"
                  class="summary-goods-pig"
                  :class="{ 'is-black': isNestPig(seat, card) }"
                  aria-hidden="true"
                >🐷</i>
                <span class="summary-goods-label">{{ cardLabel(card) }}</span>
                <i v-if="isNestPig(seat, card)" class="summary-nest-pig-tag">窝猪</i>
              </span>
            </div>
          </article>
        </div>
      </div>

      <div class="deal-summary-teams">
        <div
          v-for="team in TEAM_ORDER"
          :key="`summary-total-${team}`"
          class="summary-team-total"
          :class="`summary-team-${team === 'A' ? 'a' : 'b'}`"
        >
          <span>{{ team }} 队 · {{ TEAM_SEAT_LABELS[team] }} 本副总得分</span>
          <strong :class="scoreClass(teams[team])">{{ formatSigned(teams[team]) }}</strong>
        </div>
      </div>

      <div v-if="settlement" class="deal-summary-pigs">
        <div
          v-for="team in TEAM_ORDER"
          :key="`summary-pig-${team}`"
          class="summary-pig-cell"
          :class="`summary-team-${team === 'A' ? 'a' : 'b'}`"
        >
          <span
            v-if="pigHeads[team] > 0"
            class="summary-pig"
            role="img"
            :aria-label="`${team} 队画 ${pigHeads[team]} 个猪头`"
          >
            <svg class="summary-pig-art" viewBox="0 0 120 112" aria-hidden="true">
              <path d="M26 38 L15 8 L47 23 Z" fill="#f6a9ba" stroke="#241f1c" stroke-width="4" stroke-linejoin="round" />
              <path d="M94 38 L105 8 L73 23 Z" fill="#f6a9ba" stroke="#241f1c" stroke-width="4" stroke-linejoin="round" />
              <ellipse cx="60" cy="61" rx="45" ry="40" fill="#f6a9ba" stroke="#241f1c" stroke-width="4" />
              <circle cx="43" cy="53" r="5.5" fill="#241f1c" />
              <circle cx="77" cy="53" r="5.5" fill="#241f1c" />
              <ellipse cx="60" cy="79" rx="20" ry="13.5" fill="#ef8ea5" stroke="#241f1c" stroke-width="3.5" />
              <ellipse cx="53" cy="79" rx="3.2" ry="4.8" fill="#241f1c" />
              <ellipse cx="67" cy="79" rx="3.2" ry="4.8" fill="#241f1c" />
              <circle cx="30" cy="69" r="5" fill="#ef8ea5" opacity="0.75" />
              <circle cx="90" cy="69" r="5" fill="#ef8ea5" opacity="0.75" />
            </svg>
            <i v-if="pigHeads[team] > 1" class="summary-pig-count">×{{ pigHeads[team] }}</i>
          </span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.deal-summary {
  position: absolute;
  z-index: 20;
  top: 50%;
  left: 50%;
  display: grid;
  width: min(620px, calc(100vw - 28px));
  max-height: calc(100vh - 150px);
  gap: 10px;
  overflow-y: auto;
  padding: 14px 16px 12px;
  border: 1px solid rgba(255, 225, 154, 0.45);
  border-radius: 14px;
  background: linear-gradient(180deg, rgba(9, 46, 30, 0.97), rgba(4, 25, 16, 0.98));
  box-shadow:
    0 18px 48px rgba(0, 0, 0, 0.5),
    inset 0 0 0 1px rgba(255, 255, 255, 0.04);
  color: #eaf5ee;
  transform: translate(-50%, -50%);
}

.deal-summary-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px 12px;
  padding-bottom: 8px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}

.deal-summary-kicker {
  color: rgba(234, 245, 238, 0.68);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.deal-summary-title {
  color: #ffe19a;
  font-size: 20px;
  font-weight: 900;
  letter-spacing: 0.12em;
}

.deal-summary-title.is-round-end {
  color: #ffcf6b;
  text-shadow: 0 0 16px rgba(255, 207, 107, 0.45);
}

/* 表头行：左 A 队（南/北），右 B 队（东/西）。 */
.deal-summary-table {
  position: relative;
  display: grid;
  gap: 8px;
}

/* 中缝分隔线让左右两栏在收货、总分和猪头各行都保持明确边界。 */
.deal-summary-table::before {
  content: '';
  position: absolute;
  z-index: 0;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 1px;
  background: linear-gradient(
    180deg,
    rgba(255, 225, 154, 0.08),
    rgba(255, 225, 154, 0.32),
    rgba(255, 225, 154, 0.08)
  );
  pointer-events: none;
  transform: translateX(-50%);
}

.deal-summary-table > * {
  position: relative;
  z-index: 1;
}

.deal-summary-table-head,
.deal-summary-seats,
.deal-summary-teams,
.deal-summary-pigs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.summary-column-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
}

.summary-column-head.summary-team-a {
  background: rgba(158, 240, 189, 0.14);
  box-shadow: inset 3px 0 0 #9ef0bd;
}

.summary-column-head.summary-team-b {
  background: rgba(255, 214, 102, 0.14);
  box-shadow: inset -3px 0 0 #ffd666;
}

.summary-column-head strong {
  color: #ffe19a;
  font-size: 14px;
  font-weight: 900;
  letter-spacing: 0.08em;
}

.summary-column-head span {
  color: rgba(234, 245, 238, 0.7);
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
}

.summary-seat-column {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 8px;
}

.deal-summary-seat {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
  padding: 7px 8px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.04);
}

.summary-seat-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.summary-seat-name {
  color: #ffe19a;
  font-size: 13px;
  font-weight: 900;
}

.summary-seat-score {
  margin-left: auto;
  font-family: 'Arial', 'Helvetica Neue', 'Liberation Sans', 'Segoe UI', sans-serif;
  font-size: 17px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.summary-seat-goods {
  display: flex;
  min-height: 20px;
  flex-wrap: wrap;
  gap: 2px 4px;
}

.summary-goods-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.08);
  color: #eaf5ee;
  font-family: var(--card-symbol-font);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.summary-goods-chip.red {
  color: #ff8d7d;
}

.summary-goods-chip.key {
  background: rgba(255, 225, 154, 0.16);
  box-shadow: inset 0 0 0 1px rgba(255, 225, 154, 0.45);
  color: #ffe19a;
}

.summary-goods-chip.key .summary-goods-label {
  text-decoration: underline;
  text-decoration-color: #d9a300;
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}

.summary-goods-pig {
  font-family: 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif;
  font-size: 14px;
  font-style: normal;
  line-height: 1;
}

/* R-54 窝猪：猪头整体压成黑色，并保留“窝猪”文字标记。 */
.summary-goods-pig.is-black {
  filter: brightness(0) saturate(100%);
}

.summary-goods-chip.is-nest-pig {
  background: #f3ead7;
  box-shadow: inset 0 0 0 1px #241f1c;
  color: #111;
}

.summary-goods-chip.is-nest-pig .summary-goods-label {
  text-decoration-color: #241f1c;
}

.summary-nest-pig-tag {
  margin-left: 1px;
  padding: 0 3px;
  border-radius: 3px;
  background: #241f1c;
  color: #f3ead7;
  font-family: 'Arial', 'Helvetica Neue', 'Liberation Sans', 'Segoe UI', sans-serif;
  font-size: 9px;
  font-style: normal;
  font-weight: 800;
  line-height: 1.5;
}

.summary-goods-empty {
  color: rgba(234, 245, 238, 0.42);
  font-size: 11px;
}

.summary-team-total {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 10px;
  border-radius: 9px;
  background: rgba(255, 225, 154, 0.08);
  text-align: left;
}

.summary-team-total.summary-team-a {
  box-shadow: inset 3px 0 0 #9ef0bd;
}

.summary-team-total.summary-team-b {
  box-shadow: inset -3px 0 0 #ffd666;
}

.summary-team-total span {
  color: rgba(234, 245, 238, 0.66);
  font-size: 10px;
  font-weight: 700;
}

.summary-team-total strong {
  font-family: 'Arial', 'Helvetica Neue', 'Liberation Sans', 'Segoe UI', sans-serif;
  font-size: 20px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
}

.summary-pig-cell {
  display: flex;
  min-height: 132px;
  align-items: center;
  justify-content: center;
  padding-top: 6px;
  border-radius: 10px;
}

.summary-pig-cell.summary-team-a {
  background: linear-gradient(180deg, rgba(158, 240, 189, 0.08), transparent 72%);
}

.summary-pig-cell.summary-team-b {
  background: linear-gradient(180deg, rgba(255, 214, 102, 0.08), transparent 72%);
}

.summary-pig {
  position: relative;
  display: inline-block;
  width: 128px;
  height: 120px;
  filter: drop-shadow(0 7px 12px rgba(0, 0, 0, 0.5));
  animation: summary-pig-drop 420ms cubic-bezier(0.22, 1.35, 0.36, 1) both;
}

.summary-pig-art {
  display: block;
  width: 100%;
  height: 100%;
}

.summary-pig-count {
  position: absolute;
  right: -8px;
  bottom: 0;
  padding: 0 6px;
  border-radius: 999px;
  background: #ffe19a;
  color: #2c2200;
  font-family: 'Arial', 'Helvetica Neue', 'Liberation Sans', 'Segoe UI', sans-serif;
  font-size: 14px;
  font-style: normal;
  font-weight: 900;
  line-height: 1.5;
}

@keyframes summary-pig-drop {
  from {
    opacity: 0;
    transform: translateY(-18px) scale(0.6);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .summary-pig {
    animation: none;
  }
}

@media (max-width: 720px) {
  .deal-summary {
    width: calc(100vw - 20px);
    max-height: calc(100vh - 110px);
    padding: 12px;
  }

  .deal-summary-title {
    font-size: 18px;
  }

  .deal-summary-table-head,
  .deal-summary-seats,
  .deal-summary-teams,
  .deal-summary-pigs {
    gap: 8px;
  }

  .summary-column-head {
    flex-wrap: wrap;
    gap: 2px 6px;
  }

  .summary-pig-cell {
    min-height: 108px;
  }

  .summary-pig {
    width: 96px;
    height: 90px;
  }
}
</style>
