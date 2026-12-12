<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  HEART_A,
  PIG,
  SHEEP,
  TRANSFORMER,
  type CardCode,
} from '@card-platform/pig-domain';
import {
  ORIGINAL_STRATEGY_SYSTEM_ID,
  addSignalTrust,
  deleteSignalTrust,
  deleteStrategyPolicy,
  latestStrategyVersion,
  policyEffectLabel,
  updateSignalTrust,
  type PlayBiasKey,
  type StrategyPolicy,
  type StrategyPolicyDraft,
  type StrategyPolicyEffect,
  type StrategyPolicyPhase,
  type StrategySystem,
  type StrategySystemVersion,
} from '@card-platform/pig-strategy';
import {
  getStrategySystemStore,
  listStrategySystems,
  persistStrategySystems,
  strategySystemsRevision,
} from '../strategySystems';
import {
  getSignalSystemStore,
  listSignalSystems,
  registeredSignalTemplates,
  signalNameLookup,
  signalSystemsRevision,
} from '../signalSystems';
import SignalSystemsPanel from './SignalSystemsPanel.vue';
import VersionTimeline from './VersionTimeline.vue';

type EditorMode = 'none' | 'add' | 'edit';
type PanelTab = 'strategy' | 'signal';

function readTabFromHash(): PanelTab {
  return window.location.hash === '#systems/signal' ? 'signal' : 'strategy';
}

const activeTab = ref<PanelTab>(readTabFromHash());

interface PolicyForm {
  id: string;
  name: string;
  description: string;
  phase: StrategyPolicyPhase;
  card: CardCode;
  playKey: PlayBiasKey;
  weight: number;
  enabled: boolean;
}

const PHASE_LABELS: Readonly<Record<StrategyPolicyPhase, string>> = {
  LIGHTING: '亮牌',
  PLAY: '出牌',
};
const CARD_OPTIONS: ReadonlyArray<{ value: CardCode; label: string }> = [
  { value: PIG, label: '猪 ♠Q' },
  { value: SHEEP, label: '羊 ♦J' },
  { value: TRANSFORMER, label: '变压器 ♣10' },
  { value: HEART_A, label: '红桃 A ♥A' },
];
const PLAY_KEYS: ReadonlyArray<{ value: PlayBiasKey; label: string }> = [
  { value: 'preserveKeyCards', label: '保留关键牌' },
  { value: 'preferLowerRank', label: '优先低牌' },
  { value: 'dumpPenalty', label: '倾泻罚分牌' },
];

const selectedSystemId = ref(ORIGINAL_STRATEGY_SYSTEM_ID);
const selectedVersionNumber = ref<number | null>(null);
const editorMode = ref<EditorMode>('none');
const editingPolicyId = ref('');
const busy = ref(false);
const message = ref('');
const error = ref('');
const form = ref<PolicyForm>(emptyForm('LIGHTING'));

const systems = computed(() => {
  void strategySystemsRevision.value;
  return listStrategySystems();
});
const selectedSystem = computed<StrategySystem | null>(
  () => systems.value.find((system) => system.id === selectedSystemId.value) ?? null,
);
const selectedVersion = computed<StrategySystemVersion | null>(() => {
  const system = selectedSystem.value;
  if (!system) return null;
  return (
    system.versions.find((version) => version.version === selectedVersionNumber.value) ??
    latestStrategyVersion(system)
  );
});
const canDeleteSystem = computed(
  () => selectedSystem.value !== null && selectedSystem.value.id !== ORIGINAL_STRATEGY_SYSTEM_ID,
);
const canDeleteVersion = computed(() => (selectedVersion.value?.version ?? 0) > 1);

const signalNames = computed(() => {
  void signalSystemsRevision.value;
  return signalNameLookup(listSignalSystems());
});
const trustRows = computed(() =>
  (selectedVersion.value?.signalTrust ?? []).map((binding) => ({
    ...binding,
    name: signalNames.value.get(binding.signalId) ?? binding.signalId,
  })),
);
const availableTrustSignals = computed(() => {
  const used = new Set(selectedVersion.value?.signalTrust.map((binding) => binding.signalId) ?? []);
  return registeredSignalTemplates().filter((template) => !used.has(template.id));
});
const addTrustSignalId = ref('');

