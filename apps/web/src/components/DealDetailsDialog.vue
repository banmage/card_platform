<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from 'vue';
import {
  HAND_SUIT_ORDER,
  SEATS,
  cardLabel,
  cardRank,
  cardSuit,
  isKeyCard,
  type CardCode,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import type { DealRecord } from '@card-platform/pig-domain';
import { resolveTrickWinner, type TrickPlay } from '@card-platform/pig-domain';

const props = defineProps<{
  modelValue: boolean;
  deal: DealRecord | null;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const SEAT_NAMES: Record<Seat, string> = { S: '南', E: '东', N: '北', W: '西' };
const HAND_COLUMNS: readonly Seat[] = ['N', 'W', 'S', 'E'];
const RANK_LABELS: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const SUIT_ROWS: ReadonlyArray<{ suit: Suit; label: string; red: boolean }> = HAND_SUIT_ORDER.map(
  (suit) => ({
    suit,
    label: suit,
    red: suit === '♥' || suit === '♦',
  }),
);

interface TrickView {
  index: number;
  leader: Seat;
  winner: Seat;
  plays: readonly TrickPlay[];
}

const litSet = computed(() => new Set(props.deal?.litCards.map(({ card }) => card) ?? []));

const sortedHands = computed<Record<Seat, CardCode[]>>(() => {
  const result = {} as Record<Seat, CardCode[]>;
  for (const seat of HAND_COLUMNS) {
    result[seat] = [...(props.deal?.originalHands[seat] ?? [])].sort((left, right) => {
      const suitDiff = HAND_SUIT_ORDER.indexOf(cardSuit(left)) - HAND_SUIT_ORDER.indexOf(cardSuit(right));
      return suitDiff !== 0 ? suitDiff : cardRank(right) - cardRank(left);
    });
  }
  return result;
});

function cardsOf(seat: Seat, suit: Suit): CardCode[] {
  return sortedHands.value[seat].filter((card) => cardSuit(card) === suit);
}

function rankLabel(card: CardCode): string {
  const rank = cardRank(card);
  return RANK_LABELS[rank] ?? String(rank);
}

function isRed(card: CardCode): boolean {
  const suit = cardSuit(card);
  return suit === '♥' || suit === '♦';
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

const teamScores = computed(() => props.deal?.score.teams ?? { A: 0, B: 0 });
const seatScoreRows = computed(() => {
  const players = props.deal?.score.players;
  if (!players) return [];
  return SEATS.map((seat) => ({
    ...players[seat],
    seat,
    name: SEAT_NAMES[seat],
    team: seat === 'S' || seat === 'N' ? 'A' : 'B',
  }));
});

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function scoreClass(value: number): string {
  return value > 0 ? 'score-positive' : value < 0 ? 'score-negative' : 'score-zero';
}

function litLabel(card: CardCode): string {
  return cardLabel(card);
}

function close(): void {
  emit('update:modelValue', false);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') close();
}

watch(
  () => props.modelValue,
  (visible) => {
    if (visible) window.addEventListener('keydown', onKeydown);
    else window.removeEventListener('keydown', onKeydown);
  },
  { immediate: true },
);

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));
</script>

<template>
  <Teleport to="body">
    <div v-if="modelValue" class="deal-dialog-backdrop" @click.self="close">
      <section
        class="deal-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="最近完成牌副的出牌详情"
      >
        <header class="deal-dialog-header">
          <div>
            <p class="deal-dialog-kicker">DEAL REVIEW · 出牌详情</p>
            <h2 v-if="deal">第 {{ deal.roundNumber }} 局 · 第 {{ deal.dealNumber }} 副</h2>
            <h2 v-else>暂无已完成的牌副</h2>
            <p v-if="deal" class="deal-dialog-subtitle">
              四家持牌、亮牌与全部出牌记录（按实际出牌顺序）
            </p>
          </div>
          <button type="button" class="deal-dialog-close" aria-label="关闭" @click="close">×</button>
        </header>

        <div v-if="!deal" class="deal-dialog-empty">
          完成第一副牌后，这里会显示最近一副的四家持牌、亮牌和逐墩出牌数据。
        </div>

        <template v-else>
          <div class="deal-summary">
            <div class="summary-item">
              <span>本副小分</span>
              <strong>
                A <em :class="scoreClass(teamScores.A)">{{ formatSigned(teamScores.A) }}</em>
                <i>/</i>
                B <em :class="scoreClass(teamScores.B)">{{ formatSigned(teamScores.B) }}</em>
              </strong>
            </div>
            <div class="summary-item">
              <span>亮牌</span>
              <strong v-if="deal.litCards.length === 0" class="muted">无人亮牌</strong>
              <strong v-else class="lit-list">
                <span v-for="light in deal.litCards" :key="`lit-${light.card}`" class="lit-chip">
                  {{ litLabel(light.card) }} · {{ SEAT_NAMES[light.seat] }}家
                  <i v-if="light.isAuto">自动</i>
                </span>
              </strong>
            </div>
          </div>

          <section class="deal-section deal-score-section">
            <h3>
              四家计分
              <span>先算个人正式分，再合计队小分；牌桌“本局累计”是该局各副之和</span>
            </h3>
            <div class="seat-score-table">
              <div class="seat-score-row seat-score-header">
                <span>座位</span>
                <span>基础</span>
                <span>亮牌</span>
                <span>全红</span>
                <span>窝猪</span>
                <span>变压器</span>
                <span>正式分</span>
              </div>
              <div
                v-for="row in seatScoreRows"
                :key="`seat-score-${row.seat}`"
                class="seat-score-row"
                :class="{ 'is-pig-lighter': row.pigAdjustment !== 0 }"
              >
                <span class="seat-score-seat">
                  {{ row.name }}家
                  <i>{{ row.team }} 队</i>
                </span>
                <span :class="scoreClass(row.baseScore)">{{ formatSigned(row.baseScore) }}</span>
                <span :class="scoreClass(row.lightingAdjustment)">{{ formatSigned(row.lightingAdjustment) }}</span>
                <span :class="scoreClass(row.fullRedAdjustment)">{{ formatSigned(row.fullRedAdjustment) }}</span>
                <span :class="scoreClass(row.pigAdjustment)">
                  {{ formatSigned(row.pigAdjustment) }}
                  <i v-if="row.pigAdjustment !== 0" class="score-tag">窝猪</i>
                </span>
                <span :class="scoreClass(row.transformerAdjustment)">
                  {{ formatSigned(row.transformerAdjustment) }}
                  <i v-if="row.transformerMultiplier > 1" class="score-tag">×{{ row.transformerMultiplier }}</i>
                  <i v-else-if="row.isSoloTransformer" class="score-tag">独拿</i>
                </span>
                <span class="seat-score-final" :class="scoreClass(row.finalScore)">
                  {{ formatSigned(row.finalScore) }}
                </span>
              </div>
              <div class="seat-score-row seat-score-team">
                <span>A 队小分</span>
                <span class="seat-score-team-value" :class="scoreClass(teamScores.A)">
                  {{ formatSigned(teamScores.A) }}
                </span>
                <span>B 队小分</span>
                <span class="seat-score-team-value" :class="scoreClass(teamScores.B)">
                  {{ formatSigned(teamScores.B) }}
                </span>
                <span class="seat-score-team-note">队小分 = 两席正式分之和</span>
              </div>
            </div>
          </section>

          <section class="deal-section">
            <h3>
              四家持牌
              <span>结算后公开 · 已亮牌以金色底标出</span>
            </h3>
            <div class="hands-grid">
              <article v-for="seat in HAND_COLUMNS" :key="`hand-${seat}`" class="hand-card">
                <header>
                  <strong>{{ SEAT_NAMES[seat] }}家</strong>
                  <span>{{ seat === 'S' || seat === 'N' ? 'A 队' : 'B 队' }}</span>
                </header>
                <div v-for="row in SUIT_ROWS" :key="`hand-${seat}-${row.suit}`" class="suit-line">
                  <span class="suit" :class="{ red: row.red }">{{ row.label }}</span>
                  <span class="hand-ranks" :class="{ red: row.red }">
                    <span
                      v-for="card in cardsOf(seat, row.suit)"
                      :key="`hand-${seat}-${card}`"
                      class="hand-rank"
                      :class="{ lit: litSet.has(card), key: isKeyCard(card) }"
                      :title="isKeyCard(card) ? cardLabel(card) : undefined"
                    >{{ rankLabel(card) }}</span>
                    <span v-if="cardsOf(seat, row.suit).length === 0" class="void">—</span>
                  </span>
                </div>
              </article>
            </div>
          </section>

          <section class="deal-section">
            <h3>
              全部出牌过程
              <span>共 {{ tricks.length }} 墩 · 每墩按实际出牌顺序排列 · 金框为该墩赢家</span>
            </h3>
            <div class="play-table">
              <div class="play-row play-header">
                <span class="play-index">墩</span>
                <span class="play-cell">第 1 张</span>
                <span class="play-cell">第 2 张</span>
                <span class="play-cell">第 3 张</span>
                <span class="play-cell">第 4 张</span>
              </div>
              <div v-for="trick in tricks" :key="`trick-${trick.index}`" class="play-row">
                <span class="play-index">
                  {{ trick.index + 1 }}
                  <small>领 {{ SEAT_NAMES[trick.leader] }}</small>
                </span>
                <span
                  v-for="(play, playIndex) in trick.plays"
                  :key="`trick-${trick.index}-${playIndex}`"
                  class="play-cell"
                  :class="{ winner: play.seat === trick.winner }"
                >
                  <span class="play-order">{{ playIndex + 1 }}</span>
                  <span class="play-seat">{{ SEAT_NAMES[play.seat] }}</span>
                  <span class="play-card" :class="{ red: isRed(play.card) }">{{ cardLabel(play.card) }}</span>
                  <span v-if="play.seat === trick.winner" class="winner-tag">赢</span>
                </span>
              </div>
            </div>
          </section>
        </template>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.deal-dialog-backdrop {
  position: fixed;
  z-index: 2000;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
  background: rgba(3, 18, 12, 0.68);
  backdrop-filter: blur(3px);
}

.deal-dialog {
  display: flex;
  width: min(1120px, 96vw);
  max-height: 90vh;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #d7e2d6;
  border-radius: 16px;
  background: #fbfcf8;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
  color: #23382c;
}

.deal-dialog-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid #e2e9df;
  background:
    radial-gradient(ellipse at 10% 0%, rgba(72, 167, 112, 0.18), transparent 60%),
    #f7faf4;
}

