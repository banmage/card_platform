<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  HAND_SUIT_ORDER,
  type CardCode,
  type MatchGameState,
  type Seat,
  type Suit,
} from '@card-platform/pig-domain';
import {
  buildDynamicAnalysisView,
  type DynamicExternalCard,
  type DynamicKeyCardRow,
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

const view = computed(() =>
  props.modelValue && props.state ? buildDynamicAnalysisView(props.state) : null,
);

const selectedCard = ref<CardCode | null>(null);
const query = ref('');
const filter = ref('all');
const suitFilter = ref('all');
const sort = ref('card');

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
        props.state.currentTrick.length === 0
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
    row.reliability !== 'high' &&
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

function maxProbability(row: DynamicExternalCard): number {
  return topProbability(row);
}

const visibleGroups = computed<{ suit: Suit | null; rows: DynamicExternalCard[] }[]>(() => {
  const rows = view.value?.externalCards ?? [];
  const term = query.value.trim().toLowerCase();
  let filtered = rows.filter((row) => {
    if (suitFilter.value !== 'all' && row.suit !== suitFilter.value) return false;
    switch (filter.value) {
      case 'key':
        if (!row.isKey) return false;
        break;
      case 'unplayed':
        if (row.isPlayed) return false;
        break;
      case 'played':
        if (!row.isPlayed) return false;
        break;
      case 'uncertain':
        if (row.reliability === 'high') return false;
        if (row.reliability === 'medium' && maxProbability(row) >= 0.7) return false;
        break;
      case 'changed':
        if (changeFor(row) === null) return false;
        break;
      default:
        break;
    }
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
  });

  filtered = [...filtered].sort((left, right) => {
    switch (sort.value) {
      case 'E':
      case 'N':
      case 'W': {
        const leftValue =
          left.probabilities.find((entry) => entry.seat === sort.value)?.probability ?? 0;
        const rightValue =
          right.probabilities.find((entry) => entry.seat === sort.value)?.probability ?? 0;
        return rightValue - leftValue;
      }
      case 'reliability': {
        const rank = { high: 0, medium: 1, low: 2 };
        const difference = rank[left.reliability] - rank[right.reliability];
        return difference !== 0 ? difference : maxProbability(right) - maxProbability(left);
      }
      case 'change': {
        const difference =
          (changeFor(right)?.magnitude ?? 0) - (changeFor(left)?.magnitude ?? 0);
        return difference !== 0
          ? difference
          : SUITS.indexOf(left.suit) - SUITS.indexOf(right.suit) ||
            right.rank - left.rank;
      }
      default:
        if (left.isPlayed !== right.isPlayed) return left.isPlayed ? 1 : -1;
        if (left.isKey !== right.isKey) return left.isKey ? -1 : 1;
        return (
          SUITS.indexOf(left.suit) - SUITS.indexOf(right.suit) ||
          right.rank - left.rank
        );
    }
  });

  if (sort.value !== 'card') {
    return filtered.length > 0 ? [{ suit: null, rows: filtered }] : [];
  }

  return SUITS.map((suit) => ({
    suit,
    rows: filtered.filter((row) => row.suit === suit),
  })).filter((group) => group.rows.length > 0);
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

function keyTop(row: DynamicKeyCardRow): string {
  const top = [...row.probabilities].sort(
    (left, right) => right.probability - left.probability,
  )[0];
  return top ? `${top.name} ${percent(top.probability)}` : '—';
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
            <h3>当前出牌动态</h3>
            <p v-if="state" class="dynamic-analysis-sub">
              第 {{ state.roundNumber }} 局 · 第 {{ state.dealNumber }} 副 ·
              第 {{ state.trickNumber }} 墩
              <span v-if="view"> · {{ view.modelVersion }} · {{ view.sampleCount }} 个采样世界</span>
            </p>
            <div v-if="view" class="header-badges">
              <span class="header-badge is-warning">仅推断，非确定事实；合法出牌以规则引擎为准</span>
              <span class="header-badge">{{ view.probabilityMode }}</span>
              <span class="header-badge">{{ view.privacyNote }}</span>
            </div>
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
          当前没有可分析的出牌状态（需要处于出牌阶段且能看到南家手牌）。
        </div>

        <div v-else class="dynamic-analysis-body">
          <section class="status-strip" aria-label="牌局状态">
            <div class="status-cell">
              <span>局况</span>
              <strong>第 {{ state?.roundNumber }} 局 · 第 {{ state?.dealNumber }} 副</strong>
              <small>第 {{ state?.trickNumber }} 墩 · 第 {{ (state?.currentTrick.length ?? 0) + 1 }} 手</small>
            </div>
            <div class="status-cell">
              <span>亮牌摘要</span>
              <strong>主动亮牌 {{ view.reveal.activeCount }} · 自动 {{ view.reveal.autoCount }} · 最终 {{ view.reveal.totalCount }}</strong>
              <small>全亮：{{ view.reveal.allLit ? '是' : '否' }}</small>
            </div>
            <div class="status-cell">
              <span>亮牌归属</span>
              <strong v-if="view.reveal.entries.length === 0">无公开亮牌</strong>
              <strong v-else class="reveal-entry-line">
                <span
                  v-for="entry in view.reveal.entries"
                  :key="`${entry.card}-${entry.seat}`"
                  class="reveal-chip"
                  :class="{ 'is-auto': entry.isAuto }"
                >
                  {{ entry.keyName }}·{{ entry.name }}<template v-if="entry.isAuto">（自动）</template>
                </span>
              </strong>
              <small>只显示已公开亮牌，不含未揭晓提交。</small>
            </div>
            <div class="status-cell">
              <span>外部牌</span>
              <strong>{{ view.counts.externalTotal }} 张 · 未打出 {{ view.counts.externalRemaining }}</strong>
              <small>已打出 {{ view.counts.externalPlayed }} · 关键牌 {{ view.counts.externalKey }}</small>
            </div>
          </section>

          <section class="dynamic-summary" aria-label="手牌结构摘要">
            <div class="summary-card">
              <span>控制分</span>
              <strong>{{ Math.round(view.structure.controlScore) }}</strong>
            </div>
            <div class="summary-card">
              <span>陷阱风险</span>
              <strong>{{ view.structure.trapDanger.toFixed(2) }}</strong>
            </div>
            <div class="summary-card">
              <span>脱手潜力</span>
              <strong>{{ Math.round(view.structure.escapeScore) }}</strong>
            </div>
            <div class="summary-card summary-card-wide">
              <span>红桃结构</span>
              <strong>{{ view.structure.fullRedLabel }}</strong>
              <small>{{ view.structure.fullRedNote }}</small>
            </div>
          </section>

          <div class="analysis-board">
            <aside class="analysis-left" aria-label="确定信息区">
              <section class="panel-card">
                <div class="panel-heading">
                  <h4>南家手牌</h4>
                  <span>{{ state?.hand.length ?? 0 }} 张</span>
                </div>
                <div v-for="group in view.myHandGroups" :key="group.suit" class="suit-hand-group">
                  <span class="suit-label">{{ group.suit }}</span>
                  <div class="hand-chip-list">
                    <span
                      v-for="card in group.cards"
                      :key="card.card"
                      class="hand-chip"
                      :class="{ 'is-key': card.isKey, 'is-lit': card.lit }"
                    >
                      {{ card.label }}
                      <small v-if="card.keyName">{{ card.keyName }}</small>
                      <i v-if="card.lit">{{ card.auto ? '自动亮' : '亮' }}</i>
                    </span>
                  </div>
                </div>
              </section>

              <section class="panel-card">
                <div class="panel-heading">
                  <h4>关键牌摘要</h4>
                  <span>公开归属</span>
                </div>
                <ul class="key-mini-list">
                  <li v-for="key in view.keyCards" :key="key.id">
                    <strong>{{ key.name }}</strong>
                    <span v-if="key.known" class="known">{{ key.known }}</span>
                    <span v-else class="estimated">{{ keyTop(key) }}</span>
                  </li>
                </ul>
              </section>

              <section class="panel-card">
                <div class="panel-heading">
                  <h4>缺门矩阵</h4>
                  <span>东 / 北 / 西</span>
                </div>
                <table class="void-table">
                  <thead>
                    <tr>
                      <th>花色</th>
                      <th v-for="seat in OPPONENT_SEATS" :key="seat">{{ OPPONENT_NAMES[seat] }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="row in view.voidMatrix" :key="row.suit">
                      <th>{{ row.suit }}</th>
                      <td
                        v-for="cell in row.cells"
                        :key="cell.seat"
                        :class="`void-${cell.status}`"
                        :title="`${cell.name}：${cell.status === 'hard' ? '硬约束缺门' : cell.status === 'soft' ? '软推断缺门' : `预计 ${cell.count.toFixed(1)} 张`}`"
                      >
                        {{ cell.label }}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p class="micro-hint">硬缺来自已观察垫牌；软缺只降低概率，不置 0。</p>
              </section>

              <section class="panel-card">
                <div class="panel-heading">
                  <h4>首引状态</h4>
                  <span>按花色</span>
                </div>
                <div v-for="row in view.firstLeadBySuit" :key="row.suit" class="firstlead-row">
                  <strong>{{ row.suit }}</strong>
                  <span :class="row.released ? 'is-released' : 'is-pending'">
                    {{ row.released ? '已解除' : '未首引' }}
                  </span>
                  <small v-if="row.litCards.length > 0">亮牌 {{ row.litCards.join(' / ') }}</small>
                </div>
              </section>
            </aside>

            <section class="analysis-center" aria-label="外部牌逐张分布">
              <div class="table-panel">
                <div class="table-heading">
                  <div>
                    <h4>外部牌逐张分布</h4>
                    <p>{{ view.counts.externalTotal }} 张，默认完整展示；已打出行灰显沉底。</p>
                  </div>
                  <div class="table-controls">
                    <input
                      v-model="query"
                      type="search"
                      placeholder="搜索牌名"
                      aria-label="搜索牌名"
                    >
                    <select v-model="filter" aria-label="筛选外部牌">
                      <option value="all">全部</option>
                      <option value="key">关键牌</option>
                      <option value="unplayed">未打出</option>
                      <option value="played">已打出</option>
                      <option value="uncertain">高不确定</option>
                      <option value="changed">本墩变化</option>
                    </select>
                    <select v-model="suitFilter" aria-label="按花色筛选">
                      <option value="all">全部花色</option>
                      <option v-for="suit in SUITS" :key="suit" :value="suit">{{ suit }}</option>
                    </select>
                    <select v-model="sort" aria-label="排序外部牌">
                      <option value="card">牌序 · 关键牌置顶</option>
                      <option value="E">东概率</option>
                      <option value="N">北概率</option>
                      <option value="W">西概率</option>
                      <option value="reliability">估计可靠性</option>
                      <option value="change">最近变化</option>
                    </select>
                  </div>
                </div>

                <div class="external-table-wrap">
                  <table class="external-table">
                    <thead>
                      <tr>
                        <th>牌</th>
                        <th>状态</th>
                        <th>东</th>
                        <th>北</th>
                        <th>西</th>
                        <th>最可能</th>
                        <th>持有倾向</th>
                        <th>可靠性</th>
                        <th>证据</th>
                        <th>首引</th>
                      </tr>
                    </thead>
                    <tbody
                      v-for="(group, groupIndex) in visibleGroups"
                      :key="group.suit ?? `flat-${groupIndex}`"
                    >
                      <tr v-if="group.suit" class="suit-group-row">
                        <th :colspan="10">{{ group.suit }} · {{ group.rows.length }} 张</th>
                      </tr>
                      <tr
                        v-for="row in group.rows"
                        :key="row.card"
                        class="external-row"
                        :class="{
                          'is-selected': selectedCard === row.card,
                          'is-played': row.isPlayed,
                          'is-key': row.isKey,
                          'is-uncertain': row.reliability === 'low',
                        }"
                        tabindex="0"
                        :aria-selected="selectedCard === row.card"
                        @click="selectRow(row)"
                        @keydown.enter.prevent="selectRow(row)"
                      >
                        <td class="card-cell">
                          <span class="suit-mark">{{ row.suit }}</span>
                          <strong>{{ row.label }}</strong>
                          <span v-if="row.isKey" class="key-mark">{{ row.keyName }}</span>
                          <span
                            v-if="changeKindFor(row)"
                            class="change-flag"
                            :class="`change-${changeKindFor(row)}`"
                          >
                            {{ changeLabelFor(row) }}
                          </span>
                        </td>
                        <td>
                          <span
                            class="status-pill"
                            :class="{ 'is-played': row.isPlayed, 'is-lit': row.litBy !== null && !row.isPlayed }"
                          >
                            {{ row.statusLabel }}
                          </span>
                        </td>
                        <td v-for="entry in row.probabilities" :key="entry.seat" class="probability-cell">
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
                        <td class="most-likely-cell">{{ row.mostLikely }}</td>
                        <td>
                          <span class="tendency-tag" :class="`tendency-${row.tendency}`">
                            {{ row.tendencyLabel }}
                          </span>
                        </td>
                        <td>
                          <span class="reliability-tag" :class="`reliability-${row.reliability}`">
                            {{ row.reliabilityLabel }}
                          </span>
                        </td>
                        <td class="evidence-cell">
                          <span v-for="tag in row.evidence.slice(0, 2)" :key="tag" class="evidence-chip">
                            {{ tag }}
                          </span>
                          <span v-if="row.evidence.length > 2" class="evidence-more">
                            +{{ row.evidence.length - 2 }}
                          </span>
                        </td>
                        <td>
                          <span class="firstlead-tag" :class="`firstlead-${row.firstLeadKey}`">
                            {{ row.firstLead }}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  <p v-if="visibleGroups.length === 0" class="empty-table">
                    没有符合当前筛选条件的牌。
                  </p>
                </div>
                <p class="micro-hint">
                  概率为三家横向比例；未确定行合计 100%。已打出、已亮或已收走的牌为公开锁定归属。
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
                    <strong>{{ selectedRow.label }}</strong>
                    <span v-if="selectedRow.keyName" class="key-mark">{{ selectedRow.keyName }}</span>
                    <small>{{ selectedRow.statusLabel }}</small>
                  </div>

                  <div class="detail-probabilities">
                    <div v-for="entry in selectedRow.probabilities" :key="entry.seat" class="detail-prob-row">
                      <span>{{ entry.name }}</span>
                      <span class="detail-prob-track">
                        <span
                          class="detail-prob-fill"
                          :style="{ width: `${Math.round(entry.probability * 100)}%` }"
                        />
                      </span>
                      <strong>{{ percent(entry.probability) }}</strong>
                    </div>
                  </div>

                  <dl class="detail-meta">
                    <div>
                      <dt>最可能</dt>
                      <dd>{{ selectedRow.mostLikely }}</dd>
                    </div>
                    <div>
                      <dt>持有倾向</dt>
                      <dd>{{ selectedRow.tendencyLabel }}</dd>
                    </div>
                    <div>
                      <dt>估计可靠性</dt>
                      <dd>{{ selectedRow.reliabilityLabel }}</dd>
                    </div>
                    <div>
                      <dt>首引</dt>
                      <dd>{{ selectedRow.firstLead }}</dd>
                    </div>
                  </dl>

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
                    <th>座席</th>
                    <th>全H概率</th>
                    <th>满贯概率</th>
                    <th>持猪概率</th>
                    <th>持羊概率</th>
                    <th>持变概率</th>
                    <th>红心负分预估</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in view.seatOutlooks" :key="row.seat" :class="{ 'is-self': row.isSelf }">
                    <th>{{ row.name }}</th>
                    <td>
                      {{ percent(row.fullHearts.value) }}
                      <small>{{ percent(row.fullHearts.ci95[0]) }}–{{ percent(row.fullHearts.ci95[1]) }}</small>
                    </td>
                    <td>
                      {{ percent(row.slam.value) }}
                      <small>{{ percent(row.slam.ci95[0]) }}–{{ percent(row.slam.ci95[1]) }}</small>
                    </td>
                    <td>{{ percent(row.pig) }}</td>
                    <td>{{ percent(row.sheep) }}</td>
                    <td>{{ percent(row.transformer) }}</td>
                    <td>{{ points(row.heartsNegative) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p class="micro-hint">
              “持猪/持羊/持变”是当前持有概率，不等同于最终得牌；红心负分按“已收红心 + 当前持红面值”估算，♥A 亮后翻倍。
            </p>
          </section>

          <div class="lower-grid">
            <section class="dynamic-section">
              <h4>优先任务排序</h4>
              <ol v-if="view.tasks.length > 0" class="task-list">
                <li v-for="task in view.tasks" :key="`${task.index}-${task.reason}`">
                  <span class="task-rank">#{{ task.index }}</span>
                  <span class="task-reason">{{ task.reason }}</span>
                  <span v-if="task.preferredSuits.length > 0" class="task-suits">
                    {{ task.preferredSuits.join(' / ') }}
                  </span>
                  <span class="task-priority">优先级 {{ task.priority }}</span>
                </li>
              </ol>
              <p v-else class="dynamic-muted">{{ view.noTasks }}</p>
            </section>

            <section class="dynamic-section">
              <h4>收齐与风险概率</h4>
              <p class="section-hint">结构采样估计，括号内为 95% 区间，仅作参考。</p>
              <div class="probability-columns">
                <div>
                  <h5>收齐 / 得分</h5>
                  <div v-for="row in view.scoreRows" :key="row.label" class="probability-row">
                    <span>{{ row.label }}</span>
                    <strong>{{ percent(row.estimate.value) }}</strong>
                    <small>
                      {{ percent(row.estimate.ci95[0]) }}–{{ percent(row.estimate.ci95[1]) }}
                    </small>
                  </div>
                </div>
                <div>
                  <h5>风险</h5>
                  <div v-for="row in view.riskRows" :key="row.label" class="probability-row">
                    <span>{{ row.label }}</span>
                    <strong>{{ percent(row.estimate.value) }}</strong>
                    <small>
                      {{ percent(row.estimate.ci95[0]) }}–{{ percent(row.estimate.ci95[1]) }}
                    </small>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <details class="panel-card holdings-details">
            <summary>各家持牌概览</summary>
            <div class="holding-table-scroll">
              <table class="holding-table">
                <thead>
                  <tr>
                    <th>座位</th>
                    <th>剩余</th>
                    <th v-for="suit in SUITS" :key="suit">{{ suit }}</th>
                    <th>较可能持有</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in view.holdings" :key="row.seat">
                    <th :class="{ 'is-self': row.isSelf }">{{ row.name }}</th>
                    <td>{{ Math.round(row.total) }}</td>
                    <td v-for="slot in row.suits" :key="slot.suit">
                      {{ Number.isInteger(slot.count) ? slot.count : slot.count.toFixed(1) }}
                    </td>
                    <td class="holding-likely">
                      <template v-if="row.likely.length > 0">
                        <span v-for="item in row.likely" :key="item.card" class="likely-chip">
                          {{ item.label }} {{ percent(item.probability) }}
                        </span>
                      </template>
                      <span v-else class="dynamic-muted">{{ row.isSelf ? '已知' : '—' }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </details>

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

.header-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.header-badge {
  border: 1px solid #dce8dc;
  border-radius: 999px;
  background: #fff;
  color: #4f6758;
  padding: 3px 8px;
  font-size: 10px;
  line-height: 1.4;
}

.header-badge.is-warning {
  border-color: #ebd79d;
  background: #fff9e7;
  color: #8a6d1f;
  font-weight: 700;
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
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 14px;
  overflow-y: auto;
  padding: 14px 20px 20px;
}

.status-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.status-cell {
  min-width: 0;
  padding: 9px 11px;
  border: 1px solid #e2e9df;
  border-radius: 10px;
  background: #fff;
}

.status-cell > span {
  display: block;
  color: #7b8c82;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.status-cell > strong {
  display: block;
  margin-top: 2px;
  color: #1f3327;
  font-size: 12px;
  line-height: 1.45;
}

.status-cell > small {
  display: block;
  margin-top: 2px;
  color: #7b8c82;
  font-size: 10px;
  line-height: 1.4;
}

.reveal-entry-line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.reveal-chip {
  border-radius: 999px;
  background: #eef4ea;
  color: #2f7d57;
  padding: 1px 6px;
  font-size: 10px;
  font-weight: 700;
}

.reveal-chip.is-auto {
  background: #fff4d6;
  color: #8a6d1f;
}

.dynamic-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.summary-card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 9px 11px;
  border: 1px solid #e2e9df;
  border-radius: 10px;
  background: #f7faf4;
}

.summary-card span {
  color: #62766a;
  font-size: 11px;
}

.summary-card strong {
  color: #1f3327;
  font-size: 17px;
}

.summary-card small {
  color: #7b8c82;
  font-size: 10px;
  line-height: 1.4;
}

.analysis-board {
  display: grid;
  grid-template-columns: minmax(220px, 0.9fr) minmax(0, 2.6fr) minmax(250px, 1.1fr);
  align-items: start;
  gap: 14px;
}

.analysis-left,
.analysis-right {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.panel-card {
  min-width: 0;
  padding: 11px 12px;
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
  grid-template-columns: 18px minmax(0, 1fr);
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
  font-size: 13px;
  font-weight: 800;
  line-height: 1.8;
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
  font-size: 11px;
  font-weight: 700;
  line-height: 1.7;
  white-space: nowrap;
}

.hand-chip.is-key {
  border-color: #e4c879;
  background: #fff8e1;
}

.hand-chip.is-lit {
  box-shadow: inset 0 0 0 1px #d28b37;
}

.hand-chip small {
  color: #8a6d1f;
  font-size: 9px;
}

.hand-chip i {
  color: #b1612a;
  font-size: 9px;
  font-style: normal;
}

.key-mini-list {
  display: grid;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.key-mini-list li {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 0;
  border-top: 1px dashed #edf1ea;
  font-size: 11px;
}

.key-mini-list li:first-child {
  border-top: 0;
}

.key-mini-list strong {
  color: #23382c;
}

.key-mini-list .known {
  color: #8a6d1f;
  font-size: 10px;
  font-weight: 700;
  text-align: right;
}

.key-mini-list .estimated {
  color: #2f7d57;
  font-size: 10px;
  font-weight: 700;
  text-align: right;
}

.void-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 11px;
}

.void-table th,
.void-table td {
  padding: 4px 5px;
  border-bottom: 1px solid #edf1ea;
  text-align: center;
}

.void-table thead th {
  color: #7b8c82;
  font-size: 10px;
  font-weight: 700;
}

.void-table tbody th {
  color: #42584b;
  font-size: 12px;
}

.void-hard {
  background: #fff0f0;
  color: #b14c4c;
  font-weight: 800;
}

.void-soft {
  background: #fff8e1;
  color: #8a6d1f;
  font-weight: 700;
}

.void-empty {
  color: #a7b3ab;
}

.micro-hint {
  margin: 5px 0 0;
  color: #8a988f;
  font-size: 9.5px;
  line-height: 1.45;
}

.firstlead-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 3px 0;
  border-top: 1px dashed #edf1ea;
  font-size: 11px;
}

.firstlead-row:first-of-type {
  border-top: 0;
}

.firstlead-row strong {
  width: 14px;
  color: #42584b;
}

.firstlead-row span {
  font-size: 10px;
  font-weight: 700;
}

.firstlead-row .is-released {
  color: #2f7d57;
}

.firstlead-row .is-pending {
  color: #8a6d1f;
}

.firstlead-row small {
  margin-left: auto;
  color: #8a988f;
  font-size: 9px;
}

.analysis-center {
  min-width: 0;
}

.table-panel {
  min-width: 0;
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
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 5px;
}

.table-controls input,
.table-controls select {
  height: 27px;
  border: 1px solid #d7e2d6;
  border-radius: 7px;
  background: #fff;
  color: #33493b;
  padding: 0 7px;
  font: inherit;
  font-size: 10.5px;
}

.table-controls input {
  width: 92px;
}

.external-table-wrap {
  max-height: 500px;
  overflow: auto;
  border: 1px solid #e2e9df;
  border-radius: 10px;
  background: #fff;
}

.external-table {
  width: 100%;
  min-width: 740px;
  border-collapse: collapse;
  font-size: 10.5px;
}

.external-table thead th {
  position: sticky;
  z-index: 2;
  top: 0;
  border-bottom: 1px solid #dce8dc;
  background: #f5f9f2;
  color: #62766a;
  padding: 6px 5px;
  font-size: 9.5px;
  font-weight: 800;
  text-align: left;
  white-space: nowrap;
}

.external-table td {
  border-bottom: 1px solid #eef2eb;
  padding: 4px 5px;
  vertical-align: middle;
}

.external-row {
  cursor: pointer;
}

.external-row:hover {
  background: #f5faf3;
}

.external-row.is-selected {
  background: #eaf5ee;
  box-shadow: inset 3px 0 0 #2f7d57;
}

.external-row.is-key .card-cell strong {
  color: #8a5a14;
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

.suit-group-row th {
  position: sticky;
  z-index: 1;
  top: 28px;
  background: #fbfcf8;
  color: #2f7d57;
  padding: 3px 6px;
  border-bottom: 1px solid #e2e9df;
  font-size: 9.5px;
  font-weight: 800;
  text-align: left;
}

.card-cell {
  white-space: nowrap;
}

.card-cell strong {
  margin-left: 2px;
  color: #23382c;
  font-size: 11.5px;
}

.suit-mark {
  color: #62766a;
  font-size: 10px;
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

.status-pill {
  display: inline-block;
  max-width: 158px;
  overflow: hidden;
  border-radius: 999px;
  background: #f1f5ee;
  color: #52675a;
  padding: 1px 6px;
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-pill.is-lit {
  background: #fff4d6;
  color: #8a6d1f;
}

.status-pill.is-played {
  background: #eef0ec;
  color: #8b978f;
}

.probability-cell {
  width: 52px;
  white-space: nowrap;
}

.mini-prob-track {
  display: inline-block;
  width: 24px;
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

.most-likely-cell {
  max-width: 90px;
  overflow: hidden;
  color: #33493b;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tendency-tag,
.reliability-tag,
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

.reliability-high {
  background: #e4f2e6;
  color: #2f6a46;
  font-weight: 700;
}

.reliability-medium {
  background: #fff6dd;
  color: #8a6d1f;
}

.reliability-low {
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

.evidence-cell {
  max-width: 150px;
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

.detail-probabilities {
  display: grid;
  gap: 5px;
  margin-top: 9px;
}

.detail-prob-row {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr) 38px;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
}

.detail-prob-row > span:first-child {
  color: #62766a;
}

.detail-prob-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
}

.detail-prob-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6fb98a, #2f7d57);
}

.detail-prob-row strong {
  color: #42584b;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.detail-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 5px;
  margin: 10px 0 0;
}

.detail-meta > div {
  min-width: 0;
  border: 1px solid #edf1ea;
  border-radius: 7px;
  padding: 4px 6px;
}

.detail-meta dt {
  color: #8a988f;
  font-size: 9px;
}

.detail-meta dd {
  margin: 1px 0 0;
  color: #33493b;
  font-size: 10.5px;
  font-weight: 700;
}

.detail-block {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px dashed #edf1ea;
}

.detail-block h5 {
  margin: 0 0 5px;
  color: #42584b;
  font-size: 11px;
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
  min-width: 700px;
  border-collapse: collapse;
  font-size: 11px;
}

.seat-outlook-table th,
.seat-outlook-table td {
  padding: 6px 8px;
  border-bottom: 1px solid #e8eee5;
  text-align: left;
  white-space: nowrap;
}

.seat-outlook-table thead th {
  background: #f5f9f2;
  color: #62766a;
  font-size: 10px;
}

.seat-outlook-table tbody th {
  color: #23382c;
}

.seat-outlook-table tbody tr.is-self th,
.seat-outlook-table tbody tr.is-self td {
  background: #f4faf3;
  color: #2f7d57;
  font-weight: 700;
}

.seat-outlook-table td small {
  margin-left: 3px;
  color: #8a988f;
  font-size: 9px;
}

.lower-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
  gap: 18px;
}

.section-hint {
  margin: 0 0 8px;
  color: #7b8c82;
  font-size: 10.5px;
}

.dynamic-muted {
  margin: 0;
  color: #7b8c82;
  font-size: 11px;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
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

.task-suits {
  color: #62766a;
  font-size: 10px;
  white-space: nowrap;
}

.task-priority {
  color: #8a6d1f;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.probability-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.probability-columns h5 {
  margin: 0 0 5px;
  color: #42584b;
  font-size: 11px;
}

.probability-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 48px 72px;
  align-items: baseline;
  gap: 5px;
  padding: 4px 0;
  border-bottom: 1px dashed #e8eee5;
  font-size: 10.5px;
}

.probability-row strong {
  color: #1f3327;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.probability-row small {
  color: #7b8c82;
  text-align: right;
  font-size: 9px;
  font-variant-numeric: tabular-nums;
}

.holdings-details {
  padding: 9px 12px;
}

.holdings-details summary {
  color: #42584b;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.holding-table {
  width: 100%;
  min-width: 470px;
  margin-top: 8px;
  border-collapse: collapse;
  font-size: 11px;
}

.holding-table-scroll {
  overflow-x: auto;
}

.holding-table th,
.holding-table td {
  padding: 5px 6px;
  border-bottom: 1px solid #e8eee5;
  text-align: left;
  vertical-align: top;
}

.holding-table thead th {
  color: #62766a;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.holding-table tbody th {
  color: #23382c;
  white-space: nowrap;
}

.holding-table tbody th.is-self {
  color: #2f7d57;
}

.holding-likely {
  min-width: 120px;
}

.likely-chip {
  display: inline-block;
  margin: 1px 4px 1px 0;
  padding: 1px 5px;
  border-radius: 999px;
  background: #eef4ea;
  color: #42584b;
  font-size: 9px;
  white-space: nowrap;
}

.dynamic-note {
  margin: 0;
  padding-top: 8px;
  border-top: 1px solid #e2e9df;
  color: #7b8c82;
  font-size: 10px;
  line-height: 1.5;
}

@media (max-width: 1180px) {
  .analysis-board {
    grid-template-columns: minmax(0, 1fr) minmax(250px, 0.6fr);
  }

  .analysis-left {
    grid-column: 1 / -1;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .analysis-left > .panel-card:last-child {
    grid-column: span 1;
  }

  .external-table-wrap {
    max-height: 430px;
  }
}

@media (max-width: 900px) {
  .status-strip,
  .dynamic-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .analysis-board,
  .analysis-left,
  .lower-grid,
  .probability-columns {
    grid-template-columns: minmax(0, 1fr);
  }

  .analysis-left {
    grid-column: auto;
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

  .status-strip,
  .dynamic-summary {
    grid-template-columns: minmax(0, 1fr);
  }

  .detail-meta {
    grid-template-columns: minmax(0, 1fr);
  }

  .task-list li {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .task-priority,
  .task-suits {
    grid-column: 2;
  }
}
</style>
