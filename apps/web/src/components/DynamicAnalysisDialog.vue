<script setup lang="ts">
import { computed } from 'vue';
import { HAND_SUIT_ORDER, type MatchGameState, type Suit } from '@card-platform/pig-domain';
import { buildDynamicAnalysisView } from '../dynamicAnalysis';

const props = defineProps<{
  modelValue: boolean;
  state: MatchGameState | null;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
}>();

const SUITS: readonly Suit[] = HAND_SUIT_ORDER;

const view = computed(() =>
  props.modelValue && props.state ? buildDynamicAnalysisView(props.state) : null,
);

function close(): void {
  emit('update:modelValue', false);
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function count(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}
</script>

<template>
  <Teleport to="body">
    <div v-if="modelValue" class="dynamic-analysis-backdrop" @click.self="close">
      <div
        class="dynamic-analysis-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="动态分析"
      >
        <header class="dynamic-analysis-header">
          <div>
            <p class="dynamic-analysis-kicker">DYNAMIC ANALYSIS · 动态分析</p>
            <h3>当前出牌动态</h3>
            <p v-if="state" class="dynamic-analysis-sub">
              第 {{ state.roundNumber }} 局 · 第 {{ state.dealNumber }} 副 ·
              第 {{ state.trickNumber }} 墩
              <span v-if="view"> · {{ view.modelVersion }} · {{ view.sampleCount }} 个采样世界</span>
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
          当前没有可分析的出牌状态（需要处于出牌阶段且能看到南家手牌）。
        </div>

        <div v-else class="dynamic-analysis-body">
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

          <div class="dynamic-two-col">
            <section class="dynamic-section">
              <h4>各家持牌情况</h4>
              <p class="section-hint">南家为自己可见手牌；其余座位为公开信息推断。</p>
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
                      <td>{{ count(row.total) }}</td>
                      <td v-for="slot in row.suits" :key="slot.suit">{{ count(slot.count) }}</td>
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
            </section>

            <section class="dynamic-section">
              <h4>关键张位置分布</h4>
              <p class="section-hint">已亮、已出或已在手中的关键张显示确定归属。</p>
              <ul class="key-card-list">
                <li v-for="key in view.keyCards" :key="key.id">
                  <div class="key-card-head">
                    <strong>{{ key.name }}</strong>
                    <span v-if="key.known" class="key-known">{{ key.known }}</span>
                  </div>
                  <div v-if="key.probabilities.length > 0" class="key-bars">
                    <div v-for="entry in key.probabilities" :key="entry.seat" class="key-bar">
                      <span class="key-seat">{{ entry.name }}</span>
                      <span class="key-track">
                        <span
                          class="key-fill"
                          :style="{ width: `${Math.round(entry.probability * 100)}%` }"
                        />
                      </span>
                      <span class="key-value">{{ percent(entry.probability) }}</span>
                    </div>
                  </div>
                </li>
              </ul>
            </section>
          </div>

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
  padding: 18px;
  background: rgba(3, 18, 12, 0.7);
  backdrop-filter: blur(3px);
}

.dynamic-analysis-dialog {
  display: flex;
  width: min(1040px, 96vw);
  max-height: 90vh;
  flex-direction: column;
  overflow-y: auto;
  border: 1px solid #d7e2d6;
  border-radius: 16px;
  background: #fbfcf8;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
  color: #23382c;
}

.dynamic-analysis-header {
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
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px 22px 22px;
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
  padding: 10px 12px;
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
  font-size: 18px;
}

.summary-card small {
  color: #7b8c82;
  font-size: 10px;
  line-height: 1.4;
}

.summary-card-wide {
  grid-column: span 1;
}

.dynamic-section {
  min-width: 0;
}

.dynamic-section h4 {
  margin: 0 0 6px;
  color: #23382c;
  font-size: 14px;
}

.dynamic-section h5 {
  margin: 0 0 6px;
  color: #42584b;
  font-size: 12px;
}

.section-hint {
  margin: 0 0 8px;
  color: #7b8c82;
  font-size: 11px;
}

.dynamic-muted {
  margin: 0;
  color: #7b8c82;
  font-size: 12px;
}

.task-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.task-list li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid #e2e9df;
  border-radius: 9px;
  background: #fff;
  font-size: 12px;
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
  font-size: 11px;
}

.task-priority {
  color: #8a6d1f;
  font-size: 11px;
  font-weight: 700;
}

.dynamic-two-col {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 18px;
}

.holding-table {
  width: 100%;
  min-width: 470px;
  border-collapse: collapse;
  font-size: 12px;
}

.holding-table-scroll {
  overflow-x: auto;
}

.holding-table th,
.holding-table td {
  padding: 6px 7px;
  border-bottom: 1px solid #e8eee5;
  text-align: left;
  vertical-align: top;
}

.holding-table thead th {
  color: #62766a;
  font-size: 11px;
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
  font-size: 10px;
  white-space: nowrap;
}

.key-card-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.key-card-list li {
  padding: 8px 10px;
  border: 1px solid #e2e9df;
  border-radius: 9px;
  background: #fff;
}

.key-card-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 5px;
  font-size: 12px;
}

.key-known {
  color: #8a6d1f;
  font-size: 11px;
  font-weight: 700;
}

.key-bars {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.key-bar {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr) 42px;
  align-items: center;
  gap: 6px;
  font-size: 11px;
}

.key-seat {
  color: #62766a;
}

.key-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: #edf2e9;
}

.key-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6fb98a, #2f7d57);
}

.key-value {
  color: #42584b;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.probability-columns {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 18px;
}

.probability-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 52px 78px;
  align-items: baseline;
  gap: 6px;
  padding: 5px 0;
  border-bottom: 1px dashed #e8eee5;
  font-size: 12px;
}

.probability-row strong {
  color: #1f3327;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.probability-row small {
  color: #7b8c82;
  text-align: right;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.dynamic-note {
  margin: 0;
  padding-top: 10px;
  border-top: 1px solid #e2e9df;
  color: #7b8c82;
  font-size: 11px;
  line-height: 1.5;
}

@media (max-width: 820px) {
  .dynamic-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dynamic-two-col,
  .probability-columns {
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
