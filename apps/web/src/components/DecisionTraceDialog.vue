<script setup lang="ts">
import { computed } from 'vue';
import type { V2PlayDecisionTrace } from '@card-platform/pig-strategy';
import { buildDecisionTraceView } from '../decisionTrace';

const props = defineProps<{
  modelValue: boolean;
  trace: V2PlayDecisionTrace | null;
}>();

const emit = defineEmits<{
  (event: 'update:modelValue', value: boolean): void;
}>();

const view = computed(() =>
  props.modelValue && props.trace ? buildDecisionTraceView(props.trace) : null,
);

function close(): void {
  emit('update:modelValue', false);
}

function eventText(
  entries: readonly { readonly key: string; readonly text: string }[],
): string {
  return entries.length > 0
    ? entries.map(({ key, text }) => `${key}=${text}`).join('，')
    : '—';
}
</script>

<template>
  <Teleport to="body">
    <div v-if="modelValue" class="decision-trace-backdrop" @click.self="close">
      <div
        class="decision-trace-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="V2 决策追踪"
      >
        <header class="decision-trace-header">
          <div>
            <p class="decision-trace-kicker">V2 决策追踪 · 只读</p>
            <h3>V2 出牌决策与解释</h3>
            <p v-if="view" class="decision-trace-sub">
              {{ view.packageId }} · {{ view.packageVersion }} ·
              规则引擎 {{ view.ruleEngineVersion }} ·
              行动座位 {{ view.actingSeatLabel }}
            </p>
          </div>
          <button
            class="decision-trace-close"
            type="button"
            aria-label="关闭 V2 决策追踪"
            @click="close"
          >
            ×
          </button>
        </header>

        <div v-if="!view" class="decision-trace-empty">
          当前没有可显示的 V2 决策追踪（需要轮到南家出牌且挂载 V2 决策包）。
        </div>

        <div v-else class="decision-trace-body">
          <p class="decision-trace-note">{{ view.publicOnlyNote }}</p>

          <section class="decision-trace-panel decision-trace-summary">
            <div class="decision-trace-section-head">
              <h4>决策摘要与包标识</h4>
              <span class="decision-trace-badge" :class="{ 'is-calibrated': view.search.calibrated }">
                {{ view.calibrationLabel }}
              </span>
            </div>
            <dl class="decision-trace-dl">
              <div><dt>推荐牌</dt><dd><strong>{{ view.chosenLabel }}</strong></dd></div>
              <div>
                <dt>合法候选</dt>
                <dd>
                  <span
                    v-for="card in view.legalCards"
                    :key="card.card"
                    class="decision-trace-chip"
                    :class="{ 'is-chosen': card.chosen }"
                  >
                    {{ card.label }}
                  </span>
                  <span v-if="view.uniqueLegal" class="decision-trace-tag">唯一合法牌</span>
                </dd>
              </div>
              <div><dt>决策理由</dt><dd>{{ view.reason }}</dd></div>
              <div><dt>决策包</dt><dd>{{ view.packageId }} · {{ view.packageVersion }}</dd></div>
              <div><dt>包哈希</dt><dd class="mono">{{ view.packageHash }}</dd></div>
              <div><dt>规则引擎</dt><dd>{{ view.ruleEngineVersion }}</dd></div>
              <div>
                <dt>校准状态</dt>
                <dd>{{ view.calibrationLabel }}（heuristic={{ view.search.heuristic }}，calibrated={{ view.search.calibrated }}）</dd>
              </div>
            </dl>
          </section>

          <section class="decision-trace-panel decision-trace-candidates">
            <div class="decision-trace-section-head">
              <h4>合法候选与团队效用</h4>
              <span>{{ view.candidates.length }} 项</span>
            </div>
            <div class="decision-trace-table-wrap">
              <table class="decision-trace-table">
                <thead>
                  <tr>
                    <th>候选</th>
                    <th>选中</th>
                    <th>计划提案</th>
                    <th>期望团队效用</th>
                    <th>风险调整值</th>
                    <th>尾部损失</th>
                    <th>最差世界</th>
                    <th>世界值</th>
                    <th>事件概率</th>
                    <th>校准</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="candidate in view.candidates"
                    :key="candidate.card"
                    :class="{ 'is-chosen': candidate.chosen }"
                  >
                    <td>{{ candidate.label }}</td>
                    <td>{{ candidate.chosen ? '✓ 推荐' : '' }}</td>
                    <td>{{ candidate.planProposals.length > 0 ? candidate.planProposals.join('、') : '—' }}</td>
                    <td class="numeric">{{ candidate.expectedTeamValueText }}</td>
                    <td class="numeric">{{ candidate.riskAdjustedValueText }}</td>
                    <td class="numeric">{{ candidate.tailLossText }}</td>
                    <td class="numeric">{{ candidate.worstWorldValueText }}</td>
                    <td class="numeric">{{ candidate.worldValuesText }}</td>
                    <td>{{ eventText(candidate.eventProbabilities) }}</td>
                    <td>{{ candidate.calibrationLabel }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="decision-trace-panel decision-trace-plans">
            <div class="decision-trace-section-head">
              <h4>计划与生命周期</h4>
              <span>{{ view.plans.length }} 项</span>
            </div>
            <div class="decision-trace-table-wrap">
              <table class="decision-trace-table">
                <thead>
                  <tr>
                    <th>计划</th>
                    <th>状态</th>
                    <th>当前步骤</th>
                    <th>置信度</th>
                    <th>提案牌</th>
                    <th>原因</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="plan in view.plans"
                    :key="plan.planId"
                    :class="{ 'is-active': plan.active }"
                  >
                    <td>{{ plan.planId }}</td>
                    <td>{{ plan.statusLabel }}（{{ plan.status }}）</td>
                    <td>{{ plan.stepId ?? '—' }}</td>
                    <td class="numeric">{{ plan.confidenceText }}</td>
                    <td>{{ plan.proposalLabels.length > 0 ? plan.proposalLabels.join('、') : '—' }}</td>
                    <td>{{ plan.reason || '—' }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="decision-trace-panel decision-trace-search">
            <div class="decision-trace-section-head">
              <h4>搜索统计与降级</h4>
              <span>{{ view.search.sampleLabel }}</span>
            </div>
            <dl class="decision-trace-dl is-compact">
              <div><dt>模式</dt><dd>{{ view.search.modeLabel }}（{{ view.search.mode }}）</dd></div>
              <div><dt>采样世界</dt><dd>{{ view.search.worlds }}</dd></div>
              <div><dt>搜索深度</dt><dd>{{ view.search.depthTricks }} 墩</dd></div>
              <div><dt>模拟次数</dt><dd>{{ view.search.simulations }}</dd></div>
              <div><dt>降级</dt><dd>{{ view.search.degradedText }}</dd></div>
              <div><dt>低样本</dt><dd>{{ view.search.lowSample ? '是' : '否' }}</dd></div>
              <div>
                <dt>启发式/校准</dt>
                <dd>heuristic={{ view.search.heuristic }}，calibrated={{ view.search.calibrated }} · {{ view.search.calibrationLabel }}</dd>
              </div>
            </dl>
          </section>

          <section class="decision-trace-panel decision-trace-intents">
            <div class="decision-trace-section-head">
              <h4>同伴意图假设（仅公开信息）</h4>
              <span>{{ view.partnerIntent.length }} 项</span>
            </div>
            <p v-if="view.partnerIntent.length === 0" class="decision-trace-muted">无</p>
            <ul v-else class="decision-trace-list">
              <li v-for="intent in view.partnerIntent" :key="intent.hypothesisId">
                <strong>{{ intent.hypothesisId }}</strong>
                <span>置信度 {{ intent.confidenceText }}（{{ intent.percentText }}）</span>
                <span>公开依据：{{ intent.publicBasis }}</span>
                <span>证据：{{ intent.evidence.length > 0 ? intent.evidence.join('、') : '—' }}</span>
                <span>矛盾：{{ intent.contradictions.length > 0 ? intent.contradictions.join('、') : '无' }}</span>
              </li>
            </ul>
          </section>

          <section class="decision-trace-panel decision-trace-conventions">
            <div class="decision-trace-section-head">
              <h4>内嵌约定标签（只读解释）</h4>
              <span>{{ view.conventionLabels.length }} 项</span>
            </div>
            <div class="decision-trace-table-wrap">
              <table class="decision-trace-table">
                <thead>
                  <tr>
                    <th>约定</th>
                    <th>版本</th>
                    <th>状态</th>
                    <th>置信度</th>
                    <th>证据</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="label in view.conventionLabels" :key="label.conventionId">
                    <td>{{ label.conventionId }}</td>
                    <td>{{ label.version }}</td>
                    <td>{{ label.statusLabel }}（{{ label.status }}）</td>
                    <td class="numeric">{{ label.confidenceText }}</td>
                    <td>{{ label.evidence.length > 0 ? label.evidence.join('、') : '—' }}</td>
                    <td>{{ label.scopeNote }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section class="decision-trace-panel decision-trace-assumptions">
            <div class="decision-trace-section-head">
              <h4>策略假设</h4>
              <span>{{ view.strategyAssumptions.length }} 项</span>
            </div>
            <ul class="decision-trace-list">
              <li v-for="entry in view.strategyAssumptions" :key="entry.assumptionId">
                <strong>{{ entry.assumptionId }}</strong>
                <span>{{ entry.detail }}</span>
                <span>{{ entry.calibrationLabel }}（heuristic={{ entry.heuristic }}，calibrated={{ entry.calibrated }}）</span>
              </li>
            </ul>
          </section>

          <section class="decision-trace-panel decision-trace-conflicts">
            <div class="decision-trace-section-head">
              <h4>冲突标记</h4>
              <span>{{ view.conflicts.length }} 项</span>
            </div>
            <p v-if="view.conflicts.length === 0" class="decision-trace-muted">无冲突</p>
            <ul v-else class="decision-trace-list">
              <li v-for="conflict in view.conflicts" :key="`${conflict.code}-${conflict.detail}`">
                <strong>{{ conflict.code }}</strong>
                <span>{{ conflict.detail }}</span>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.decision-trace-backdrop {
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

.decision-trace-dialog {
  display: flex;
  width: min(1320px, 97vw);
  max-height: 94vh;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid #d7e2d6;
  border-radius: 16px;
  background: #fbfcf8;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.45);
  color: #23382c;
}

.decision-trace-header {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 22px 13px;
  border-bottom: 1px solid #e2e9df;
  background: #f7faf4;
}

.decision-trace-kicker {
  margin: 0 0 4px;
  color: #2f7d57;
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.16em;
}

.decision-trace-header h3 {
  margin: 0;
  color: #1f3327;
  font-size: 20px;
}

.decision-trace-sub {
  margin: 5px 0 0;
  color: #62766a;
  font-size: 12px;
}

.decision-trace-close {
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

.decision-trace-close:hover {
  background: #eef4ea;
}

.decision-trace-empty {
  padding: 40px 22px;
  color: #62766a;
  text-align: center;
}

.decision-trace-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  padding: 12px 20px 18px;
}

.decision-trace-note {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f1f7ed;
  color: #4d6355;
  font-size: 11px;
}

.decision-trace-panel {
  padding: 11px 13px;
  border: 1px solid #e2e9df;
  border-radius: 12px;
  background: #fff;
}

.decision-trace-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.decision-trace-section-head h4 {
  margin: 0;
  color: #1f3327;
  font-size: 13px;
}

.decision-trace-section-head span {
  color: #62766a;
  font-size: 11px;
  font-weight: 700;
}

.decision-trace-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: #fff2d0;
  color: #8a5a00;
}

.decision-trace-badge.is-calibrated {
  background: #e3f4e7;
  color: #256a42;
}

.decision-trace-dl {
  display: grid;
  gap: 6px;
  margin: 0;
}

.decision-trace-dl > div {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 8px;
  font-size: 12px;
}

.decision-trace-dl.is-compact {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.decision-trace-dl dt {
  color: #62766a;
  font-weight: 700;
}

.decision-trace-dl dd {
  margin: 0;
  word-break: break-word;
}

.decision-trace-chip {
  display: inline-block;
  margin: 1px 4px 1px 0;
  padding: 1px 7px;
  border-radius: 999px;
  background: #eef4ea;
  color: #42584b;
  font-size: 11px;
  font-weight: 700;
}

.decision-trace-chip.is-chosen {
  background: #ffe6a3;
  color: #5c3d00;
}

.decision-trace-tag {
  display: inline-block;
  margin-left: 4px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #e8eefc;
  color: #31508a;
  font-size: 10px;
  font-weight: 800;
}

.decision-trace-table-wrap {
  overflow-x: auto;
}

.decision-trace-table {
  width: 100%;
  min-width: 780px;
  border-collapse: collapse;
  font-size: 11.5px;
}

.decision-trace-table th,
.decision-trace-table td {
  padding: 5px 7px;
  border-bottom: 1px solid #e8eee5;
  text-align: left;
  vertical-align: top;
}

.decision-trace-table thead th {
  background: #f5f9f2;
  color: #62766a;
  font-size: 10.5px;
  font-weight: 800;
  white-space: nowrap;
}

.decision-trace-table td.numeric {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.decision-trace-table tr.is-chosen {
  background: #fff8e4;
}

.decision-trace-table tr.is-active {
  background: #f2faf3;
}

.decision-trace-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 12px;
}

.decision-trace-list li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 1px solid #e8eee5;
  border-radius: 8px;
  background: #fbfdf9;
}

.decision-trace-muted {
  margin: 0;
  color: #7b8c82;
  font-size: 12px;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10.5px;
  word-break: break-all;
}

@media (max-width: 720px) {
  .decision-trace-backdrop {
    padding: 6px;
  }

  .decision-trace-dialog {
    width: 100vw;
    max-height: 98vh;
  }

  .decision-trace-body {
    padding: 10px;
  }

  .decision-trace-dl.is-compact {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