const timelineEntries = computed(() =>
  (selectedSystem.value?.versions ?? []).map((version) => ({
    version: version.version,
    label: version.label,
    createdAt: version.createdAt,
    sourceKind: version.source.kind,
    ...(version.source.derivedFromVersion === undefined
      ? {}
      : { derivedFromVersion: version.source.derivedFromVersion }),
    configHash: version.configHash,
  })),
);

function switchTab(tab: PanelTab): void {
  activeTab.value = tab;
  const hash = tab === 'strategy' ? '#systems/strategy' : '#systems/signal';
  if (window.location.hash !== hash) window.location.hash = hash;
}

function onTabKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  event.preventDefault();
  const next: PanelTab = activeTab.value === 'strategy' ? 'signal' : 'strategy';
  switchTab(next);
  const target = (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(
    `[data-tab="${next}"]`,
  );
  target?.focus();
}

function onHashChange(): void {
  activeTab.value = readTabFromHash();
}

function saveTrustWeight(signalId: string, event: Event): void {
  const version = selectedVersion.value;
  const target = event.target;
  if (!version || !(target instanceof HTMLInputElement)) return;
  const weight = Number(target.value);
  if (!Number.isInteger(weight) || weight < 0 || weight > 5) {
    report(new RangeError('信号信任权重必须是 0 到 5 的整数'));
    return;
  }
  clearFeedback();
  try {
    const next = getStrategySystemStore().updateSignalTrust(
      selectedSystemId.value,
      version.version,
      signalId,
      { weight },
    );
    persistStrategySystems();
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `已把 ${signalId} 的信任权重设为 ${weight}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function addTrust(): void {
  const version = selectedVersion.value;
  const signalId = addTrustSignalId.value || availableTrustSignals.value[0]?.id;
  if (!version || !signalId) return;
  clearFeedback();
  try {
    const next = getStrategySystemStore().addSignalTrust(
      selectedSystemId.value,
      version.version,
      { signalId, weight: 1 },
    );
    persistStrategySystems();
    addTrustSignalId.value = '';
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `已新增信号信任 ${signalId}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function removeTrust(signalId: string): void {
  const version = selectedVersion.value;
  if (!version) return;
  if (!window.confirm(`删除信号信任 ${signalId}？将生成新版本。`)) return;
  clearFeedback();
  try {
    const next = getStrategySystemStore().deleteSignalTrust(
      selectedSystemId.value,
      version.version,
      signalId,
    );
    persistStrategySystems();
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `已删除信号信任 ${signalId}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function openSignalTab(): void {
  switchTab('signal');
}

function selectVersion(version: number): void {
  selectedVersionNumber.value = version;
}

function emptyForm(phase: StrategyPolicyPhase): PolicyForm {
  return {
    id: '',
    name: '',
    description: '',
    phase,
    card: PIG,
    playKey: 'preserveKeyCards',
    weight: 0,
    enabled: true,
  };
}

function report(value: unknown): void {
  error.value = value instanceof Error ? value.message : String(value);
}

function clearFeedback(): void {
  error.value = '';
  message.value = '';
}

function selectSystem(id: string): void {
  selectedSystemId.value = id;
  const system = getStrategySystemStore().get(id);
  selectedVersionNumber.value = system ? latestStrategyVersion(system).version : null;
  editorMode.value = 'none';
  clearFeedback();
}

function policyKey(policy: StrategyPolicy): string {
  return `${policy.phase}:${policy.id}`;
}

function effectLabel(policy: StrategyPolicy): string {
  return policyEffectLabel(policy.effect);
}

function nextPolicyId(phase: StrategyPolicyPhase): string {
  const existing = new Set(selectedVersion.value?.policies.map((policy) => policy.id) ?? []);
  const prefix = phase.toLowerCase();
  let index = 1;
  while (existing.has(`${prefix}.custom-${index}`)) index += 1;
  return `${prefix}.custom-${index}`;
}

function startAdd(): void {
  clearFeedback();
  editorMode.value = 'add';
  editingPolicyId.value = '';
  form.value = {
    ...emptyForm('LIGHTING'),
    id: nextPolicyId('LIGHTING'),
  };
}

function startEdit(policy: StrategyPolicy): void {
  clearFeedback();
  editorMode.value = 'edit';
  editingPolicyId.value = policy.id;
  form.value = {
    id: policy.id,
    name: policy.name,
    description: policy.description,
    phase: policy.phase,
    card: policy.effect.kind === 'LIGHTING_BIAS' ? policy.effect.card : PIG,
    playKey: policy.effect.kind === 'PLAY_BIAS' ? policy.effect.key : 'preserveKeyCards',
    weight: policy.effect.weight,
    enabled: policy.enabled,
  };
}

function cancelEditor(): void {
  editorMode.value = 'none';
  editingPolicyId.value = '';
}

function changePhase(): void {
  if (editorMode.value === 'add') {
    form.value = { ...form.value, id: nextPolicyId(form.value.phase) };
  }
}

function buildEffect(value: PolicyForm): StrategyPolicyEffect {
  if (value.phase === 'LIGHTING') {
    return { kind: 'LIGHTING_BIAS', card: value.card, weight: value.weight };
  }
  return { kind: 'PLAY_BIAS', key: value.playKey, weight: value.weight };
}

function saveEditor(): void {
  const version = selectedVersion.value;
  if (!version) return;
  clearFeedback();
  busy.value = true;
  try {
    const effect = buildEffect(form.value);
    const store = getStrategySystemStore();
    if (editorMode.value === 'add') {
      const draft: StrategyPolicyDraft = {
        id: form.value.id,
        name: form.value.name,
        description: form.value.description,
        phase: form.value.phase,
        enabled: form.value.enabled,
        effect,
      };
      const next = store.addPolicy(selectedSystemId.value, version.version, draft);
      persistStrategySystems();
      selectedVersionNumber.value = latestStrategyVersion(next).version;
      message.value = `已新增策略 ${draft.id}，并生成 v${selectedVersionNumber.value}。`;
    } else {
      const next = store.updatePolicy(selectedSystemId.value, version.version, editingPolicyId.value, {
        name: form.value.name,
        description: form.value.description,
        phase: form.value.phase,
        enabled: form.value.enabled,
        effect,
      });
      persistStrategySystems();
      selectedVersionNumber.value = latestStrategyVersion(next).version;
      message.value = `已保存策略 ${editingPolicyId.value} 的修改，并生成 v${selectedVersionNumber.value}。`;
    }
    editorMode.value = 'none';
    editingPolicyId.value = '';
  } catch (value) {
    report(value);
  } finally {
    busy.value = false;
  }
}

function togglePolicy(policy: StrategyPolicy): void {
  const version = selectedVersion.value;
  if (!version) return;
  clearFeedback();
  try {
    const next = getStrategySystemStore().updatePolicy(
      selectedSystemId.value,
      version.version,
      policy.id,
      { enabled: !policy.enabled },
    );
    persistStrategySystems();
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `策略 ${policy.id} 已${policy.enabled ? '停用' : '启用'}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function removePolicy(policy: StrategyPolicy): void {
  const version = selectedVersion.value;
  if (!version) return;
  if (!window.confirm(`删除策略 ${policy.id}「${policy.name}」？将生成新版本，已挂载的旧版本不受影响。`)) {
    return;
  }
  clearFeedback();
  try {
    const next = deleteStrategyPolicy(
      getStrategySystemStore().require(selectedSystemId.value),
      version.version,
      policy.id,
    );
    getStrategySystemStore().replace(next);
    persistStrategySystems();
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `已删除策略 ${policy.id}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function createDerivedVersion(): void {
  const system = selectedSystem.value;
  const version = selectedVersion.value;
  if (!system || !version) return;
  clearFeedback();
  try {
    const next = getStrategySystemStore().appendVersion(system.id, {
      label: `${version.label} · 复制`,
      description: version.description,
      baseImplementation: version.baseImplementation,
      policies: version.policies.map((policy) => ({
        id: policy.id,
        name: policy.name,
        description: policy.description,
        phase: policy.phase,
        enabled: policy.enabled,
        effect: policy.effect,
      })),
      source: { ...version.source, kind: version.source.kind === 'ORIGINAL' ? 'MANUAL' : version.source.kind, derivedFromVersion: version.version },
    });
    persistStrategySystems();
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `已复制为 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function removeVersion(): void {
  const system = selectedSystem.value;
  const version = selectedVersion.value;
  if (!system || !version) return;
  if (!window.confirm(`删除 ${system.name} v${version.version}？已挂载的对局不受影响。`)) return;
  clearFeedback();
  try {
    const next = getStrategySystemStore().deleteVersion(system.id, version.version);
    persistStrategySystems();
    selectedVersionNumber.value = latestStrategyVersion(next).version;
    message.value = `已删除 v${version.version}。`;
  } catch (value) {
    report(value);
  }
}

function removeSystem(): void {
  const system = selectedSystem.value;
  if (!system) return;
  if (!window.confirm(`删除策略系统「${system.name}」及其全部版本？已挂载的对局不受影响。`)) return;
  clearFeedback();
  try {
    getStrategySystemStore().delete(system.id);
    persistStrategySystems();
    selectedSystemId.value = ORIGINAL_STRATEGY_SYSTEM_ID;
    selectedVersionNumber.value = latestStrategyVersion(
      getStrategySystemStore().require(ORIGINAL_STRATEGY_SYSTEM_ID),
    ).version;
    message.value = `已删除 ${system.name}。`;
  } catch (value) {
    report(value);
  }
}

function formatNumber(value: number | undefined): string {
  return value === undefined ? '—' : Number.isInteger(value) ? String(value) : value.toFixed(3);
}

watch(
  () => selectedVersionNumber.value,
  () => {
    if (editorMode.value !== 'none') cancelEditor();
  },
);

onMounted(() => window.addEventListener('hashchange', onHashChange));
onBeforeUnmount(() => window.removeEventListener('hashchange', onHashChange));
</script>

<template>
  <section class="strategy-systems" aria-labelledby="systems-title">
    <div class="systems-heading">
      <div>
        <p class="section-label">STRATEGY &amp; SIGNAL SYSTEM</p>
        <h2 id="systems-title">策略与信号</h2>
        <p>
          策略负责怎么打，信号负责怎么从公开行为里读或表达。两者独立版本化；
          任何编辑都会生成新版本，已挂载的旧版本保持不变。
        </p>
      </div>
      <span class="systems-chip">{{ systems.length }} 个策略系统</span>
    </div>

    <div class="panel-tabs" role="tablist" aria-label="策略与信号视图" @keydown="onTabKeydown">
      <button
        id="tab-strategy"
        class="panel-tab"
        :class="{ active: activeTab === 'strategy' }"
        type="button"
        role="tab"
        data-tab="strategy"
        :aria-selected="activeTab === 'strategy'"
        aria-controls="panel-strategy"
        :tabindex="activeTab === 'strategy' ? 0 : -1"
        @click="switchTab('strategy')"
      >
        策略系统
      </button>
      <button
        id="tab-signal"
        class="panel-tab"
        :class="{ active: activeTab === 'signal' }"
        type="button"
        role="tab"
        data-tab="signal"
        :aria-selected="activeTab === 'signal'"
        aria-controls="panel-signal"
        :tabindex="activeTab === 'signal' ? 0 : -1"
        @click="switchTab('signal')"
      >
        信号系统
      </button>
    </div>

    <div v-show="activeTab === 'strategy'" id="panel-strategy" role="tabpanel" aria-labelledby="tab-strategy">
    <p v-if="error" class="systems-error" role="alert">操作失败：{{ error }}</p>
    <p v-if="message" class="systems-message" role="status">{{ message }}</p>

    <div class="systems-grid">
      <aside class="systems-list">
        <h3>系统</h3>
        <button
          v-for="system in systems"
          :key="system.id"
          class="system-row"
          :class="{ selected: system.id === selectedSystemId }"
          type="button"
          @click="selectSystem(system.id)"
        >
          <span class="system-name">{{ system.name }}</span>
          <span class="system-meta">{{ system.versions.length }} 个版本 · {{ system.id }}</span>
        </button>
      </aside>

      <div v-if="selectedSystem && selectedVersion" class="systems-detail">
        <header class="detail-head">
          <div>
            <h3>{{ selectedSystem.name }}</h3>
            <p>{{ selectedSystem.description }}</p>
          </div>
          <div class="version-picker">
            <label>
              版本
              <select v-model.number="selectedVersionNumber">
                <option
                  v-for="version in [...selectedSystem.versions].reverse()"
                  :key="version.version"
                  :value="version.version"
                >
                  v{{ version.version }} · {{ version.label }}
                </option>
              </select>
            </label>
          </div>
        </header>

        <dl class="version-facts">
          <div><dt>内核</dt><dd>{{ selectedVersion.baseImplementation }}</dd></div>
          <div><dt>来源</dt><dd>{{ selectedVersion.source.kind }}</dd></div>
          <div><dt>策略数</dt><dd>{{ selectedVersion.policies.length }}</dd></div>
          <div><dt>配置哈希</dt><dd class="mono">{{ selectedVersion.configHash.slice(0, 23) }}…</dd></div>
        </dl>
        <p class="version-description">{{ selectedVersion.description }}</p>

        <p v-if="selectedVersion.source.kind === 'TRAINED'" class="train-source">
          训练来源：种子 {{ selectedVersion.source.suiteSeed }} · {{ selectedVersion.source.deals }} 副 ·
          A {{ selectedVersion.source.systemA }} / B {{ selectedVersion.source.systemB }} ·
          采用 {{ selectedVersion.source.adoptedSystem }} 系统 ·
          ΔDeal 均值 {{ formatNumber(selectedVersion.source.deltaDealMean) }}
          <template v-if="selectedVersion.source.bootstrapLower !== undefined">
            · 95% CI [{{ formatNumber(selectedVersion.source.bootstrapLower) }},
            {{ formatNumber(selectedVersion.source.bootstrapUpper) }}]
          </template>
        </p>

        <div class="detail-actions">
          <button class="primary-button small" type="button" :disabled="busy" @click="startAdd">
            新增策略
          </button>
          <button class="ghost-button small" type="button" :disabled="busy" @click="createDerivedVersion">
            复制为新版本
          </button>
          <button
            v-if="canDeleteVersion"
            class="danger-button small"
            type="button"
            :disabled="busy"
            @click="removeVersion"
          >
            删除当前版本
          </button>
          <button
            v-if="canDeleteSystem"
            class="danger-button small"
            type="button"
            :disabled="busy"
            @click="removeSystem"
          >
            删除系统
          </button>
        </div>

        <form v-if="editorMode !== 'none'" class="policy-form" @submit.prevent="saveEditor">
          <h4>{{ editorMode === 'add' ? '新增策略' : `编辑 ${editingPolicyId}` }}</h4>
          <div class="policy-form-grid">
            <label>
              唯一 ID
              <input
                v-model="form.id"
                type="text"
                spellcheck="false"
                :disabled="editorMode === 'edit'"
                required
              >
            </label>
            <label>
              名称
              <input v-model="form.name" type="text" required>
            </label>
            <label>
              阶段
              <select v-model="form.phase" @change="changePhase">
                <option value="LIGHTING">亮牌</option>
                <option value="PLAY">出牌</option>
              </select>
            </label>
            <template v-if="form.phase === 'LIGHTING'">
              <label>
                目标牌
                <select v-model="form.card">
                  <option v-for="option in CARD_OPTIONS" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
            </template>
            <template v-else-if="form.phase === 'PLAY'">
              <label>
                偏好类型
                <select v-model="form.playKey">
                  <option v-for="option in PLAY_KEYS" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
            </template>
            <label>
              权重
              <input
                v-model.number="form.weight"
                type="number"
                :min="form.phase === 'PLAY' ? -5 : 0"
                max="5"
                step="1"
              >
            </label>
          </div>
          <label class="policy-description">
            自然语言说明
            <textarea
              v-model="form.description"
              rows="2"
              maxlength="512"
              placeholder="描述这条策略在什么局面下做什么，以及为什么。"
              required
            />
          </label>
          <label class="policy-enabled">
            <input v-model="form.enabled" type="checkbox">
            <span>启用这条策略</span>
          </label>
          <div class="form-actions">
            <button class="primary-button small" type="submit" :disabled="busy">保存并生成新版本</button>
            <button class="ghost-button small" type="button" :disabled="busy" @click="cancelEditor">
              取消
            </button>
          </div>
        </form>

        <h4 class="policies-title">策略清单</h4>
        <div class="policy-list">
          <article
            v-for="policy in selectedVersion.policies"
            :key="policyKey(policy)"
            class="policy-row"
            :class="{ disabled: !policy.enabled }"
          >
            <div class="policy-main">
              <header>
                <span class="phase-badge" :class="policy.phase.toLowerCase()">
                  {{ PHASE_LABELS[policy.phase] }}
                </span>
                <strong>{{ policy.name }}</strong>
                <code>{{ policy.id }}</code>
                <span v-if="!policy.enabled" class="disabled-badge">已停用</span>
              </header>
              <p>{{ policy.description }}</p>
              <small>{{ effectLabel(policy) }}</small>
            </div>
            <div class="policy-actions">
              <button class="mini-button" type="button" :disabled="busy" @click="startEdit(policy)">
                编辑
              </button>
              <button class="mini-button" type="button" :disabled="busy" @click="togglePolicy(policy)">
                {{ policy.enabled ? '停用' : '启用' }}
              </button>
              <button class="mini-button danger" type="button" :disabled="busy" @click="removePolicy(policy)">
                删除
              </button>
            </div>
          </article>
          <p v-if="selectedVersion.policies.length === 0" class="policies-empty">
            这个版本没有策略，挂载后会完全使用 {{ selectedVersion.baseImplementation }} 的内置行为。
          </p>
        </div>

        <section class="trust-section" aria-labelledby="trust-title">
          <div class="trust-head">
            <div>
              <h4 id="trust-title">信号信任（只引用，不编辑信号定义）</h4>
              <p>权重 0 表示只记录；权重越高，信号在候选偏好中的影响越大。</p>
            </div>
            <button class="inline-link" type="button" @click="openSignalTab">打开信号系统 →</button>
          </div>
          <div class="trust-list">
            <div v-for="row in trustRows" :key="row.signalId" class="trust-row">
              <div class="trust-name">
                <code>{{ row.signalId }}</code>
                <strong>{{ row.name }}</strong>
                <span v-if="row.weight === 0" class="trust-badge">只记录</span>
              </div>
              <div class="trust-actions">
                <label>
                  权重
                  <input
                    type="number"
                    min="0"
                    max="5"
                    step="1"
                    :value="row.weight"
                    @change="saveTrustWeight(row.signalId, $event)"
                  >
                </label>
                <button class="mini-button danger" type="button" :disabled="busy" @click="removeTrust(row.signalId)">
                  删除
                </button>
              </div>
            </div>
            <p v-if="trustRows.length === 0" class="policies-empty">
              这个版本没有信号信任项，所有信号都只记录或被忽略。
            </p>
          </div>
          <div v-if="availableTrustSignals.length > 0" class="trust-add">
            <label>
              新增信任
              <select v-model="addTrustSignalId">
                <option value="">{{ availableTrustSignals[0]?.name }}</option>
                <option v-for="template in availableTrustSignals" :key="template.id" :value="template.id">
                  {{ template.id }} · {{ template.name }}
                </option>
              </select>
            </label>
            <button class="ghost-button small" type="button" :disabled="busy" @click="addTrust">
              新增
            </button>
          </div>
        </section>

        <VersionTimeline
          v-model="selectedVersionNumber"
          :entries="timelineEntries"
          :current-version="latestStrategyVersion(selectedSystem).version"
          :locked-version="1"
          @update:model-value="selectVersion"
        />
      </div>
    </div>
    </div>

    <div v-show="activeTab === 'signal'" id="panel-signal" role="tabpanel" aria-labelledby="tab-signal">
      <SignalSystemsPanel @open-strategy="switchTab('strategy')" />
    </div>
  </section>
</template>

<style scoped>
.strategy-systems {
  margin-top: 26px;
  padding: 24px 26px;
  border: 1px solid #d9e2d11f;
  border-radius: 18px;
  background: #ffffff;
  box-shadow: 0 12px 32px #173d2a12;
}

.systems-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 16px;
}

.systems-heading h2 {
  margin: 0 0 6px;
  color: #143b2a;
}

.systems-heading p {
  margin: 0;
  max-width: 780px;
  color: #53665b;
  line-height: 1.6;
}

.systems-chip {
  flex: none;
  padding: 5px 11px;
  border-radius: 999px;
  background: #e7f0e9;
  color: #22563a;
  font-size: 12px;
  font-weight: 700;
}

.systems-error,
.systems-message {
  margin: 0 0 12px;
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 13px;
}

.systems-error {
  background: #fdecec;
  color: #8b2525;
}

.systems-message {
  background: #e7f3ea;
  color: #1f5b37;
}

.systems-grid {
  display: grid;
  grid-template-columns: minmax(210px, 280px) minmax(0, 1fr);
  gap: 18px;
}

.systems-list h3 {
  margin: 0 0 8px;
  color: #2d4939;
  font-size: 14px;
}

.system-row {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  margin-bottom: 7px;
  padding: 10px 12px;
  border: 1px solid #dbe4d9;
  border-radius: 11px;
  background: #f9fbf8;
  text-align: left;
  cursor: pointer;
}

.system-row.selected {
  border-color: #3d7a53;
  background: #edf5ee;
  box-shadow: inset 3px 0 0 #3d7a53;
}

.system-name {
  color: #173d2a;
  font-weight: 700;
}

.system-meta {
  color: #6c7c71;
  font-size: 11px;
}

.systems-detail {
  min-width: 0;
  padding: 16px 18px;
  border: 1px solid #e1e8df;
  border-radius: 14px;
  background: #fbfcfa;
}

.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.detail-head h3 {
  margin: 0 0 4px;
  color: #173d2a;
}

.detail-head p {
  margin: 0;
  color: #5c6d62;
  font-size: 13px;
}

.version-picker label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: #52655a;
  font-size: 12px;
  font-weight: 700;
}

.version-picker select,
.policy-form input,
.policy-form select,
.policy-form textarea {
  padding: 7px 9px;
  border: 1px solid #cbd8cc;
  border-radius: 8px;
  background: #fff;
  color: #1f3a2a;
  font: inherit;
}

.version-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
  margin: 14px 0 8px;
}

.version-facts div {
  padding: 8px 10px;
  border-radius: 9px;
  background: #eef4ee;
}

.version-facts dt {
  color: #67786c;
  font-size: 11px;
}

.version-facts dd {
  margin: 3px 0 0;
  color: #1f3a2a;
  font-size: 13px;
  font-weight: 700;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px !important;
  word-break: break-all;
}

.version-description {
  margin: 8px 0;
  color: #4c6054;
  font-size: 13px;
}

.train-source {
  margin: 8px 0;
  padding: 8px 10px;
  border-left: 3px solid #3d7a53;
  background: #f1f7f2;
  color: #355343;
  font-size: 12px;
  line-height: 1.6;
}

.detail-actions,
.form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
}

.small {
  padding: 6px 11px;
  font-size: 12px;
}

.policy-form {
  margin: 12px 0 16px;
  padding: 14px;
  border: 1px solid #d6e1d5;
  border-radius: 12px;
  background: #f6faf5;
}

.policy-form h4 {
  margin: 0 0 10px;
  color: #23503a;
}

.policy-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 9px;
}

.policy-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: #52655a;
  font-size: 12px;
  font-weight: 700;
}