.deal-dialog-kicker {
  margin: 0 0 4px;
  color: #2f7d57;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.16em;
}

.deal-dialog-header h2 {
  margin: 0;
  color: #1d3326;
  font-size: 24px;
}

.deal-dialog-subtitle {
  margin: 4px 0 0;
  color: #7a8a80;
  font-size: 12px;
}

.deal-dialog-close {
  display: grid;
  width: 34px;
  height: 34px;
  flex: none;
  place-items: center;
  border: 1px solid #d2dfd1;
  border-radius: 50%;
  background: #fff;
  color: #4f6257;
  font-size: 24px;
  line-height: 1;
  cursor: pointer;
}

.deal-dialog-close:hover {
  border-color: #2f7d57;
  color: #1d6b45;
}

.deal-dialog-empty {
  padding: 50px 24px;
  color: #7a8a80;
  font-size: 14px;
  text-align: center;
}

.deal-summary {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.6fr);
  gap: 10px 18px;
  padding: 12px 22px;
  border-bottom: 1px solid #e8eee5;
  background: #fff;
}

.summary-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  font-size: 12px;
}

.summary-item > span {
  flex: none;
  color: #7a8a80;
  font-weight: 700;
}

.summary-item strong {
  color: #2d4638;
  font-weight: 800;
}

