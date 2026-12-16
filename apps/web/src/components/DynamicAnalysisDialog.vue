<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  HAND_SUIT_ORDER,
  cardLabel,
  cardRank,
  cardSuit,
  type CardCode,
  type MatchGameState,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import {
  buildDynamicAnalysisView,
  type DynamicExternalCard,
} from '../dynamicAnalysis';

const props = defineProps<{
  modelValue: boolean;
  state: MatchGameState | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
}>();

const SUITS: readonly Suit[] = HAND_SUIT_ORDER;
const OPPONENT_SEATS = ['E', 'N', 'W'] as const;
type OpponentSeat = (typeof OPPONENT_SEATS)[number];
const OPPONENT_NAMES: Record<OpponentSeat, string> = {
  E: '东',
  N: '北',
  W: '西',
};
const SEAT_CHARS: Record<Seat, string> = {
  S: '南',
  E: '东',
  N: '北',
  W: '西',
};

const view = computed(() =>
  props.modelValue && props.state ? buildDynamicAnalysisView(props.state) : null,
);

const playedCardCount = computed(() => props.state?.playedCards.length ?? 0);
const unplayedCardCount = computed(() => 52 - playedCardCount.value);

const litCardSet = computed(
  () => new Set<CardCode>((props.state?.litCards ?? []).map((light) => light.card)),
);

const autoLitCardSet = computed(
  () =>
    new Set<CardCode>(
      (props.state?.litCards ?? [])
        .filter((light) => light.isAuto)
        .map((light) => light.card),
    ),
);

const selectedCard = ref<CardCode | null>(null);
const query = ref('');

interface HistoryPoint {
  readonly key: string;
  readonly label: string;
  readonly probabilities: Record<number, Record<OpponentSeat, number>>;
}

const history = ref<HistoryPoint[]>([]);
const historyDealKey = ref('');

const currentPointKey = computed(() => {
  if (!view.value || !props.state) return '';
  return `${props.state.trickNumber}-${props.state.currentTrick.length}`;
});

watch(
  view,
  (next) => {
    if (!next || !props.state) return;
    const dealKey = `${props.state.roundNumber}-${props.state.dealNumber}`;
    if (dealKey !== historyDealKey.value) {
      historyDealKey.value = dealKey;
      history.value = [];
      selectedCard.value = null;
    }

    const pointKey = `${props.state.trickNumber}-${props.state.currentTrick.length}`;
    const probabilities: Record<number, Record<OpponentSeat, number>> = {};
    for (const row of next.externalCards) {
      probabilities[row.card] = {
        E: row.probabilities.find((entry) => entry.seat === 'E')?.probability ?? 0,
        N: row.probabilities.find((entry) => entry.seat === 'N')?.probability ?? 0,
        W: row.probabilities.find((entry) => entry.seat === 'W')?.probability ?? 0,
      };
    }
    const point: HistoryPoint = {
      key: pointKey,
      label:
        props.state.phase === 'LIGHTING'
          ? '亮牌阶段'
          : props.state.currentTrick.length === 0
            ? `第 ${props.state.trickNumber} 墩开始`
            : `第 ${props.state.trickNumber} 墩 · 第 ${props.state.currentTrick.length + 1} 手前`,
      probabilities,
    };
    const existing = history.value.findIndex((entry) => entry.key === pointKey);
    if (existing >= 0) {
      history.value[existing] = point;
    } else {
      history.value.push(point);
    }

    if (selectedCard.value === null) {
      const preferred = next.externalCards.find((row) => row.isKey);
      selectedCard.value = (preferred ?? next.externalCards[0])?.card ?? null;
    }
  },
  { immediate: true },
);

const selectedRow = computed<DynamicExternalCard | null>(() => {
  const rows = view.value?.externalCards ?? [];
  return rows.find((row) => row.card === selectedCard.value) ?? rows[0] ?? null;
});

interface ChangeInfo {
  readonly kind: 'up' | 'down' | 'lock' | 'owner';
  readonly label: string;
  readonly magnitude: number;
}

function topProbability(row: DynamicExternalCard): number {
  return Math.max(...row.probabilities.map((entry) => entry.probability));
}

function isRedSuit(suit: Suit): boolean {
  return suit === '♥' || suit === '♦';
}

function rankLabel(rank: number): string {
  const labels: Record<number, string> = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  return labels[rank] ?? String(rank);
}

function firstLeadReleased(suit: Suit): boolean {
  return view.value?.firstLeadBySuit.find((entry) => entry.suit === suit)?.released ?? false;
}