.policy-description {
  margin-top: 10px;
}

.policy-description textarea {
  resize: vertical;
  font-weight: 400;
}

.policy-enabled {
  flex-direction: row !important;
  align-items: center;
  gap: 6px !important;
  margin-top: 8px;
  font-weight: 400 !important;
}

.policies-title {
  margin: 16px 0 8px;
  color: #2d4939;
  font-size: 14px;
}

.policy-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.policy-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid #e0e7de;
  border-radius: 11px;
  background: #fff;
}

.policy-row.disabled {
  opacity: 0.62;
  background: #f7f8f6;
}

.policy-main {
  min-width: 0;
}

.policy-main header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
  margin-bottom: 4px;
}

.policy-main header strong {
  color: #1f3a2a;
}

.policy-main code {
  color: #7a8b7f;
  font-size: 11px;
}

.policy-main p {
  margin: 0 0 3px;
  color: #4c6054;
  font-size: 13px;
  line-height: 1.55;
}

.policy-main small {
  color: #6d7f73;
  font-size: 11px;
}

.phase-badge,
.disabled-badge {
  padding: 2px 7px;
  border-radius: 999px;
  background: #e7efe8;
  color: #2d5b3e;
  font-size: 10px;
  font-weight: 800;
}

.phase-badge.play {
  background: #e8eef8;
  color: #2c4d7d;
}