.summary-item strong em {
  font-style: normal;
  font-weight: 900;
}

.summary-item strong i {
  margin: 0 4px;
  color: #a4b0a8;
  font-style: normal;
}

.deal-score-section {
  padding-bottom: 10px;
}

.seat-score-table {
  overflow-x: auto;
  border: 1px solid #e2e9df;
  border-radius: 9px;
  background: #fff;
}

.seat-score-row {
  display: grid;
  min-width: 620px;
  grid-template-columns: 1.2fr repeat(5, minmax(64px, 1fr)) minmax(76px, 1.1fr);
  gap: 6px;
  align-items: center;
  padding: 5px 10px;
  border-top: 1px solid #eef2ec;
  font-size: 11px;
  text-align: right;
}

.seat-score-row:first-child {
  border-top: 0;
}

.seat-score-row > span:first-child {
  text-align: left;
}

.seat-score-header {
  background: #f1f5ee;
  color: #5d6f62;
  font-size: 10px;
  font-weight: 800;
}

.seat-score-seat {
  color: #2d4638;
  font-weight: 800;
}

.seat-score-seat i,
.seat-score-row i {
  margin-left: 3px;
  color: #8a9a90;
  font-size: 9px;
  font-style: normal;
  font-weight: 700;
}

.seat-score-final {
  font-size: 12px;
  font-weight: 900;
}

.score-tag {
  display: inline-block;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: #fff1bf;
  color: #7a5b12 !important;
  font-size: 9px;
  font-weight: 800;
}

.seat-score-row.is-pig-lighter {
  background: #fffaf0;
}

.seat-score-team {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  gap: 8px 14px;
  background: #f7faf4;
  color: #5d6f62;
  font-weight: 700;
}

.seat-score-team-value {
  font-size: 12px;
  font-weight: 900;
}

.seat-score-team-note {
  margin-left: auto;
  color: #8a9a90;
  font-size: 10px;
  font-weight: 500;
}

.lit-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.lit-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 1px 7px;
  border: 1px solid #e5d6a8;
  border-radius: 999px;
  background: #fff8e5;
  color: #7a5b12;
  font-size: 11px;
}

