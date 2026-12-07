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
import {
  PLAY_COLUMNS,
  buildDealExportData,
  buildDealRoundScore,
  buildPlayRows,
  buildSeatGoods,
  type DealExportScope,
} from '../dealReview';

const props = defineProps<{
  modelValue: boolean;
  deals: readonly DealRecord[];
  currentRoundNumber?: number | null;
  currentDealNumber?: number | null;
  /** Seats controlled by the local human; defaults to AI for all seats. */
  humanSeats?: readonly Seat[];
}>();

const emit = defineEmits<{ (e: 'update:modelValue', value: boolean): void }>();

const SEAT_NAMES: Record<Seat, string> = { S: '南', E: '东', N: '北', W: '西' };
const HAND_COLUMNS: readonly Seat[] = ['N', 'W', 'S', 'E'];
const GOODS_CORNERS: ReadonlyArray<{ seat: Seat; arrow: string }> = [
  { seat: 'N', arrow: '→' },
  { seat: 'E', arrow: '↓' },
  { seat: 'S', arrow: '←' },
  { seat: 'W', arrow: '↑' },
];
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
const exportMenuOpen = ref(false);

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
  exportMenuOpen.value = false;
  emit('update:modelValue', false);
}

function exportDealData(kind: DealExportScope['kind']): void {
  const roundNumber = selectedRoundNumber.value;
  const dealNumber = selectedDealNumber.value;
  let scope: DealExportScope;
  if (kind === 'all') {
    scope = { kind: 'all' };
  } else if (roundNumber === null) {
    return;
  } else if (kind === 'round') {
    scope = { kind: 'round', roundNumber };
  } else if (dealNumber !== null) {
    scope = { kind: 'deal', roundNumber, dealNumber };
  } else {
    return;
  }

  const data = buildDealExportData(props.deals, scope, {
    humanSeats: props.humanSeats ?? [],
  });
  if (data.deals.length === 0) return;
  const fileName =
    kind === 'deal'
      ? `gongzhu-round-${roundNumber}-deal-${dealNumber}.json`
      : kind === 'round'
        ? `gongzhu-round-${roundNumber}.json`
        : 'gongzhu-all-rounds.json';
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  exportMenuOpen.value = false;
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
      exportMenuOpen.value = false;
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
        @click="exportMenuOpen = false"
      >
        <header class="deal-dialog-header">
          <div>
            <p class="deal-dialog-kicker">牌副复盘</p>
          </div>
          <div class="deal-dialog-header-actions">
            <div class="export-menu-wrap" @click.stop>
              <button
                type="button"
                class="deal-dialog-export"
                aria-haspopup="menu"
                :aria-expanded="exportMenuOpen"
                @click="exportMenuOpen = !exportMenuOpen"
              >
                导出打牌数据
              </button>
              <div v-if="exportMenuOpen" class="export-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  :disabled="currentDeal === null"
                  @click="exportDealData('deal')"
                >
                  导出第 {{ selectedRoundNumber }} 局第 {{ selectedDealNumber }} 副
                </button>
                <button
                  type="button"
                  role="menuitem"
                  :disabled="selectedRoundNumber === null"
                  @click="exportDealData('round')"
                >
                  导出第 {{ selectedRoundNumber }} 局全部副
                </button>
                <button
                  type="button"
                  role="menuitem"
                  :disabled="deals.length === 0"
                  @click="exportDealData('all')"
                >
                  导出当前所有局
                </button>
              </div>
            </div>
            <button type="button" class="deal-dialog-close" aria-label="关闭" @click="close">×</button>
          </div>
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
            <div class="review-layout">
              <div class="review-left">
                <section class="deal-section deal-section-score">
                  <div class="deal-score-table">
                    <div class="deal-score-row deal-score-head">
                      <span>计分</span>
                      <span>A 队（南/北）</span>
                      <span>B 队（东/西）</span>
                    </div>
                    <div class="deal-score-row deal-score-current">
                      <span>本副小分</span>
                      <strong :class="scoreClass(roundScore.deal.A)">{{ formatSigned(roundScore.deal.A) }}</strong>
                      <strong :class="scoreClass(roundScore.deal.B)">{{ formatSigned(roundScore.deal.B) }}</strong>
                    </div>
                    <div class="deal-score-row">
                      <span>副前总分</span>
                      <strong :class="scoreClass(roundScore.before.A)">{{ formatSigned(roundScore.before.A) }}</strong>
                      <strong :class="scoreClass(roundScore.before.B)">{{ formatSigned(roundScore.before.B) }}</strong>
                    </div>
                    <div class="deal-score-row">
                      <span>副后总分</span>
                      <strong :class="scoreClass(roundScore.after.A)">{{ formatSigned(roundScore.after.A) }}</strong>
                      <strong :class="scoreClass(roundScore.after.B)">{{ formatSigned(roundScore.after.B) }}</strong>
                    </div>
                  </div>
                </section>

                <section class="deal-section deal-section-play">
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
              </div>

              <section class="deal-section deal-section-hands">
                <div class="hands-compass">
                  <article
                    v-for="seat in HAND_COLUMNS"
                    :key="`hand-${seat}`"
                    class="hand-card"
                    :class="`hand-pos-${seat}`"
                  >
                    <span class="hand-compass-mark" aria-hidden="true">{{ SEAT_NAMES[seat] }}</span>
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

                  <div class="compass-note">注：亮牌为金色底</div>

                  <div
                    v-for="corner in GOODS_CORNERS"
                    :key="`goods-${corner.seat}`"
                    class="goods-corner"
                    :class="`goods-pos-${corner.seat}`"
                  >
                    <p class="goods-corner-title">{{ SEAT_NAMES[corner.seat] }}(收获):</p>
                    <div v-if="seatGoods[corner.seat].length > 0" class="goods-list">
                      <span
                        v-for="card in seatGoods[corner.seat]"
                        :key="`goods-${corner.seat}-${card}`"
                        class="goods-chip"
                        :class="{
                          red: isRed(card),
                          key: isKeyCard(card),
                          lit: litSet.has(card),
                        }"
                        :title="cardLabel(card)"
                      >{{ markedCardLabel(card) }}<i
                          v-if="isPigLighter(corner.seat, card)"
                          class="pig-lighter-tag"
                        >窝猪</i></span>
                    </div>
                    <span v-else class="goods-empty">无货</span>
                    <span class="goods-arrow" aria-hidden="true">{{ corner.arrow }}</span>
                  </div>
                </div>
              </section>
            </div>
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
  --card-symbol-font: 'Segoe UI', 'Helvetica Neue', 'Arial Narrow', 'Noto Sans',
    sans-serif;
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