.phase-badge.signal {
  background: #f5eddf;
  color: #7a5717;
}

.disabled-badge {
  background: #f2e7e7;
  color: #8b3d3d;
}

.policy-actions {
  display: flex;
  flex: none;
  gap: 5px;
}

.mini-button.danger {
  color: #9b2c2c;
  border-color: #e4c4c4;
}

.policies-empty {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  background: #f4f7f3;
  color: #66776b;
  font-size: 13px;
}

.panel-tabs {
  display: flex;
  gap: 6px;
  margin: 0 0 16px;
  padding: 4px;
  border-radius: 12px;
  background: #eef3ec;
  width: fit-content;
}

.panel-tab {
  padding: 8px 16px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: #4f6255;
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}

.panel-tab.active {
  background: #ffffff;
  color: #1f5b37;
  box-shadow: 0 1px 4px #173d2a1f;
}

.panel-tab:focus-visible {
  outline: 2px solid #3d7a53;
  outline-offset: 2px;
}

.trust-section {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px dashed #dbe4d9;
}

.trust-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.trust-head h4 {
  margin: 0 0 4px;
  color: #2d4939;
  font-size: 14px;
}

.trust-head p {
  margin: 0;
  color: #6c7c71;
  font-size: 12px;
}

.inline-link {
  flex: none;
  border: 0;
  background: transparent;
  color: #2f6a47;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.trust-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}

.trust-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 11px;
  border: 1px solid #e1e8df;
  border-radius: 10px;
  background: #fbfcfa;
}