function rowMatchesQuery(row: DynamicExternalCard, term: string): boolean {
  if (term.length === 0) return true;
  const haystack = [
    row.label,
    row.keyName ?? '',
    row.statusLabel,
    row.mostLikely,
    row.firstLead,
    ...row.evidence,
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(term);
}

function leaderSeat(
  probabilities: readonly { readonly seat: Seat; readonly probability: number }[],
): Seat | null {
  const top = [...probabilities].sort(
    (left, right) => right.probability - left.probability,
  )[0];
  return top && top.probability > 0 ? top.seat : null;
}

function historyLeader(probability: Record<OpponentSeat, number>): OpponentSeat | null {
  const entries = OPPONENT_SEATS.map((seat) => ({
    seat,
    probability: probability[seat],
  })).sort((left, right) => right.probability - left.probability);
  return entries[0] && entries[0].probability > 0 ? entries[0].seat : null;
}

function changeFor(row: DynamicExternalCard): ChangeInfo | null {
  const currentIndex = history.value.findIndex(
    (entry) => entry.key === currentPointKey.value,
  );
  if (currentIndex <= 0) return null;
  const previous = history.value[currentIndex - 1];
  const previousProbability = previous?.probabilities[row.card];
  if (previousProbability === undefined) return null;

  const currentTop = topProbability(row);
  const previousTop = Math.max(
    previousProbability.E,
    previousProbability.N,
    previousProbability.W,
  );
  const currentLeader = leaderSeat(row.probabilities);
  const previousLeader = historyLeader(previousProbability);
  if (
    row.certainty < 1 &&
    currentLeader !== null &&
    previousLeader !== null &&
    currentLeader !== previousLeader
  ) {
    return {
      kind: 'owner',
      label: '归属变化',
      magnitude: Math.abs(currentTop - previousTop) + 0.05,
    };
  }
  if (currentTop >= 0.95 && previousTop < 0.95) {
    return { kind: 'lock', label: '新锁定', magnitude: currentTop - previousTop };
  }
  const delta = currentTop - previousTop;
  if (delta > 0.08) return { kind: 'up', label: '↑', magnitude: delta };
  if (delta < -0.08) {
    return { kind: 'down', label: '↓', magnitude: Math.abs(delta) };
  }
  return null;
}

function changeKindFor(row: DynamicExternalCard): string {
  return changeFor(row)?.kind ?? '';
}

function changeLabelFor(row: DynamicExternalCard): string {
  return changeFor(row)?.label ?? '';
}


const visibleGroups = computed<OverviewGroup[]>(() => {
  const currentView = view.value;
  if (!currentView) return [];
  const term = query.value.trim().toLowerCase();
  const viewerCards = props.state?.hand ?? [];
  return SUITS.map((suit) => {
    const rows: OverviewRow[] = [
      ...currentView.externalCards
        .filter((row) => !row.isPlayed && row.suit === suit)
        .map((row) => ({
          card: row.card,
          seq: 0,
          suit,
          rank: row.rank,
          external: row,
        })),
      ...viewerCards
        .filter((card) => cardSuit(card) === suit)
        .map((card) => ({
          card,
          seq: 0,
          suit,
          rank: cardRank(card),
          external: null,
        })),
    ]
      .sort((left, right) => right.rank - left.rank)
      // The sequence numbers count the cards still left in this suit, so they
      // always restart at 1 after any card of the suit has been played.
      .map((row, index) => ({ ...row, seq: index + 1 }))
      .filter((row) =>
        row.external
          ? rowMatchesQuery(row.external, term)
          : viewerCardMatchesQuery(row.card, term),
      );
    return { suit, rows };
  }).filter((group) => group.rows.length > 0);
});

const hardVoidSeats = computed<Record<Suit, ReadonlySet<Seat>>>(() => {
  const result = Object.fromEntries(
    SUITS.map((suit) => [suit, new Set<Seat>()]),
  ) as Record<Suit, Set<Seat>>;
  for (const row of view.value?.voidMatrix ?? []) {
    for (const cell of row.cells) {
      if (cell.status === 'hard') result[row.suit].add(cell.seat);
    }
  }
  return result;
});

function isHardVoid(suit: Suit, seat: OpponentSeat): boolean {
  return hardVoidSeats.value[suit].has(seat);
}

function rowIsLit(row: OverviewRow): boolean {
  return row.external ? row.external.litBy !== null : litCardSet.value.has(row.card);
}

function rowIsAutoLit(row: OverviewRow): boolean {
  return row.external ? row.external.isAutoLit : autoLitCardSet.value.has(row.card);
}

const playedRows = computed<DynamicExternalCard[]>(() => {
  const rows = (view.value?.externalCards ?? []).filter((row) => row.isPlayed);
  const term = query.value.trim().toLowerCase();
  return rows
    .filter((row) => rowMatchesQuery(row, term))
    .sort(
      (left, right) =>
        SUITS.indexOf(left.suit) - SUITS.indexOf(right.suit) ||
        right.rank - left.rank,
    );
});

const relatedSuit = computed(() => {
  const row = selectedRow.value;
  const currentView = view.value;
  if (!row || !currentView) return null;
  const rows = currentView.externalCards.filter((entry) => entry.suit === row.suit);
  const voids = currentView.voidMatrix.find((entry) => entry.suit === row.suit);
  const firstLead = currentView.firstLeadBySuit.find((entry) => entry.suit === row.suit);
  return {
    total: rows.length,
    remaining: rows.filter((entry) => !entry.isPlayed).length,
    hardVoids: voids?.cells.filter((entry) => entry.status === 'hard').map((entry) => entry.name) ?? [],
    softVoids: voids?.cells.filter((entry) => entry.status === 'soft').map((entry) => entry.name) ?? [],
    firstLead,
  };
});

const selectedHistory = computed(() => {
  const row = selectedRow.value;
  if (!row) return [];
  return [...history.value]
    .reverse()
    .map((point) => {
      const probability = point.probabilities[row.card] ?? { E: 0, N: 0, W: 0 };
      const entries = OPPONENT_SEATS.map((seat) => ({
        seat,
        name: OPPONENT_NAMES[seat],
        probability: probability[seat],
      }));
      const top = entries.reduce(
        (best, entry) => (entry.probability > best.probability ? entry : best),
        entries[0]!,
      );
      return {
        key: point.key,
        label: point.label,
        top,
        entries,
      };
    })
    .slice(0, 8);
});

function close(): void {
  emit('update:modelValue', false);
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function points(value: number): string {
  const rounded = Math.round(value);
  return rounded > 0 ? `+${rounded}` : String(rounded);
}

/**
 * Opponent full-red/slam risk tint: light red for a low probability, deepening
 * to dark red as the threat approaches certainty. Only East and West (the
 * viewer's opponents) are tinted.
 */
function riskColor(seat: Seat, value: number): string | undefined {
  if (seat !== 'E' && seat !== 'W') return undefined;
  const t = Math.max(0, Math.min(1, value));
  const light = [219, 138, 138];
  const deep = [139, 0, 0];
  const channels = light.map((channel, index) =>
    Math.round(channel + ((deep[index] ?? 0) - channel) * t),
  );
  return `rgb(${channels.join(', ')})`;
}

function outlookBarStyle(value: number, seat?: Seat): Record<string, string> {
  const clamped = Math.max(0, Math.min(1, value));
  const style: Record<string, string> = {
    width: `${Math.round(clamped * 100)}%`,
  };
  if (seat !== undefined) {
    const color = riskColor(seat, clamped);
    if (color !== undefined) style.background = color;
  }
  return style;
}

function seatChar(seat: Seat): string {
  return SEAT_CHARS[seat];
}

interface OverviewRow {
  readonly card: CardCode;
  readonly seq: number;
  readonly suit: Suit;
  readonly rank: number;
  /** null means the card is still in the viewer's own hand. */
  readonly external: DynamicExternalCard | null;
}

interface OverviewGroup {
  readonly suit: Suit;
  readonly rows: readonly OverviewRow[];
}

function viewerCardMatchesQuery(card: CardCode, term: string): boolean {
  if (term.length === 0) return true;
  return cardLabel(card).toLowerCase().includes(term);
}

function isFirstLeadLocked(row: OverviewRow): boolean {
  const lit = row.external ? row.external.litBy !== null : litCardSet.value.has(row.card);
  return lit && !firstLeadReleased(row.suit);
}

function rowSeatProbability(row: OverviewRow, seat: OpponentSeat): number | null {
  if (!row.external) return null;
  return row.external.probabilities.find((entry) => entry.seat === seat)?.probability ?? null;
}

function externalSeatProbability(row: DynamicExternalCard, seat: OpponentSeat): number {
  return row.probabilities.find((entry) => entry.seat === seat)?.probability ?? 0;
}

function isExternalSeatTop(row: DynamicExternalCard, seat: OpponentSeat): boolean {
  const entry = row.probabilities.find((item) => item.seat === seat);
  return entry ? isTopProbability(row, entry) : false;
}

function rowSeatIsTop(row: OverviewRow, seat: OpponentSeat): boolean {
  const external = row.external;
  if (!external) return false;
  const entry = external.probabilities.find((item) => item.seat === seat);
  return entry ? isTopProbability(external, entry) : false;
}

function selectOverviewRow(row: OverviewRow): void {
  if (row.external) selectRow(row.external);
}

function maxProbability(row: DynamicExternalCard): number {
  if (row.isPendingTrick) return 0;
  return row.probabilities.reduce(
    (best, entry) => Math.max(best, entry.probability),
    0,
  );
}

function isTopProbability(
  row: DynamicExternalCard,
  entry: { readonly probability: number },
): boolean {
  const best = maxProbability(row);
  return best > 0 && Math.abs(entry.probability - best) < 1e-9;
}

function selectRow(row: DynamicExternalCard): void {
  selectedCard.value = row.card;
}
</script>

<template>
  <Teleport to="body">
    <div v-if="modelValue" class="dynamic-analysis-backdrop" @click.self="close">
      <div
        class="dynamic-analysis-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="动态持牌分析"
      >
        <header class="dynamic-analysis-header">
          <div>
            <p class="dynamic-analysis-kicker">动态持牌分析</p>
            <h3>
              {{ state?.phase === 'LIGHTING' ? '亮牌前牌情动态' : '当前出牌动态' }}
            </h3>
            <p v-if="state" class="dynamic-analysis-sub">
              第 {{ state.roundNumber }} 局 · 第 {{ state.dealNumber }} 副 ·
              {{ state.phase === 'LIGHTING' ? '亮牌阶段' : `第 ${state.trickNumber} 墩 · 第 ${state.currentTrick.length + 1} 手` }}
            </p>
          </div>
          <button
            class="dynamic-analysis-close"
            type="button"
            aria-label="关闭动态分析"
            @click="close"
          >
            ×
          </button>
        </header>

        <div v-if="!view" class="dynamic-analysis-empty">
          当前没有可分析的牌情（需要处于亮牌或出牌阶段且能看到南家手牌）。
        </div>

        <div v-else class="dynamic-analysis-body">
          <aside class="analysis-left" aria-label="确定信息区">
            <section class="panel-card structure-panel" aria-label="我方手牌分析">
            <div class="section-heading">
              <h4>我方手牌分析</h4>
              <span>相对理论刻度</span>
            </div>
            <table class="structure-table">
              <thead>
                <tr>
                  <th>指标</th>
                  <th>当前值</th>
                  <th>占比或概率</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="metric in view.structure.metrics" :key="metric.id">
                  <th>{{ metric.label }}</th>
                  <td class="structure-value">{{ metric.displayValue }}</td>
                  <td class="structure-bar-cell">
                    <span class="structure-track" aria-hidden="true">
                      <span
                        class="structure-fill"
                        :class="`structure-fill-${metric.id}`"
                        :style="{ width: `${metric.barPercent}%` }"
                      />
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
            <div class="structure-notes">
              <p v-for="metric in view.structure.metrics" :key="`note-${metric.id}`">
                <strong>{{ metric.label }}：</strong>{{ metric.note }}
              </p>
            </div>
            </section>

            <section class="panel-card analysis-hand">
                <div class="panel-heading">
                  <h4>南家手牌</h4>
                  <span>{{ state?.hand.length ?? 0 }} 张</span>
                </div>
                <div v-for="group in view.myHandGroups" :key="group.suit" class="suit-hand-group">
                  <span class="suit-label" :class="{ 'is-red-suit': isRedSuit(group.suit) }">
                    {{ group.suit }}
                  </span>
                  <div class="hand-chip-list">
                    <span
                      v-for="card in group.cards"
                      :key="card.card"
                      class="hand-chip"
                      :class="{
                        'is-key': card.isKey,
                        'is-lit': card.lit,
                        'is-red-suit': isRedSuit(group.suit),
                      }"
                    >
                      {{ card.label }}
                    </span>
                  </div>
                </div>
              </section>

              <section class="panel-card analysis-key">
                <div class="panel-heading">
                  <h4>关键牌摘要</h4>
                  <span>持有 · 首引</span>
                </div>
                <table class="key-card-table">
                  <thead>
                    <tr>
                      <th>牌</th>
                      <th>原持有</th>
                      <th>首引状态</th>
                      <th>终属</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="key in view.keyCards"
                      :key="key.id"
                      :class="{ 'is-lit': key.isLit }"
                    >
                      <td class="key-card-cell">
                        <span v-if="key.isAutoLit" class="auto-lit-bracket">[</span>
                        <span
                          class="key-card-face"
                          :class="{ 'is-lit': key.isLit }"
                        >
                          <strong :class="{ 'is-red-suit': isRedSuit(key.suit) }">
                            {{ key.label }}
                          </strong>
                        </span>
                        <span v-if="key.isAutoLit" class="auto-lit-bracket">]</span>
                      </td>
                      <td class="key-holder-cell">
                        {{ key.originalHolder ? seatChar(key.originalHolder) : '' }}
                      </td>
                      <td>
                        <span class="firstlead-tag" :class="`firstlead-${key.firstLeadKey}`">
                          {{ key.firstLead }}
                        </span>
                      </td>
                      <td class="key-holder-cell">
                        {{ key.finalOwner ? seatChar(key.finalOwner) : '' }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </section>

              <section class="panel-card tasks-panel" aria-label="优先任务排序">
                <div class="panel-heading">
                  <h4>优先任务排序</h4>
                  <span>{{ view.tasks.length }} 项</span>
                </div>
                <ol v-if="view.tasks.length > 0" class="task-list">
                  <li v-for="task in view.tasks" :key="`${task.index}-${task.reason}`">
                    <span class="task-rank">#{{ task.index }}</span>
                    <span class="task-reason" :title="task.reason">{{ task.reason }}</span>
                    <span class="task-priority">优先级 {{ task.priority }}</span>
                  </li>
                </ol>
                <p v-else class="dynamic-muted">{{ view.noTasks }}</p>
              </section>
          </aside>

          <div class="analysis-main">
            <div class="analysis-board">
            <section class="analysis-center" aria-label="牌张总览">
              <div class="table-panel">
                <div class="table-heading">
                  <div>
                    <h4>牌张总览</h4>
                    <p>
                      52 张（未出：{{ unplayedCardCount }} 已出：{{ playedCardCount }}），主表展示未打出牌；已打出牌折叠在表尾。
                    </p>
                  </div>
                  <div class="table-controls">
                    <input
                      v-model="query"
                      type="search"
                      placeholder="搜索牌名"
                      aria-label="搜索牌名"
                    >
                  </div>
                </div>

                <div class="external-table-wrap">
                  <table class="external-table">
                    <thead>
                      <tr>
                        <th>序号</th>
                        <th>南</th>
                        <th>另三家持牌</th>
                        <th>东</th>
                        <th>北</th>
                        <th>西</th>
                        <th>确定性</th>
                      </tr>
                    </thead>
                    <tbody
                      v-for="(group, groupIndex) in visibleGroups"
                      :key="group.suit ?? `flat-${groupIndex}`"
                    >
                      <tr
                        v-for="row in group.rows"
                        :key="row.card"
                        class="external-row"
                        :class="{
                          'is-selected': row.external !== null && selectedCard === row.card,
                          'is-key': row.external?.isKey ?? false,
                          'is-uncertain': row.external?.certaintyLevel === 'low',
                          'is-lit': rowIsLit(row),
                          'is-viewer': row.external === null,
                        }"
                        :tabindex="row.external ? 0 : undefined"
                        :aria-selected="row.external !== null && selectedCard === row.card"
                        @click="selectOverviewRow(row)"
                        @keydown.enter.prevent="selectOverviewRow(row)"
                      >
                        <td class="seq-cell">{{ row.seq }}</td>
                        <td class="viewer-cell">
                          <template v-if="row.external === null">
                            <span v-if="rowIsAutoLit(row)" class="auto-lit-bracket">[</span>
                            <span class="card-face" :class="{ 'is-red': isRedSuit(row.suit) }">
                              <span class="suit-mark">{{ row.suit }}</span>
                              <strong class="card-rank">{{ rankLabel(row.rank) }}</strong>
                            </span>
                            <span v-if="rowIsAutoLit(row)" class="auto-lit-bracket">]</span>
                            <span
                              v-if="isFirstLeadLocked(row)"
                              class="card-lock"
                              role="img"
                              aria-label="首引锁定"
                              title="首引锁定：该花色尚未首引"
                            >🔒</span>
                          </template>
                        </td>
                        <td class="card-cell">
                          <template v-if="row.external">
                            <span v-if="rowIsAutoLit(row)" class="auto-lit-bracket">[</span>
                            <span class="card-face" :class="{ 'is-red': isRedSuit(row.suit) }">
                              <span class="suit-mark">{{ row.suit }}</span>
                              <strong class="card-rank">{{ rankLabel(row.rank) }}</strong>
                            </span>
                            <span v-if="rowIsAutoLit(row)" class="auto-lit-bracket">]</span>
                            <span
                              v-if="isFirstLeadLocked(row)"
                              class="card-lock"
                              role="img"
                              aria-label="首引锁定"
                              title="首引锁定：该花色尚未首引"
                            >🔒</span>
                            <span
                              v-if="changeKindFor(row.external)"
                              class="change-flag"
                              :class="`change-${changeKindFor(row.external)}`"
                            >
                              {{ changeLabelFor(row.external) }}
                            </span>
                          </template>
                        </td>
                        <td
                          v-for="seat in OPPONENT_SEATS"
                          :key="seat"
                          class="probability-cell"
                          :class="{ 'is-top': rowSeatIsTop(row, seat) }"
                        >
                          <span
                            v-if="isHardVoid(row.suit, seat)"
                            class="void-slash"
                            title="该座席此花色已缺门"
                          >/</span>
                          <template v-else-if="row.external === null">
                            <span class="probability-blank" />
                          </template>
                          <template v-else-if="row.external.isPendingTrick">
                            <span class="mini-prob-value">—</span>
                          </template>
                          <template v-else>
                            <span class="mini-prob-track" aria-hidden="true">
                              <span
                                class="mini-prob-fill"
                                :style="{ width: `${Math.round((rowSeatProbability(row, seat) ?? 0) * 100)}%` }"
                              />
                            </span>
                            <span class="mini-prob-value">{{ percent(rowSeatProbability(row, seat) ?? 0) }}</span>
                          </template>
                        </td>
                        <td>
                          <span
                            v-if="row.external === null"
                            class="certainty-tag certainty-high"
                          >100%</span>
                          <span
                            v-else
                            class="certainty-tag"
                            :class="`certainty-${row.external.certaintyLevel}`"
                          >
                            {{ row.external.certaintyLabel }}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  <p v-if="visibleGroups.length === 0" class="empty-table">
                    没有符合搜索条件的牌。
                  </p>
                </div>

                <details v-if="view.counts.externalPlayed > 0" class="played-details">
                  <summary>已打出牌详情（{{ view.counts.externalPlayed }} 张）</summary>
                  <div class="played-table-wrap">
                    <table v-if="playedRows.length > 0" class="played-table">
                      <thead>
                        <tr>
                          <th>牌</th>
                          <th>东</th>
                          <th>北</th>
                          <th>西</th>
                          <th>确定性</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr
                          v-for="row in playedRows"
                          :key="row.card"
                          class="external-row played-row"
                          :class="{
                            'is-selected': selectedCard === row.card,
                            'is-played': row.isPlayed,
                            'is-key': row.isKey,
                            'is-lit': row.litBy !== null,
                          }"
                          tabindex="0"
                          :aria-selected="selectedCard === row.card"
                          @click="selectRow(row)"
                          @keydown.enter.prevent="selectRow(row)"
                        >
                          <td class="card-cell">
                            <span v-if="row.isAutoLit" class="auto-lit-bracket">[</span>
                            <span class="card-face" :class="{ 'is-red': isRedSuit(row.suit) }">
                              <span class="suit-mark">{{ row.suit }}</span>
                              <strong class="card-rank">{{ rankLabel(row.rank) }}</strong>
                            </span>
                            <span v-if="row.isAutoLit" class="auto-lit-bracket">]</span>
                          </td>
                          <td
                            v-for="entry in row.probabilities"
                            :key="entry.seat"
                            class="probability-cell"
                            :class="{ 'is-top': isTopProbability(row, entry) }"
                          >
                            <template v-if="row.isPendingTrick">
                              <span class="mini-prob-value">—</span>
                            </template>
                            <template v-else>
                              <span class="mini-prob-track" aria-hidden="true">
                                <span
                                  class="mini-prob-fill"
                                  :style="{ width: `${Math.round(entry.probability * 100)}%` }"
                                />
                              </span>
                              <span class="mini-prob-value">{{ percent(entry.probability) }}</span>
                            </template>
                          </td>
                          <td>
                            <span class="certainty-tag" :class="`certainty-${row.certaintyLevel}`">
                              {{ row.certaintyLabel }}
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    <p v-else class="empty-table">没有符合搜索条件的已打出牌。</p>
                  </div>
                </details>

                <p class="micro-hint">
                  概率为另三家横向比例；未确定行合计 100%。确定性为最可能归属的概率，已亮、已打出、已收走或独家剩余花色牌为 100%。序号按各花色当前剩余牌从 A 到 2 依次计数，每打出 1 张后从 1 重新编号；南列为南家自持牌，确定性恒为 100%；另三家持牌列展示外部牌；被动亮出的牌以方括号包裹；已亮牌在该花色首引前牌后带锁标记，首引后解锁；某座席已表明某花色缺门时，该花色所有牌对应单元格显示 “/”。
                </p>
              </div>
            </section>

            <aside class="analysis-right" aria-label="选中牌详情">
              <section class="panel-card detail-panel">
                <div class="panel-heading">
                  <h4>选中牌详情</h4>
                  <span v-if="selectedRow">{{ selectedRow.label }}</span>
                </div>
                <template v-if="selectedRow">
                  <div class="detail-hero">
                    <strong :class="{ 'is-red-suit': isRedSuit(selectedRow.suit) }">
                      {{ selectedRow.label }}
                    </strong>
                    <span v-if="selectedRow.keyName" class="key-mark">{{ selectedRow.keyName }}</span>
                    <small>{{ selectedRow.statusLabel }}</small>
                  </div>

                  <div class="detail-block detail-current">
                    <h5>当前归属判断</h5>
                    <p v-if="selectedRow.isPendingTrick" class="micro-hint">本墩待结算。</p>
                    <div v-else class="detail-current-list">
                      <div
                        v-for="seat in OPPONENT_SEATS"
                        :key="`detail-${seat}`"
                        class="detail-current-row"
                        :class="{ 'is-top': isExternalSeatTop(selectedRow, seat) }"
                      >
                        <span class="detail-current-seat">{{ OPPONENT_NAMES[seat] }}</span>
                        <span class="detail-current-track" aria-hidden="true">
                          <span
                            class="detail-current-fill"
                            :style="{ width: `${Math.round(externalSeatProbability(selectedRow, seat) * 100)}%` }"
                          />
                        </span>
                        <span class="detail-current-value">
                          {{ percent(externalSeatProbability(selectedRow, seat)) }}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div class="detail-block">
                    <h5>状态与首引</h5>
                    <p>首引：{{ selectedRow.firstLead }}</p>
                  </div>

                  <div class="detail-block">
                    <h5>主要证据</h5>
                    <div class="evidence-list">
                      <span v-for="tag in selectedRow.evidence" :key="tag" class="evidence-chip">
                        {{ tag }}
                      </span>
                    </div>
                  </div>

                  <div v-if="relatedSuit" class="detail-block">
                    <h5>关联牌情</h5>
                    <p>本花色外部 {{ relatedSuit.total }} 张，未打出 {{ relatedSuit.remaining }} 张。</p>
                    <p>
                      硬缺门：{{ relatedSuit.hardVoids.length > 0 ? relatedSuit.hardVoids.join(' / ') : '无' }}
                      <template v-if="relatedSuit.softVoids.length > 0">
                        · 软缺：{{ relatedSuit.softVoids.join(' / ') }}
                      </template>
                    </p>
                    <p>
                      首引：{{ relatedSuit.firstLead?.released ? '已解除' : '未首引' }}
                      <template v-if="(relatedSuit.firstLead?.litCards.length ?? 0) > 0">
                        · 亮牌 {{ relatedSuit.firstLead?.litCards.join(' / ') }}
                      </template>
                    </p>
                  </div>

                  <div class="detail-block">
                    <h5>概率历史</h5>
                    <p class="micro-hint">仅在面板打开期间记录；不因后续揭晓改写。</p>
                    <ol v-if="selectedHistory.length > 0" class="history-list">
                      <li v-for="point in selectedHistory" :key="point.key">
                        <span class="history-label">{{ point.label }}</span>
                        <span class="history-top">{{ point.top.name }} {{ percent(point.top.probability) }}</span>
                        <span class="history-bars" aria-hidden="true">
                          <i
                            v-for="entry in point.entries"
                            :key="entry.seat"
                            :style="{ width: `${Math.round(entry.probability * 100)}%` }"
                          />
                        </span>
                      </li>
                    </ol>
                    <p v-else class="micro-hint">暂无历史节点。</p>
                  </div>
                </template>
                <p v-else class="micro-hint">点击中央主表中的任意一张牌查看详情。</p>
              </section>
            </aside>
            </div>

          <section class="dynamic-section seat-outlook">
            <div class="section-heading">
              <h4>座席终局事件参考</h4>
              <span>采样事件 + 当前持有概率</span>
            </div>
            <div class="seat-outlook-scroll">
              <table class="seat-outlook-table">
                <thead>
                  <tr>
                    <th>指标</th>
                    <th
                      v-for="row in view.seatOutlooks"
                      :key="row.seat"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      {{ seatChar(row.seat) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th>全H概率</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`full-${row.seat}`"
                      class="seat-prob-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <span
                        class="seat-prob-value"
                        :style="{ color: riskColor(row.seat, row.fullHearts.value) }"
                      >
                        {{ percent(row.fullHearts.value) }}
                      </span>
                      <span class="seat-prob-track" aria-hidden="true">
                        <span
                          class="seat-prob-fill"
                          :style="outlookBarStyle(row.fullHearts.value, row.seat)"
                        />
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th>满贯概率</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`slam-${row.seat}`"
                      class="seat-prob-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <span
                        class="seat-prob-value"
                        :style="{ color: riskColor(row.seat, row.slam.value) }"
                      >
                        {{ percent(row.slam.value) }}
                      </span>
                      <span class="seat-prob-track" aria-hidden="true">
                        <span
                          class="seat-prob-fill"
                          :style="outlookBarStyle(row.slam.value, row.seat)"
                        />
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th>持猪概率</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`hold-pig-${row.seat}`"
                      class="seat-prob-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <span class="seat-prob-value">{{ percent(row.pig) }}</span>
                      <span class="seat-prob-track" aria-hidden="true">
                        <span class="seat-prob-fill" :style="outlookBarStyle(row.pig)" />
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th>得羊概率</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`final-sheep-${row.seat}`"
                      class="seat-prob-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <span class="seat-prob-value">{{ percent(row.finalSheep) }}</span>
                      <span class="seat-prob-track" aria-hidden="true">
                        <span class="seat-prob-fill" :style="outlookBarStyle(row.finalSheep)" />
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th>得猪概率</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`final-pig-${row.seat}`"
                      class="seat-prob-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <span class="seat-prob-value">{{ percent(row.finalPig) }}</span>
                      <span class="seat-prob-track" aria-hidden="true">
                        <span class="seat-prob-fill" :style="outlookBarStyle(row.finalPig)" />
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th>得变概率</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`final-transformer-${row.seat}`"
                      class="seat-prob-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <span class="seat-prob-value">{{ percent(row.finalTransformer) }}</span>
                      <span class="seat-prob-track" aria-hidden="true">
                        <span class="seat-prob-fill" :style="outlookBarStyle(row.finalTransformer)" />
                      </span>
                    </td>
                  </tr>
                  <tr>
                    <th>已收货</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`captured-${row.seat}`"
                      class="captured-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      <template v-if="row.captured.length > 0">
                        <span
                          v-for="card in row.captured"
                          :key="card.card"
                          class="captured-chip"
                          :class="{ 'is-heart': card.isHeart, 'is-key': card.keyName !== null }"
                          :title="card.keyName ? `${card.label} · ${card.keyName}` : card.label"
                        >
                          {{ card.label }}
                        </span>
                      </template>
                      <span v-else class="captured-empty">—</span>
                    </td>
                  </tr>
                  <tr>
                    <th>红心负分预估</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`hearts-${row.seat}`"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      {{ points(row.heartsNegative) }}
                    </td>
                  </tr>
                  <tr>
                    <th>座席分数预估</th>
                    <td
                      v-for="row in view.seatOutlooks"
                      :key="`score-${row.seat}`"
                      class="score-estimate-cell"
                      :class="{ 'is-self': row.isSelf }"
                    >
                      {{ points(row.scoreEstimate) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="micro-hint">
              “持猪”是当前持有概率；“得羊”是在采样牌局中按出牌顺序、控制张（如 ♦A/♦K）与花色张数推演后的终局归属估计，同一张牌四家概率之和为 100%；亮牌只锁定当前持有者，并不等于终局必归该家。“得猪/得变”仍按当前持牌结构估计。已收货只列公开已收的红心与猪/羊/变；红心负分按“已收红心 + 当前持红面值”估算，♥A 亮后翻倍；座席分数预估按采样世界中的当前持牌视作终局收货并结合亮牌/变压器/满贯规则估算。
            </p>
          </section>
          </div>

          <p class="dynamic-note">{{ view.note }}</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.dynamic-analysis-backdrop {
  position: fixed;
  z-index: 2000;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(3, 18, 12, 0.72);
  backdrop-filter: blur(3px);
}

.dynamic-analysis-dialog {
  display: flex;
  width: min(1380px, 97vw);
  max-height: 94vh;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #d7e2d6;
  border-radius: 16px;
  background: #fbfcf8;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
  color: #23382c;
}

.dynamic-analysis-header {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 22px 13px;
  border-bottom: 1px solid #e2e9df;
  background:
    radial-gradient(ellipse at 10% 0%, rgba(72, 167, 112, 0.18), transparent 60%),
    #f7faf4;
}

.dynamic-analysis-kicker {
  margin: 0 0 4px;
  color: #2f7d57;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.16em;
}

.dynamic-analysis-header h3 {
  margin: 0;
  font-size: 20px;
  color: #1f3327;
}

.dynamic-analysis-sub {
  margin: 5px 0 0;
  color: #62766a;
  font-size: 12px;
}

.dynamic-analysis-close {
  flex: none;
  width: 34px;
  height: 34px;
  border: 1px solid #d7e2d6;
  border-radius: 9px;
  background: #fff;
  color: #42584b;
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

.dynamic-analysis-close:hover {
  background: #eef4ea;
}

.dynamic-analysis-empty {
  padding: 40px 22px;
  color: #62766a;
  text-align: center;
}

.dynamic-analysis-body {
  display: grid;
  min-height: 0;
  flex: 1;
  grid-template-columns: minmax(290px, 326px) minmax(0, 1fr);
  grid-template-areas:
    'left main'
    'note note';
  align-items: start;
  gap: 12px;
  overflow-y: auto;
  padding: 12px 20px 12px;
}

.analysis-left {
  grid-area: left;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.analysis-main {
  grid-area: main;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.structure-panel {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid #e2e9df;
  border-radius: 12px;
  background: #fff;
}

.seat-outlook {
  min-width: 0;
  padding: 11px 13px;
  border: 1px solid #e2e9df;
  border-radius: 12px;
  background: #fff;
}

.dynamic-note {
  grid-area: note;
}

.structure-table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 12px;
}

.structure-table th,
.structure-table td {
  padding: 6px 6px;
  border-bottom: 1px solid #e8eee5;
  text-align: left;
  vertical-align: middle;
}

.structure-table thead th {
  color: #62766a;
  font-size: 10.5px;
  font-weight: 800;
}

.structure-table thead th:nth-child(1),
.structure-table tbody th {
  width: 38%;
}

.structure-table thead th:nth-child(2),
.structure-value {
  width: 20%;
}

.structure-table tbody th {
  color: #23382c;
  white-space: nowrap;
}

.structure-value {
  color: #1f3327;
  font-size: 15px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.structure-track {
  display: block;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
}

.structure-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #8cc6a0, #2f7d57);
}

.structure-fill-control {
  background: linear-gradient(90deg, #88bfd0, #2f6f8a);
}

.structure-fill-trap {
  background: linear-gradient(90deg, #e7bc7a, #b1612a);
}

.structure-fill-escape {
  background: linear-gradient(90deg, #a8c98f, #4b7d3a);
}

.structure-notes {
  display: grid;
  gap: 4px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed #e8eee5;
}

.structure-notes p {
  margin: 0;
  color: #7b8c82;
  font-size: 10.5px;
  line-height: 1.5;
}

.structure-notes strong {
  color: #52675a;
}

.analysis-board {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(256px, 292px);
  align-items: stretch;
  gap: 14px;
  min-width: 0;
}

.analysis-right {
  min-width: 0;
}

.panel-card {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid #e2e9df;
  border-radius: 12px;
  background: #fff;
}

.panel-heading,
.section-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.panel-heading h4,
.section-heading h4,
.table-heading h4,
.dynamic-section h4 {
  margin: 0;
  color: #23382c;
  font-size: 13px;
}

.panel-heading > span,
.section-heading > span {
  color: #7b8c82;
  font-size: 10px;
  white-space: nowrap;
}

.suit-hand-group {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr);
  align-items: start;
  gap: 5px;
  padding: 4px 0;
  border-top: 1px dashed #edf1ea;
}

.suit-hand-group:first-of-type {
  border-top: 0;
}

.suit-label {
  color: #62766a;
  font-size: 16px;
  font-weight: 800;
  line-height: 1.6;
}

.hand-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.hand-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  border: 1px solid #dce8dc;
  border-radius: 6px;
  background: #f8fbf6;
  color: #26412f;
  padding: 1px 5px;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.7;
  white-space: nowrap;
}

.hand-chip.is-key {
  border-color: #e4c879;
  background: #fff8e1;
}

.hand-chip.is-lit {
  background: #fff3cd;
  box-shadow: inset 0 0 0 1px #d28b37;
}

.key-card-table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 11px;
}

.key-card-table th,
.key-card-table td {
  padding: 4px 4px;
  border-bottom: 1px solid #edf1ea;
  text-align: left;
  vertical-align: middle;
}

.key-card-table th:nth-child(1),
.key-card-table td:nth-child(1) {
  width: 22%;
}

.key-card-table th:nth-child(2),
.key-card-table td:nth-child(2) {
  width: 18%;
}

.key-card-table th:nth-child(3),
.key-card-table td:nth-child(3) {
  width: 36%;
}

.key-card-table th:nth-child(4),
.key-card-table td:nth-child(4) {
  width: 24%;
}

.key-card-table tbody tr:last-child td {
  border-bottom: 0;
}

.key-card-table thead th {
  color: #7b8c82;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.key-card-cell {
  white-space: nowrap;
}

.key-card-face {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
}

.key-card-face.is-lit {
  border: 1.5px solid #b8860b;
  border-radius: 5px;
  background: #f6c945;
  padding: 0 4px;
  box-shadow: inset 0 0 0 1px rgba(255, 250, 220, 0.6);
}

.key-card-cell strong {
  color: #23382c;
  font-size: 14px;
  line-height: 1;
}

.key-holder-cell {
  color: #33493b;
  font-size: 12px;
  font-weight: 800;
  text-align: center;
  white-space: nowrap;
}

.key-card-table thead th:nth-child(2),
.key-card-table thead th:nth-child(4) {
  text-align: center;
}

.micro-hint {
  margin: 5px 0 0;
  color: #8a988f;
  font-size: 9.5px;
  line-height: 1.45;
}

.analysis-center {
  min-width: 0;
}

.table-panel {
  min-width: 0;
  height: 100%;
  padding: 10px 12px;
  border: 1px solid #e2e9df;
  border-radius: 12px;
  background: #fff;
}

.table-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 7px;
}

.table-heading p {
  margin: 2px 0 0;
  color: #7b8c82;
  font-size: 10px;
}

.table-controls {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.table-controls input {
  height: 30px;
  border: 1px solid #d7e2d6;
  border-radius: 7px;
  background: #fff;
  color: #33493b;
  padding: 0 9px;
  font: inherit;
  font-size: 12px;
  max-width: none;
}

.table-controls input {
  width: 140px;
}

.probability-cell.is-top {
  background: #e6f4ea;
}

.probability-cell.is-top .mini-prob-fill {
  background: linear-gradient(90deg, #55b47a, #1f7a4d);
}

.probability-cell.is-top .mini-prob-value {
  color: #1f7a4d;
  font-weight: 800;
}

.external-table-wrap {
  max-height: 350px;
  overflow: auto;
  border: 1px solid #e2e9df;
  border-radius: 10px;
  background: #fff;
}

.external-table,
.played-table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 12.5px;
}

.external-table {
  min-width: 620px;
}

.played-table {
  min-width: 460px;
}

.external-table thead th,
.played-table thead th {
  position: sticky;
  z-index: 2;
  top: 0;
  border-bottom: 1px solid #dce8dc;
  background: #f5f9f2;
  color: #62766a;
  padding: 7px 5px;
  font-size: 11px;
  font-weight: 800;
  text-align: left;
  white-space: nowrap;
}

.external-table td,
.played-table td {
  border-bottom: 1px solid #eef2eb;
  padding: 6px 5px;
  vertical-align: middle;
}

.external-table th:nth-child(1) { width: 7%; }
.external-table th:nth-child(2) { width: 14%; }
.external-table th:nth-child(3) { width: 15%; }
.external-table th:nth-child(4),
.external-table th:nth-child(5),
.external-table th:nth-child(6) { width: 17%; }
.external-table th:nth-child(7) { width: 13%; }

.external-table th:nth-child(1),
.external-table th:nth-child(4),
.external-table th:nth-child(5),
.external-table th:nth-child(6),
.external-table th:nth-child(7),
.external-table td:nth-child(1),
.external-table td:nth-child(7) {
  text-align: center;
}

.played-table th:nth-child(1) { width: 18%; }
.played-table th:nth-child(2),
.played-table th:nth-child(3),
.played-table th:nth-child(4) { width: 21%; }
.played-table th:nth-child(5) { width: 19%; }

.played-table th:nth-child(2),
.played-table th:nth-child(3),
.played-table th:nth-child(4),
.played-table th:nth-child(5),
.played-table td:nth-child(5) {
  text-align: center;
}

.external-table th:not(:last-child),
.external-table td:not(:last-child),
.played-table th:not(:last-child),
.played-table td:not(:last-child) {
  border-right: 1px solid #e4ece2;
}

.played-details {
  margin-top: 8px;
  overflow: hidden;
  border: 1px solid #e2e9df;
  border-radius: 10px;
  background: #f8f9f6;
}

.played-details > summary {
  padding: 7px 10px;
  color: #52675a;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
  list-style-position: inside;
}

.played-details[open] > summary {
  border-bottom: 1px solid #e2e9df;
  background: #f1f5ee;
}

.played-table-wrap {
  max-height: 240px;
  overflow: auto;
  background: #fff;
}

.played-table thead th {
  top: 0;
}

.external-row {
  cursor: pointer;
}

.external-table tbody + tbody tr:first-child td {
  border-top: 2px solid #dce8dc;
}

.external-row:hover {
  background: #f5faf3;
}

.external-row.is-viewer {
  cursor: default;
}

.external-row.is-viewer:hover {
  background: #f4faf3;
}

.external-row.is-selected {
  background: #eaf5ee;
  box-shadow: inset 3px 0 0 #2f7d57;
}

.external-row.is-key .card-cell strong {
  color: #8a5a14;
}

.external-row.is-key .card-face .suit-mark,
.external-row.is-key .card-face .card-rank {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.external-row.is-lit .card-face {
  border: 1.5px solid #b8860b;
  border-radius: 5px;
  background: #f6c945;
  padding: 0 4px;
  box-shadow: inset 0 0 0 1px rgba(255, 250, 220, 0.6);
}

.external-row.is-played {
  color: #93a097;
  background: #f8f9f6;
}

.external-row.is-played .card-cell strong {
  color: #93a097;
}

.external-row.is-uncertain .card-cell strong {
  color: #4c6670;
}

.card-cell {
  white-space: nowrap;
}

.seq-cell {
  color: #8a988f;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.viewer-cell {
  white-space: nowrap;
}

.probability-blank {
  display: inline-block;
  width: 100%;
}

.card-lock {
  margin-left: 3px;
  font-size: 11px;
  line-height: 1;
}

.void-slash {
  color: #93a097;
  font-size: 15px;
  font-weight: 800;
  line-height: 1;
}

.card-face {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
}

.card-cell strong {
  color: #23382c;
  font-size: 16px;
  line-height: 1;
}

.suit-mark {
  color: #1b2a21;
  font-size: 17px;
  font-weight: 700;
  line-height: 1;
}

.external-row .card-face.is-red .suit-mark,
.external-row .card-face.is-red .card-rank {
  color: #c0392b;
}

.external-row.is-played .card-face.is-red .suit-mark,
.external-row.is-played .card-face.is-red .card-rank {
  color: #c77a70;
}

.auto-lit-bracket {
  color: #b1612a;
  font-size: 13px;
  font-weight: 800;
}

.key-mark {
  margin-left: 4px;
  border-radius: 999px;
  background: #fff2c9;
  color: #8a5a14;
  padding: 0 5px;
  font-size: 9px;
  font-weight: 800;
}

.change-flag {
  margin-left: 4px;
  border-radius: 999px;
  padding: 0 4px;
  font-size: 9px;
  font-weight: 800;
}

.change-up {
  background: #e7f5e9;
  color: #2f7d57;
}

.change-down {
  background: #fdeeee;
  color: #b14c4c;
}

.change-lock {
  background: #fff2c9;
  color: #8a5a14;
}

.change-owner {
  background: #eaf1fa;
  color: #3d6591;
}


.probability-cell {
  white-space: nowrap;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.mini-prob-track {
  display: inline-block;
  width: 28px;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
  vertical-align: middle;
}

.mini-prob-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #8cc6a0, #2f7d57);
}

.mini-prob-value {
  margin-left: 3px;
  color: #42584b;
  font-variant-numeric: tabular-nums;
}

.tendency-tag,
.certainty-tag,
.firstlead-tag {
  display: inline-block;
  border-radius: 999px;
  padding: 1px 5px;
  font-size: 9.5px;
  white-space: nowrap;
}

.tendency-balanced {
  background: #eef1ed;
  color: #718078;
}

.tendency-lean {
  background: #eef6ee;
  color: #4a7559;
}

.tendency-strong {
  background: #e1f1e4;
  color: #2f6a46;
}

.tendency-near-lock,
.tendency-locked {
  background: #fff2c9;
  color: #8a5a14;
  font-weight: 800;
}

.tendency-pending,
.tendency-played {
  background: #eef0ec;
  color: #8b978f;
}

.certainty-high {
  background: #e4f2e6;
  color: #2f6a46;
  font-weight: 700;
}

.certainty-medium {
  background: #fff6dd;
  color: #8a6d1f;
}

.certainty-low {
  background: #f2f0ec;
  color: #8a7968;
}

.firstlead-locked {
  background: #fff2c9;
  color: #8a5a14;
}

.firstlead-released {
  background: #e4f2e6;
  color: #2f6a46;
}

.firstlead-pending,
.firstlead-played {
  background: #f1f3ef;
  color: #7b8c82;
}

.evidence-chip {
  display: inline-block;
  margin: 1px 3px 1px 0;
  border-radius: 999px;
  background: #f0f5ed;
  color: #52675a;
  padding: 0 5px;
  font-size: 9px;
  white-space: nowrap;
}

.evidence-more {
  color: #8a988f;
  font-size: 9px;
}

.empty-table {
  margin: 0;
  padding: 18px;
  color: #7b8c82;
  font-size: 11px;
  text-align: center;
}

.detail-panel {
  height: 100%;
}

.detail-hero {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 5px;
  padding: 7px 8px;
  border-radius: 9px;
  background: #f7faf4;
}

.detail-hero strong {
  color: #1f3327;
  font-size: 19px;
}

.detail-hero small {
  flex-basis: 100%;
  color: #7b8c82;
  font-size: 10px;
}

.detail-block {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px dashed #edf1ea;
}

.detail-block h5 {
  margin: 0 0 5px;
  color: #42584b;
  font-size: 11px;
}

.detail-current-list {
  display: grid;
  gap: 4px;
}

.detail-current-row {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr) 34px;
  align-items: center;
  gap: 6px;
  font-size: 10px;
}

.detail-current-seat {
  color: #62766a;
  font-weight: 700;
}

.detail-current-track {
  height: 5px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
}

.detail-current-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #8cc6a0, #2f7d57);
}

.detail-current-row.is-top .detail-current-seat,
.detail-current-row.is-top .detail-current-value {
  color: #1f7a4d;
  font-weight: 800;
}

.detail-current-value {
  color: #42584b;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.detail-block p {
  margin: 0 0 4px;
  color: #62766a;
  font-size: 10px;
  line-height: 1.5;
}

.evidence-list {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.history-list {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.history-list li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 6px;
  padding: 3px 0;
  border-top: 1px dashed #edf1ea;
  font-size: 9.5px;
}

.history-list li:first-child {
  border-top: 0;
}

.history-label {
  color: #62766a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-top {
  color: #2f7d57;
  font-weight: 800;
  white-space: nowrap;
}

.history-bars {
  display: flex;
  grid-column: 1 / -1;
  height: 3px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
}

.history-bars i {
  display: block;
  height: 100%;
  background: #6fb98a;
}

.history-bars i:nth-child(2) {
  background: #a8c7b1;
}

.history-bars i:nth-child(3) {
  background: #d4dfd3;
}

.seat-outlook-scroll {
  overflow-x: auto;
}

.seat-outlook-table {
  width: 100%;
  min-width: 560px;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 12px;
}

.seat-outlook-table th,
.seat-outlook-table td {
  padding: 4px 8px;
  border-bottom: 1px solid #e8eee5;
  text-align: left;
  white-space: nowrap;
}

.seat-outlook-table thead th {
  background: #f5f9f2;
  color: #62766a;
  font-size: 10.5px;
}

.seat-outlook-table thead th:first-child,
.seat-outlook-table tbody th {
  width: 17%;
}

.seat-outlook-table tbody th {
  white-space: normal;
  line-height: 1.35;
}

.seat-prob-cell {
  padding-right: 10px;
}

.seat-prob-value {
  display: inline-block;
  min-width: 36px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.seat-prob-track {
  display: inline-block;
  width: calc(100% - 58px);
  max-width: 132px;
  height: 6px;
  margin-left: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
  vertical-align: middle;
}

.seat-prob-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #8cc6a0, #2f7d57);
}

.seat-outlook-table thead th.is-self {
  color: #2f7d57;
  font-weight: 800;
}

.captured-cell {
  display: table-cell;
  max-width: 220px;
  white-space: normal;
}

.captured-cell .captured-chip {
  margin: 1px 3px 1px 0;
}

.captured-chip {
  display: inline-block;
  border-radius: 999px;
  background: #eef4ea;
  color: #42584b;
  padding: 1px 6px;
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}

.captured-chip.is-heart {
  background: #fdeeee;
  color: #b14c4c;
}

.captured-chip.is-key {
  box-shadow: inset 0 0 0 1px #e4c879;
}

.captured-empty {
  color: #a7b3ab;
}

.score-estimate-cell {
  color: #1f3327;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.seat-outlook-table tbody th {
  color: #23382c;
}

.seat-outlook-table tbody td.is-self {
  background: #f4faf3;
  color: #2f7d57;
  font-weight: 700;
}

.dynamic-muted {
  margin: 0;
  color: #7b8c82;
  font-size: 11px;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.task-list li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border: 1px solid #e2e9df;
  border-radius: 8px;
  background: #fff;
  font-size: 11px;
}

.task-rank {
  color: #2f7d57;
  font-weight: 800;
}

.task-reason {
  min-width: 0;
  color: #23382c;
}

.task-priority {
  color: #8a6d1f;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.tasks-panel .task-list li {
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 6px;
  padding: 6px 8px;
}

.tasks-panel .task-reason {
  line-height: 1.4;
  white-space: normal;
}

.tasks-panel .task-priority {
  padding-top: 1px;
}

.suit-label.is-red-suit,
.hand-chip.is-red-suit,
.key-card-table .key-card-cell strong.is-red-suit,
.detail-hero strong.is-red-suit {
  color: #c0392b;
}

.dynamic-note {
  margin: 0;
  padding-top: 6px;
  border-top: 1px solid #e2e9df;
  color: #7b8c82;
  font-size: 10px;
  line-height: 1.45;
}

@media (max-width: 1180px) {
  .dynamic-analysis-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      'left'
      'main'
      'note';
  }

  .analysis-left {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }

  .external-table-wrap {
    max-height: 430px;
  }
}

@media (max-width: 900px) {
  .analysis-board {
    grid-template-columns: minmax(0, 1fr);
  }

  .analysis-left {
    grid-template-columns: minmax(0, 1fr);
  }

  .external-table-wrap {
    max-height: none;
  }

  .table-heading {
    flex-direction: column;
  }

  .table-controls {
    justify-content: flex-start;
  }
}

@media (max-width: 620px) {
  .dynamic-analysis-backdrop {
    padding: 6px;
  }

  .dynamic-analysis-dialog {
    width: 100vw;
    max-height: 98vh;
  }

  .dynamic-analysis-body {
    padding: 10px;
  }

  .task-list li {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .seat-outlook-scroll {
    margin: 0 -4px;
  }
}
</style>
