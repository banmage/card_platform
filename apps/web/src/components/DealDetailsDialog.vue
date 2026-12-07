<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import {
  HAND_SUIT_ORDER,
  PIG,
  cardLabel,
  cardRank,
  cardSuit,
  isKeyCard,
  type CardCode,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import type { DealRecord } from '@card-platform/pig-domain';
import { PLAY_COLUMNS, buildDealRoundScore, buildPlayRows, buildSeatGoods } from '../dealReview';

const props = defineProps<{
  modelValue: boolean;
  deals: readonly DealRecord[];
  currentRoundNumber?: number | null;
  currentDealNumber?: number | null;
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

interface DealOption {
  readonly dealNumber: number;
  readonly deal: DealRecord | null;
}

const selectedRoundNumber = ref<number | null>(null);
const selectedDealNumber = ref<number | null>(null);

/**
 * The live deal is not part of `deals` until it settles. Keep it selectable so
 * the dropdown matches the table's current 局/副, but leave its detail empty
 * until the record exists.
 */
const currentDealCompleted = computed(() => {
  const roundNumber = props.currentRoundNumber;
  const dealNumber = props.currentDealNumber;
  if (roundNumber === null || roundNumber === undefined) return true;
  if (dealNumber === null || dealNumber === undefined) return true;
  return props.deals.some(
    (deal) => deal.roundNumber === roundNumber && deal.dealNumber === dealNumber,
  );
});

const roundOptions = computed(() => {
  const rounds = new Set<number>();
  for (const deal of props.deals) rounds.add(deal.roundNumber);
  if (props.currentRoundNumber != null && !currentDealCompleted.value) {
    rounds.add(props.currentRoundNumber);
  }
  return [...rounds].sort((left, right) => left - right);
});

const dealOptions = computed<DealOption[]>(() => {
  if (selectedRoundNumber.value === null) return [];
  const options: DealOption[] = props.deals
    .filter((deal) => deal.roundNumber === selectedRoundNumber.value)
    .slice()
    .sort((left, right) => left.dealNumber - right.dealNumber)
    .map((deal) => ({ dealNumber: deal.dealNumber, deal }));
  if (
    props.currentRoundNumber === selectedRoundNumber.value &&
    props.currentDealNumber != null &&
    !currentDealCompleted.value
  ) {
    options.push({ dealNumber: props.currentDealNumber, deal: null });
    options.sort((left, right) => left.dealNumber - right.dealNumber);
  }
  return options;
});

const currentOption = computed(
  () => dealOptions.value.find((option) => option.dealNumber === selectedDealNumber.value) ?? null,
);
const currentDeal = computed(() => currentOption.value?.deal ?? null);

const playRows = computed(() => buildPlayRows(currentDeal.value));

function selectLatestDeal(): void {
  const rounds = roundOptions.value;
  if (rounds.length === 0) {
    selectedRoundNumber.value = null;
    selectedDealNumber.value = null;
    return;
  }
  selectedRoundNumber.value = rounds[rounds.length - 1] ?? null;
  const deals = dealOptions.value;
  selectedDealNumber.value = deals.length > 0 ? (deals[deals.length - 1]?.dealNumber ?? null) : null;
}

function onRoundChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const roundNumber = Number(target.value);
  selectedRoundNumber.value = Number.isFinite(roundNumber) ? roundNumber : null;
  const deals = dealOptions.value;
  selectedDealNumber.value = deals.length > 0 ? (deals[deals.length - 1]?.dealNumber ?? null) : null;
}

function onDealChange(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  const dealNumber = Number(target.value);
  selectedDealNumber.value = Number.isFinite(dealNumber) ? dealNumber : null;
}

const litSet = computed(() => new Set(currentDeal.value?.litCards.map(({ card }) => card) ?? []));
const autoLitSet = computed(
  () =>
    new Set(
      currentDeal.value?.litCards.filter(({ isAuto }) => isAuto).map(({ card }) => card) ?? [],
    ),
);

const sortedHands = computed<Record<Seat, CardCode[]>>(() => {
  const result = {} as Record<Seat, CardCode[]>;
  for (const seat of HAND_COLUMNS) {
    result[seat] = [...(currentDeal.value?.originalHands[seat] ?? [])].sort((left, right) => {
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

/** 自动亮出的牌在牌面外加方括号，与牌桌展示口径一致。 */
function markedRank(card: CardCode): string {
  const label = rankLabel(card);
  return autoLitSet.value.has(card) ? `[${label}]` : label;
}

function markedCardLabel(card: CardCode): string {
  const label = cardLabel(card);
  return autoLitSet.value.has(card) ? `[${label}]` : label;
}

const roundScore = computed(
  () =>
    buildDealRoundScore(props.deals, currentDeal.value) ?? {
      before: { A: 0, B: 0 },
      deal: { A: 0, B: 0 },
      after: { A: 0, B: 0 },
    },
);
const seatGoods = computed(() => buildSeatGoods(currentDeal.value));

function formatSigned(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function scoreClass(value: number): string {
  return value > 0 ? 'score-positive' : value < 0 ? 'score-negative' : 'score-zero';
}

function litLabel(card: CardCode): string {
  return cardLabel(card);
}

/** 亮猪者最终自收 ♠Q 时记窝猪，需要在货列表里用中文特别标注。 */
function isPigLighter(seat: Seat, card: CardCode): boolean {
  return card === PIG && (currentDeal.value?.score.players[seat].pigAdjustment ?? 0) !== 0;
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
    if (visible) {
      selectLatestDeal();
      window.addEventListener('keydown', onKeydown);
    } else {
      window.removeEventListener('keydown', onKeydown);
    }
  },
  { immediate: true },
);

watch(
  () => props.deals,
  () => {
    if (props.modelValue && currentDeal.value === null) selectLatestDeal();
  },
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
        aria-label="已出牌牌副复盘"
      >
        <header class="deal-dialog-header">
          <div>
            <p class="deal-dialog-kicker">牌副复盘</p>
          </div>
          <button type="button" class="deal-dialog-close" aria-label="关闭" @click="close">×</button>
        </header>

        <div v-if="roundOptions.length === 0" class="deal-dialog-empty">
          完成第一副牌后，这里会显示已出牌记录。
        </div>

        <template v-else>
          <div class="replay-toolbar">
            <label class="replay-field">
              <select aria-label="局" :value="selectedRoundNumber ?? ''" @change="onRoundChange">
                <option v-for="roundNumber in roundOptions" :key="`round-${roundNumber}`" :value="roundNumber">
                  第 {{ roundNumber }} 局
                </option>
              </select>
            </label>
            <label class="replay-field">
              <select aria-label="副" :value="selectedDealNumber ?? ''" @change="onDealChange">
                <option v-for="deal in dealOptions" :key="`deal-${deal.dealNumber}`" :value="deal.dealNumber">
                  第 {{ deal.dealNumber }} 副
                </option>
              </select>
            </label>
            <div v-if="currentDeal" class="replay-summary">
              <div class="summary-item">
                <span>亮牌</span>
                <strong v-if="currentDeal.litCards.length === 0" class="muted">无人亮牌</strong>
                <strong v-else class="lit-list">
                  <span v-for="light in currentDeal.litCards" :key="`lit-${light.card}`" class="lit-chip">
                    {{ litLabel(light.card) }} · {{ SEAT_NAMES[light.seat] }}家
                    <i v-if="light.isAuto">自动</i>
                  </span>
                </strong>
              </div>
            </div>
          </div>

          <div v-if="!currentDeal" class="deal-dialog-empty">
            第 {{ selectedRoundNumber }} 局第 {{ selectedDealNumber }} 副尚未结束，暂无可查看信息。
          </div>

          <template v-else>
            <section class="deal-section">
              <h3>
                本副计分
                <span>本副前局总分 + 本副小分 = 本副后局总分</span>
              </h3>
              <div class="deal-score-table">
                <div class="deal-score-row deal-score-head">
                  <span></span>
                  <span>A 队</span>
                  <span>B 队</span>
                </div>
                <div class="deal-score-row">
                  <span>本副前局总分</span>
                  <strong :class="scoreClass(roundScore.before.A)">{{ formatSigned(roundScore.before.A) }}</strong>
                  <strong :class="scoreClass(roundScore.before.B)">{{ formatSigned(roundScore.before.B) }}</strong>
                </div>
                <div class="deal-score-row deal-score-current">
                  <span>本副小分</span>
                  <strong :class="scoreClass(roundScore.deal.A)">{{ formatSigned(roundScore.deal.A) }}</strong>
                  <strong :class="scoreClass(roundScore.deal.B)">{{ formatSigned(roundScore.deal.B) }}</strong>
                </div>
                <div class="deal-score-row">
                  <span>本副后局总分</span>
                  <strong :class="scoreClass(roundScore.after.A)">{{ formatSigned(roundScore.after.A) }}</strong>
                  <strong :class="scoreClass(roundScore.after.B)">{{ formatSigned(roundScore.after.B) }}</strong>
                </div>
              </div>
            </section>

            <section class="deal-section">
              <h3>
                四家持牌
                <span>亮牌为金色底 · 被迫自动亮牌加方括号</span>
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
                      >{{ markedRank(card) }}</span>
                      <span v-if="cardsOf(seat, row.suit).length === 0" class="void">—</span>
                    </span>
                  </div>
                </article>
              </div>
            </section>

            <section class="deal-section">
              <h3>
                四家所得货
                <span>只列猪、羊、变与红桃；普通计分无关牌不列</span>
              </h3>
              <div class="goods-grid">
                <article v-for="seat in HAND_COLUMNS" :key="`goods-${seat}`" class="goods-card">
                  <header>
                    <strong>{{ SEAT_NAMES[seat] }}家</strong>
                    <span>{{ seat === 'S' || seat === 'N' ? 'A 队' : 'B 队' }}</span>
                    <em>{{ seatGoods[seat].length }} 张</em>
                  </header>
                  <div v-if="seatGoods[seat].length > 0" class="goods-list">
                    <span
                      v-for="card in seatGoods[seat]"
                      :key="`goods-${seat}-${card}`"
                      class="goods-chip"
                      :class="{
                        red: isRed(card),
                        key: isKeyCard(card),
                        lit: litSet.has(card),
                      }"
                      :title="cardLabel(card)"
                    >{{ markedCardLabel(card) }}<i
                        v-if="isPigLighter(seat, card)"
                        class="pig-lighter-tag"
                      >窝猪</i></span>
                  </div>
                  <span v-else class="goods-empty">无货</span>
                </article>
              </div>
            </section>

            <section class="deal-section">
              <h3>
                全部出牌过程
                <span>
                  表头按北→西→南→东循环 ·
                  每墩从领出座位起按出牌顺序占位，空位留空 · 金框为该墩赢家
                </span>
              </h3>
              <div class="play-table">
                <div class="play-row play-header">
                  <span class="play-trick-no">墩</span>
                  <span
                    v-for="(position, columnIndex) in PLAY_COLUMNS"
                    :key="`head-${columnIndex}`"
                    class="play-cell play-seat-head"
                  >{{ SEAT_NAMES[position] }}</span>
                </div>
                <div v-for="row in playRows" :key="`trick-${row.index}`" class="play-row">
                  <span class="play-trick-no">{{ row.index + 1 }}</span>
                  <span
                    v-for="(cell, columnIndex) in row.cells"
                    :key="`trick-${row.index}-${columnIndex}`"
                    class="play-cell"
                    :class="{ winner: cell.card !== null && row.winner === cell.position }"
                  >
                    <span
                      v-if="cell.card !== null"
                      class="play-card-text"
                      :class="{ red: isRed(cell.card) }"
                    >{{ cardLabel(cell.card) }}</span>
                  </span>
                </div>
              </div>
            </section>
          </template>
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
  overflow-y: auto;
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

.replay-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 10px;
  padding: 10px 22px;
  border-bottom: 1px solid #e8eee5;
  background: #fff;
}

.replay-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #5c6c62;
  font-size: 14px;
  font-weight: 700;
}

.replay-field select {
  min-width: 104px;
  padding: 5px 26px 5px 10px;
  border: 1px solid #d2dfd1;
  border-radius: 6px;
  background: #fff;
  color: #23382c;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
}

.replay-field select:focus {
  outline: 2px solid #48a770;
  outline-offset: 1px;
}

.replay-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 18px;
  min-width: 0;
}

.summary-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  font-size: 14px;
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
  flex: none;
  padding: 14px 22px 4px;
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

.deal-score-table {
  display: grid;
  width: fit-content;
  min-width: 320px;
  overflow: hidden;
  border: 1px solid #dfe7e2;
  border-radius: 9px;
  background: #fff;
}

.deal-score-row {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) 88px 88px;
  align-items: baseline;
  gap: 10px;
  padding: 6px 12px;
  border-top: 1px solid #eef2ec;
}

.deal-score-row:first-child {
  border-top: 0;
}

.deal-score-row > :not(:first-child) {
  text-align: right;
}

.deal-score-row > span:first-child {
  color: #5c6c62;
  font-size: 12px;
  font-weight: 700;
}

.deal-score-row strong {
  color: #23382c;
  font-family: 'Arial', 'Helvetica Neue', 'Liberation Sans', 'Segoe UI', sans-serif;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
}

.deal-score-head {
  padding-top: 5px;
  padding-bottom: 5px;
  background: #f7faf4;
  color: #8a9a90;
  font-size: 11px;
  font-weight: 800;
}

.deal-score-head span:nth-child(2) {
  color: #9a7422;
}

.deal-score-head span:nth-child(3) {
  color: #2f6f8f;
}

.deal-score-current {
  background: #fff8e5;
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

.goods-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.goods-card {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid #dfe7e2;
  border-radius: 9px;
  background: #fff;
}

.goods-card header {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 6px;
  color: #14563a;
}

.goods-card header strong {
  font-size: 13px;
}

.goods-card header span {
  color: #8a9a90;
  font-size: 10px;
}

.goods-card header em {
  margin-left: auto;
  color: #9aa89f;
  font-size: 10px;
  font-style: normal;
  font-weight: 700;
}

.goods-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.goods-chip {
  display: inline-block;
  padding: 0 3px;
  border-radius: 4px;
  color: #23382c;
  font-size: 15px;
  font-weight: 800;
  line-height: 1.4;
}

.goods-chip.red {
  color: #c0392b;
}

.goods-chip.key {
  text-decoration: underline;
  text-decoration-color: #d9a300;
  text-decoration-thickness: 2px;
  text-underline-offset: 2px;
}

.goods-chip.lit {
  background: #fff1bf;
  box-shadow: inset 0 0 0 1px #d9a300;
}

.pig-lighter-tag {
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: #fff1bf;
  color: #7a5b12;
  font-size: 9px;
  font-style: normal;
  font-weight: 800;
  text-decoration: none;
}

.goods-empty {
  color: #b8c4bc;
  font-size: 11px;
}

.play-table {
  display: flex;
  max-height: 420px;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 14px;
  overflow: auto;
  border: 1px solid #e2e9df;
  border-radius: 9px;
  background: #fff;
}

.play-row {
  display: grid;
  min-width: 620px;
  grid-template-columns: 56px repeat(7, minmax(0, 1fr));
  gap: 4px;
  align-items: center;
  padding: 3px 8px;
  border-top: 1px solid #eef2ec;
  background: #fbfcf8;
}

.play-row:nth-child(even) {
  background: #f7faf4;
}

.play-row:first-child {
  border-top: 0;
}

.play-header {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #eaf1e6;
  color: #5c6c62;
  font-size: 11px;
  font-weight: 800;
}

.play-trick-no {
  display: flex;
  justify-content: center;
  color: #5c6c62;
  font-size: 12px;
  font-weight: 800;
  text-align: center;
}

.play-cell {
  position: relative;
  display: flex;
  align-items: baseline;
  justify-content: center;
  gap: 3px;
  min-width: 0;
  padding: 3px 4px;
  border-radius: 5px;
}

.play-header .play-cell {
  padding: 0;
  background: transparent;
}

.play-seat-head {
  color: #5c6c62;
  font-size: 12px;
  font-weight: 800;
}

.play-cell.winner {
  background: #fff7dd;
  box-shadow: inset 0 0 0 1px #d9a300;
}

.play-card-text {
  overflow: hidden;
  color: #23382c;
  font-size: 18px;
  font-weight: 900;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.play-card-text.red {
  color: #c0392b;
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
  .deal-section {
    flex: none;
  }

  .deal-section h3 {
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
  }

  .deal-dialog-header {
    padding: 14px 16px 10px;
  }

  .deal-section {
    padding: 12px 16px 4px;
  }

  .replay-toolbar {
    padding: 10px 16px;
  }

  .replay-summary {
    flex-basis: 100%;
    justify-content: flex-start;
  }

  .deal-score-table {
    width: 100%;
    min-width: 0;
  }

  .deal-score-row {
    grid-template-columns: minmax(0, 1fr) 64px 64px;
    gap: 6px;
    padding: 5px 9px;
  }

  .hands-grid,
  .goods-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .play-row {
    min-width: 560px;
    grid-template-columns: 46px repeat(7, minmax(0, 1fr));
    gap: 2px;
    padding: 2px 5px;
  }

  .play-card-text {
    font-size: 15px;
  }

  .play-seat-head {
    font-size: 11px;
  }
}
</style>