.deal-dialog-header-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 10px;
}

.export-menu-wrap {
  position: relative;
}

.deal-dialog-export {
  min-height: 34px;
  border: 1px solid #c9dccd;
  border-radius: 8px;
  background: #fff;
  color: #1d6b45;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
  cursor: pointer;
}

.deal-dialog-export:hover {
  border-color: #2f7d57;
  background: #f2f8f0;
}

.export-menu {
  position: absolute;
  z-index: 30;
  top: calc(100% + 6px);
  right: 0;
  display: grid;
  min-width: 218px;
  gap: 2px;
  padding: 6px;
  border: 1px solid #d7e2d6;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 14px 30px rgba(12, 40, 24, 0.22);
}

.export-menu button {
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #23382c;
  padding: 8px 10px;
  font-size: 12px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.export-menu button:hover:not(:disabled) {
  background: #eef6ea;
  color: #1d6b45;
}

.export-menu button:disabled {
  color: #a6b3aa;
  cursor: not-allowed;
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

.deal-score-head > span:first-child {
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
  padding: 11px 14px;
  background: #fff8e5;
}

.deal-score-current > span:first-child {
  font-size: 18px;
}

.deal-score-current strong {
  font-size: 22px;
}

/* Card suit/rank glyphs use a lighter face than the surrounding UI text. */
.suit-line .suit,
.hand-rank,
.goods-chip,
.play-card-text,
.lit-chip {
  font-family: var(--card-symbol-font);
  font-weight: 500;
}

.review-layout {
  display: grid;
  grid-template-columns: minmax(0, 430px) minmax(0, 1fr);
  align-items: start;
  gap: 16px 18px;
  padding: 14px 22px 12px;
}

.review-left {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
}

.review-layout .deal-section {
  padding: 0;
}

.hands-compass {
  display: grid;
  grid-template-columns: minmax(0, 0.72fr) minmax(0, 1fr) minmax(0, 0.72fr);
  grid-template-areas:
    'goodsN north goodsE'
    'west note east'
    'goodsW south goodsS';
  gap: 6px;
  align-items: stretch;
}

.goods-pos-N {
  grid-area: goodsN;
}

.goods-pos-E {
  grid-area: goodsE;
}

.goods-pos-S {
  grid-area: goodsS;
}

.goods-pos-W {
  grid-area: goodsW;
}

.compass-note {
  display: flex;
  grid-area: note;
  align-items: center;
  justify-content: center;
  padding: 0 4px;
  color: #9aa89f;
  font-size: 10px;
  font-weight: 600;
  text-align: center;
}

.hand-card {
  position: relative;
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid #dfe7e2;
  border-radius: 9px;
  background: #fff;
}

.hand-pos-N {
  grid-area: north;
  padding-bottom: 20px;
}

.hand-pos-W {
  grid-area: west;
  padding-right: 22px;
}

.hand-pos-S {
  grid-area: south;
  padding-top: 20px;
}

.hand-pos-E {
  grid-area: east;
  padding-left: 22px;
}

.hand-compass-mark {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 17px;
  border: 1px solid #cfe0d4;
  border-radius: 50%;
  background: #eef6ea;
  color: #2f7d57;
  font-size: 10px;
  font-weight: 800;
  line-height: 1;
}

.hand-pos-N .hand-compass-mark {
  bottom: 2px;
  left: 50%;
  transform: translateX(-50%);
}

.hand-pos-S .hand-compass-mark {
  top: 2px;
  left: 50%;
  transform: translateX(-50%);
}

.hand-pos-W .hand-compass-mark {
  top: 50%;
  right: 2px;
  transform: translateY(-50%);
}

.hand-pos-E .hand-compass-mark {
  top: 50%;
  left: 2px;
  transform: translateY(-50%);
}

.suit-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-height: 21px;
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
  gap: 1px 5px;
  min-width: 0;
}

.hand-rank {
  min-width: 18px;
  border-radius: 4px;
  color: #23382c;
  font-size: 16px;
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

.goods-corner {
  position: relative;
  align-self: center;
  min-width: 0;
  padding: 6px 8px;
  border: 1px solid #b9ded8;
  border-radius: 8px;
  background: #e6f6f3;
}

.goods-corner-title {
  margin: 0 0 4px;
  color: #2f6f66;
  font-size: 11px;
  font-weight: 800;
  white-space: nowrap;
}

.goods-corner .goods-list {
  gap: 2px;
}

.goods-corner .goods-chip {
  font-size: 13px;
}

.goods-arrow {
  position: absolute;
  color: #4a9c90;
  font-size: 13px;
  font-weight: 900;
  line-height: 1;
}

.goods-pos-N {
  align-self: start;
  padding-right: 16px;
}

.goods-pos-N .goods-arrow {
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
}

.goods-pos-E {
  align-self: end;
  padding-bottom: 15px;
}

.goods-pos-E .goods-arrow {
  bottom: 2px;
  left: 50%;
  transform: translateX(-50%);
}

.goods-pos-S {
  align-self: end;
  padding-left: 16px;
}

.goods-pos-S .goods-arrow {
  top: 50%;
  left: 4px;
  transform: translateY(-50%);
}

.goods-pos-W {
  align-self: start;
  padding-top: 15px;
}

.goods-pos-W .goods-arrow {
  top: 2px;
  left: 50%;
  transform: translateX(-50%);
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
  width: fit-content;
  max-width: 100%;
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
  min-width: 0;
  grid-template-columns: 36px repeat(7, 46px);
  gap: 2px;
  align-items: center;
  padding: 1px 5px;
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
  font-size: 11px;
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
  padding: 1px 2px;
  border-radius: 5px;
}

.play-header .play-cell {
  padding: 0;
  background: transparent;
}

.play-seat-head {
  color: #5c6c62;
  font-size: 11px;
  font-weight: 800;
}

.play-cell.winner {
  background: #fff7dd;
  box-shadow: inset 0 0 0 1px #d9a300;
}

.play-card-text {
  overflow: hidden;
  color: #23382c;
  font-size: 15px;
  font-weight: 900;
  line-height: 1.15;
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

  .deal-score-current {
    padding: 9px 10px;
  }

  .review-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .play-card-text {
    font-size: 13px;
  }

  .play-seat-head {
    font-size: 11px;
  }
}
</style>