.lit-chip i {
  padding: 0 4px;
  border-radius: 3px;
  background: #d9a300;
  color: #2c2200;
  font-size: 9px;
  font-style: normal;
  font-weight: 800;
}

.deal-section {
  min-height: 0;
  padding: 14px 22px 4px;
  overflow-y: auto;
}

.deal-section h3 {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin: 0 0 8px;
  color: #23382c;
  font-size: 14px;
}

.deal-section h3 span {
  color: #8a9a90;
  font-size: 10px;
  font-weight: 500;
}

.hands-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.hand-card {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid #dfe7e2;
  border-radius: 9px;
  background: #fff;
}

.hand-card header {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 4px;
  color: #14563a;
}

.hand-card header strong {
  font-size: 13px;
}

.hand-card header span {
  color: #8a9a90;
  font-size: 10px;
}

.suit-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-height: 23px;
}

.suit-line .suit {
  width: 16px;
  flex: none;
  text-align: center;
  font-size: 15px;
  line-height: 1.5;
}

.suit-line .suit.red,
.hand-ranks.red .hand-rank {
  color: #c0392b;
}

.hand-ranks {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 7px;
  min-width: 0;
}

.hand-rank {
  min-width: 18px;
  border-radius: 4px;
  color: #23382c;
  font-size: 17px;
  font-weight: 800;
  line-height: 1.35;
  text-align: center;
}

.hand-rank.lit {
  background: #fff1bf;
  box-shadow: inset 0 0 0 1px #d9a300;
}

.hand-rank.key {
  text-decoration: underline;
  text-decoration-color: #d9a300;
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}

.void {
  color: #b8c4bc;
  font-size: 12px;
}

.play-table {
  margin-bottom: 14px;
  overflow: hidden;
  border: 1px solid #e2e9df;
  border-radius: 9px;
  background: #fff;
}

.play-row {
  display: grid;
  grid-template-columns: 64px repeat(4, minmax(0, 1fr));
  gap: 6px;
  align-items: stretch;
  padding: 5px 9px;
  border-top: 1px solid #eef2ec;
}

.play-row:first-child {
  border-top: 0;
}

.play-header {
  background: #f1f5ee;
  color: #5d6f62;
  font-size: 10px;
  font-weight: 800;
}

.play-index {
  display: flex;
  flex-direction: column;
  justify-content: center;
  color: #5c6c62;
  font-size: 12px;
  font-weight: 800;
}

.play-index small {
  color: #9aa89f;
  font-size: 9px;
  font-weight: 600;
}

.play-cell {
  position: relative;
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  padding: 3px 6px;
  border-radius: 6px;
  background: #fbfcf8;
  font-size: 11px;
}

.play-header .play-cell {
  padding: 0;
  background: transparent;
}

.play-cell.winner {
  background: #fff7dd;
  box-shadow: inset 0 0 0 1px #d9a300;
}

.play-order {
  display: grid;
  width: 16px;
  height: 16px;
  flex: none;
  place-items: center;
  border-radius: 50%;
  background: #e8f0e3;
  color: #3d5a45;
  font-size: 9px;
  font-weight: 800;
}

.play-seat {
  flex: none;
  color: #7a8a80;
  font-size: 10px;
  font-weight: 700;
}

.play-card {
  overflow: hidden;
  color: #23382c;
  font-size: 14px;
  font-weight: 900;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.play-card.red {
  color: #c0392b;
}

.winner-tag {
  margin-left: auto;
  padding: 0 4px;
  border-radius: 3px;
  background: #d9a300;
  color: #2c2200;
  font-size: 9px;
  font-weight: 800;
}

.score-positive {
  color: #c0392b !important;
}

.score-negative {
  color: #1d7a4a !important;
}

.score-zero {
  color: #6b7a70 !important;
}

.muted {
  color: #9aa89f !important;
  font-weight: 500 !important;
}

@media (max-width: 760px) {
  .deal-dialog {
    max-height: 94vh;
    overflow-y: auto;
  }

  .deal-dialog-header,
  .deal-summary,
  .deal-section {
    flex: none;
  }

  .deal-section {
    overflow: visible;
  }

  .deal-section h3 {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }

  .deal-dialog-header {
    padding: 14px 16px 10px;
  }

  .deal-dialog-header h2 {
    font-size: 19px;
  }

  .deal-summary {
    grid-template-columns: 1fr;
    padding: 10px 16px;
  }

  .deal-section {
    padding: 12px 16px 4px;
  }

  .hands-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .play-row {
    grid-template-columns: 44px repeat(4, minmax(0, 1fr));
    gap: 3px;
    padding: 4px 6px;
  }

  .play-seat {
    display: none;
  }
}
</style>