.trust-name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.trust-name code {
  padding: 1px 5px;
  border-radius: 5px;
  background: #eef4ee;
  color: #2f5a42;
  font-size: 11px;
}

.trust-name strong {
  color: #2a4433;
  font-size: 13px;
}

.trust-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: #eef0ea;
  color: #61705f;
  font-size: 10px;
}

.trust-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.trust-actions label,
.trust-add label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #52655a;
  font-size: 12px;
}

.trust-actions input {
  width: 64px;
  padding: 4px 6px;
  border: 1px solid #cbd8cc;
  border-radius: 7px;
  font: inherit;
}

.trust-add {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.trust-add select {
  padding: 6px 8px;
  border: 1px solid #cbd8cc;
  border-radius: 8px;
  background: #fff;
  font: inherit;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

@media (max-width: 860px) {
  .systems-grid {
    grid-template-columns: 1fr;
  }

  .policy-row {
    flex-direction: column;
  }

  .trust-row,
  .trust-head {
    flex-direction: column;
    align-items: flex-start;
  }
}

@media (max-width: 560px) {
  .strategy-systems {
    padding: 18px 14px;
  }

  .panel-tabs {
    width: 100%;
  }

  .panel-tab {
    flex: 1;
  }

  .trust-add {
    flex-wrap: wrap;
  }
}
</style>
