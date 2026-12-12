<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  ORIGINAL_SIGNAL_SYSTEM_ID,
  latestSignalVersion,
  type SignalDefinitionDraft,
  type SignalDirection,
  type SignalSystem,
  type SignalSystemVersion,
} from '@card-platform/pig-strategy';
import {
  getSignalSystemStore,
  listSignalSystems,
  persistSignalSystems,
  registeredSignalTemplates,
  signalDraftOf,
  signalSystemsRevision,
} from '../signalSystems';
import { listStrategySystems } from '../strategySystems';
import VersionTimeline from './VersionTimeline.vue';

const emit = defineEmits<{ 'open-strategy': [] }>();

type EditorMode = 'none' | 'add' | 'edit';

interface SignalForm {
  id: string;
  name: string;
  description: string;
  implementationId: string;
  direction: SignalDirection;
  publicBasis: string;
  defaultConfidence: number;
  revokeCondition: string;
  expiresInTricks: number;
  enabled: boolean;
}

const selectedSystemId = ref(ORIGINAL_SIGNAL_SYSTEM_ID);
const selectedVersionNumber = ref<number | null>(null);
const editorMode = ref<EditorMode>('none');
const editingSignalId = ref('');
const busy = ref(false);
const message = ref('');
const error = ref('');
const form = ref<SignalForm>(emptyForm(registeredSignalTemplates()[0]!));
const addTemplateId = ref('');
const parameterScale = ref(1);
const parameterExpiry = ref(2);

const systems = computed(() => {
  void signalSystemsRevision.value;
  return listSignalSystems();
});
const selectedSystem = computed<SignalSystem | null>(
  () => systems.value.find((system) => system.id === selectedSystemId.value) ?? null,
);
const selectedVersion = computed<SignalSystemVersion | null>(() => {
  const system = selectedSystem.value;
  if (!system) return null;
  return (
    system.versions.find((version) => version.version === selectedVersionNumber.value) ??
    latestSignalVersion(system)
  );
});
const canDeleteSystem = computed(
  () => selectedSystem.value !== null && selectedSystem.value.id !== ORIGINAL_SIGNAL_SYSTEM_ID,
);
const canDeleteVersion = computed(() => (selectedVersion.value?.version ?? 0) > 1);
const availableTemplates = computed(() => {
  const used = new Set(selectedVersion.value?.signals.map((signal) => signal.id) ?? []);
  return registeredSignalTemplates().filter((template) => !used.has(template.id));
});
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
const hintModeLabel = computed(() =>
  selectedVersion.value?.hintMode === 'PUBLIC_HINTS' ? '影响选牌' : '只记录',
);

function emptyForm(template: SignalDefinitionDraft): SignalForm {
  return {
    id: template.id,
    name: template.name,
    description: template.description,
    implementationId: template.implementationId,
    direction: template.direction,
    publicBasis: template.publicBasis,
    defaultConfidence: template.defaultConfidence,
    revokeCondition: template.revokeCondition,
    expiresInTricks: template.expiresInTricks ?? 2,
    enabled: template.enabled ?? true,
  };
}

function clearFeedback(): void {
  error.value = '';
  message.value = '';
}

function report(value: unknown): void {
  error.value = value instanceof Error ? value.message : String(value);
}

function selectSystem(id: string): void {
  selectedSystemId.value = id;
  const system = getSignalSystemStore().get(id);
  selectedVersionNumber.value = system ? latestSignalVersion(system).version : null;
  editorMode.value = 'none';
  clearFeedback();
}

function syncParameters(): void {
  parameterScale.value = selectedVersion.value?.parameters.confidenceScale ?? 1;
  parameterExpiry.value = selectedVersion.value?.parameters.expiryTricks ?? 2;
}

function startAdd(): void {
  const template = availableTemplates.value[0];
  if (!template) return;
  clearFeedback();
  editorMode.value = 'add';
  editingSignalId.value = '';
  addTemplateId.value = template.id;
  form.value = emptyForm(template);
}

function changeTemplate(): void {
  const template = registeredSignalTemplates().find((item) => item.id === addTemplateId.value);
  if (template) form.value = emptyForm(template);
}

function startEdit(signal: SignalSystemVersion['signals'][number]): void {
  clearFeedback();
  editorMode.value = 'edit';
  editingSignalId.value = signal.id;
  form.value = {
    id: signal.id,
    name: signal.name,
    description: signal.description,
    implementationId: signal.implementationId,
    direction: signal.direction,
    publicBasis: signal.publicBasis,
    defaultConfidence: signal.defaultConfidence,
    revokeCondition: signal.revokeCondition,
    expiresInTricks: signal.expiresInTricks ?? 2,
    enabled: signal.enabled,
  };
}

function cancelEditor(): void {
  editorMode.value = 'none';
  editingSignalId.value = '';
}

function draftFromForm(): SignalDefinitionDraft {
  return {
    id: form.value.id,
    name: form.value.name,
    description: form.value.description,
    implementationId: form.value.implementationId,
    direction: form.value.direction,
    publicBasis: form.value.publicBasis,
    defaultConfidence: form.value.defaultConfidence,
    confidenceParams: {},
    revokeCondition: form.value.revokeCondition,
    expiresInTricks: form.value.expiresInTricks,
    enabled: form.value.enabled,
  };
}

function saveEditor(): void {
  const version = selectedVersion.value;
  if (!version) return;
  clearFeedback();
  busy.value = true;
  try {
    if (editorMode.value === 'add') {
      const next = getSignalSystemStore().addSignal(
        selectedSystemId.value,
        version.version,
        draftFromForm(),
      );
      persistSignalSystems();
      selectedVersionNumber.value = latestSignalVersion(next).version;
      message.value = `已新增信号 ${form.value.id}，并生成 v${selectedVersionNumber.value}。`;
    } else {
      const next = getSignalSystemStore().updateSignal(
        selectedSystemId.value,
        version.version,
        editingSignalId.value,
        {
          name: form.value.name,
          description: form.value.description,
          direction: form.value.direction,
          publicBasis: form.value.publicBasis,
          defaultConfidence: form.value.defaultConfidence,
          revokeCondition: form.value.revokeCondition,
          expiresInTricks: form.value.expiresInTricks,
          enabled: form.value.enabled,
        },
      );
      persistSignalSystems();
      selectedVersionNumber.value = latestSignalVersion(next).version;
      message.value = `已保存信号 ${editingSignalId.value}，并生成 v${selectedVersionNumber.value}。`;
    }
    editorMode.value = 'none';
    editingSignalId.value = '';
  } catch (value) {
    report(value);
  } finally {
    busy.value = false;
  }
}

function toggleSignal(signal: SignalSystemVersion['signals'][number]): void {
  const version = selectedVersion.value;
  if (!version) return;
  clearFeedback();
  try {
    const next = getSignalSystemStore().updateSignal(
      selectedSystemId.value,
      version.version,
      signal.id,
      { enabled: !signal.enabled },
    );
    persistSignalSystems();
    selectedVersionNumber.value = latestSignalVersion(next).version;
    message.value = `信号 ${signal.id} 已${signal.enabled ? '停用' : '启用'}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function referenceCount(signalId: string): number {
  let count = 0;
  for (const system of listStrategySystems()) {
    for (const version of system.versions) {
      if (version.signalTrust.some((binding) => binding.signalId === signalId)) count += 1;
    }
  }
  return count;
}

function removeSignal(signal: SignalSystemVersion['signals'][number]): void {
  const version = selectedVersion.value;
  if (!version) return;
  const refs = referenceCount(signal.id);
  const suffix = refs > 0
    ? `\n\n${signal.id} 仍被 ${refs} 个策略版本引用；删除后这些引用将在挂载时被忽略。`
    : '';
  if (!window.confirm(`删除信号 ${signal.id}「${signal.name}」？将生成新版本。${suffix}`)) return;
  clearFeedback();
  try {
    const next = getSignalSystemStore().deleteSignal(
      selectedSystemId.value,
      version.version,
      signal.id,
    );
    persistSignalSystems();
    selectedVersionNumber.value = latestSignalVersion(next).version;
    message.value = `已删除信号 ${signal.id}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function derivedSource(version: SignalSystemVersion) {
  return {
    ...version.source,
    kind: version.source.kind === 'ORIGINAL' ? ('MANUAL' as const) : version.source.kind,
    derivedFromVersion: version.version,
  };
}

function switchHintMode(): void {
  const version = selectedVersion.value;
  if (!version) return;
  const nextMode = version.hintMode === 'NONE' ? 'PUBLIC_HINTS' : 'NONE';
  const prompt = nextMode === 'PUBLIC_HINTS'
    ? '切换为「影响选牌」后，策略中的信号信任权重才会生效。是否继续？'
    : '切换为「只记录」后，所有信号只写日志、不改变选牌。是否继续？';
  if (!window.confirm(prompt)) return;
  clearFeedback();
  try {
    const next = getSignalSystemStore().appendVersion(selectedSystemId.value, {
      label: `${version.label} · ${nextMode === 'PUBLIC_HINTS' ? '启用提示' : '仅记录'}`,
      description: version.description,
      hintMode: nextMode,
      signals: version.signals.map(signalDraftOf),
      parameters: version.parameters,
      source: derivedSource(version),
    });
    persistSignalSystems();
    selectedVersionNumber.value = latestSignalVersion(next).version;
    message.value = `已切换为${nextMode === 'PUBLIC_HINTS' ? '影响选牌' : '只记录'}，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function saveParameters(): void {
  const version = selectedVersion.value;
  if (!version) return;
  clearFeedback();
  try {
    const next = getSignalSystemStore().appendVersion(selectedSystemId.value, {
      label: `${version.label} · 参数调整`,
      description: version.description,
      hintMode: version.hintMode,
      signals: version.signals.map(signalDraftOf),
      parameters: {
        ...version.parameters,
        confidenceScale: parameterScale.value,
        expiryTricks: parameterExpiry.value,
      },
      source: derivedSource(version),
    });
    persistSignalSystems();
    selectedVersionNumber.value = latestSignalVersion(next).version;
    message.value = `已保存共享参数，并生成 v${selectedVersionNumber.value}。`;
  } catch (value) {
    report(value);
  }
}

function copyVersion(): void {
  const version = selectedVersion.value;
  if (!version) return;
  clearFeedback();
  try {
    const next = getSignalSystemStore().appendVersion(selectedSystemId.value, {
      label: `${version.label} · 复制`,
      description: version.description,
      hintMode: version.hintMode,
      signals: version.signals.map(signalDraftOf),
      parameters: version.parameters,
      source: derivedSource(version),
    });
    persistSignalSystems();
    selectedVersionNumber.value = latestSignalVersion(next).version;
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
    const next = getSignalSystemStore().deleteVersion(system.id, version.version);
    persistSignalSystems();
    selectedVersionNumber.value = latestSignalVersion(next).version;
    message.value = `已删除 v${version.version}。`;
  } catch (value) {
    report(value);
  }
}

function removeSystem(): void {
  const system = selectedSystem.value;
  if (!system) return;
  if (!window.confirm(`删除信号系统「${system.name}」及其全部版本？已挂载的对局不受影响。`)) return;
  clearFeedback();
  try {
    getSignalSystemStore().delete(system.id);
    persistSignalSystems();
    selectedSystemId.value = ORIGINAL_SIGNAL_SYSTEM_ID;
    selectedVersionNumber.value = latestSignalVersion(
      getSignalSystemStore().require(ORIGINAL_SIGNAL_SYSTEM_ID),
    ).version;
    message.value = `已删除 ${system.name}。`;
  } catch (value) {
    report(value);
  }
}

function formatConfidence(value: number): string {
  return value.toFixed(2);
}

watch(
  () => selectedVersionNumber.value,
  () => {
    if (editorMode.value !== 'none') cancelEditor();
    syncParameters();
  },
  { immediate: true },
);

watch(
  () => selectedSystemId.value,
  () => {
    if (editorMode.value !== 'none') cancelEditor();
    syncParameters();
  },
);
</script>

<template>
  <div class="signal-systems">
    <p v-if="error" class="systems-error" role="alert">操作失败：{{ error }}</p>
    <p v-if="message" class="systems-message" role="status">{{ message }}</p>

    <div class="systems-grid">
      <aside class="systems-list">
        <div class="list-head">
          <h3>信号系统</h3>
          <button class="inline-link" type="button" @click="emit('open-strategy')">信号信任 →</button>
        </div>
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
          <div><dt>hintMode</dt><dd>{{ hintModeLabel }}</dd></div>
          <div><dt>信号数</dt><dd>{{ selectedVersion.signals.length }}</dd></div>
          <div><dt>参数数</dt><dd>{{ Object.keys(selectedVersion.parameters).length }}</dd></div>
          <div><dt>配置哈希</dt><dd class="mono" :title="selectedVersion.configHash">{{ selectedVersion.configHash.slice(0, 20) }}…</dd></div>
        </dl>
        <p class="version-description">{{ selectedVersion.description }}</p>

        <div class="detail-actions">
          <button class="ghost-button small" type="button" :disabled="busy" @click="switchHintMode">
            切换为{{ selectedVersion.hintMode === 'NONE' ? '影响选牌' : '只记录' }}
          </button>
          <button class="primary-button small" type="button" :disabled="busy || availableTemplates.length === 0" @click="startAdd">
            新增信号
          </button>
          <button class="ghost-button small" type="button" :disabled="busy" @click="copyVersion">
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

        <form v-if="editorMode !== 'none'" class="signal-form" @submit.prevent="saveEditor">
          <h4>{{ editorMode === 'add' ? '新增信号（只能从注册表选择）' : `编辑 ${editingSignalId}` }}</h4>
          <div class="signal-form-grid">
            <label v-if="editorMode === 'add'">
              已注册信号
              <select v-model="addTemplateId" @change="changeTemplate">
                <option v-for="template in availableTemplates" :key="template.id" :value="template.id">
                  {{ template.id }} · {{ template.name }}
                </option>
              </select>
            </label>
            <label>
              唯一 ID
              <input v-model="form.id" type="text" spellcheck="false" disabled>
            </label>
            <label>
              名称
              <input v-model="form.name" type="text" required>
            </label>
            <label>
              方向
              <select v-model="form.direction">
                <option value="SEND">发送</option>
                <option value="READ">读取</option>
                <option value="BOTH">双向</option>
              </select>
            </label>
            <label>
              实现键
              <input v-model="form.implementationId" type="text" spellcheck="false" disabled>
            </label>
            <label>
              默认置信度
              <input v-model.number="form.defaultConfidence" type="number" min="0" max="1" step="0.01" required>
            </label>
            <label>
              有效期（墩）
              <input v-model.number="form.expiresInTricks" type="number" min="1" max="99" step="1" required>
            </label>
          </div>
          <label class="signal-text">
            自然语言说明
            <textarea v-model="form.description" rows="2" maxlength="512" required />
          </label>
          <label class="signal-text">
            公开依据（必填）
            <textarea v-model="form.publicBasis" rows="2" maxlength="512" required />
          </label>
          <label class="signal-text">
            撤销条件（必填）
            <textarea v-model="form.revokeCondition" rows="2" maxlength="512" required />
          </label>
          <label class="signal-enabled">
            <input v-model="form.enabled" type="checkbox">
            <span>启用这条信号</span>
          </label>
          <div class="form-actions">
            <button class="primary-button small" type="submit" :disabled="busy">保存并生成新版本</button>
            <button class="ghost-button small" type="button" :disabled="busy" @click="cancelEditor">
              取消
            </button>
          </div>
        </form>

        <h4 class="signals-title">信号目录</h4>
        <div class="signal-list">
          <article
            v-for="signal in selectedVersion.signals"
            :key="signal.id"
            class="signal-card"
            :class="{ disabled: !signal.enabled }"
          >
            <header>
              <span class="signal-id">{{ signal.id }}</span>
              <strong>{{ signal.name }}</strong>
              <span v-if="!signal.enabled" class="disabled-badge">已停用</span>
              <span class="signal-direction">{{ signal.direction }}</span>
            </header>
            <p>{{ signal.description }}</p>
            <dl>
              <div><dt>实现</dt><dd class="mono">{{ signal.implementationId }}</dd></div>
              <div><dt>公开依据</dt><dd>{{ signal.publicBasis }}</dd></div>
              <div><dt>默认置信度</dt><dd>{{ formatConfidence(signal.defaultConfidence) }}</dd></div>
              <div><dt>有效期</dt><dd>{{ signal.expiresInTricks ?? '—' }} 墩</dd></div>
              <div><dt>撤销</dt><dd>{{ signal.revokeCondition }}</dd></div>
            </dl>
            <div class="signal-actions">
              <button class="mini-button" type="button" :disabled="busy" @click="startEdit(signal)">编辑参数</button>
              <button class="mini-button" type="button" :disabled="busy" @click="toggleSignal(signal)">
                {{ signal.enabled ? '停用' : '启用' }}
              </button>
              <button class="mini-button danger" type="button" :disabled="busy" @click="removeSignal(signal)">
                删除
              </button>
            </div>
          </article>
          <p v-if="selectedVersion.signals.length === 0" class="signals-empty">
            这个版本没有信号；挂载后不会产生日志，也不会影响选牌。
          </p>
        </div>

        <section class="parameters" aria-labelledby="parameters-title">
          <h4 id="parameters-title">共享参数</h4>
          <div class="parameter-grid">
            <label>
              confidenceScale
              <input v-model.number="parameterScale" type="number" step="0.01">
            </label>
            <label>
              expiryTricks
              <input v-model.number="parameterExpiry" type="number" min="1" max="99" step="1">
            </label>
            <button class="ghost-button small" type="button" :disabled="busy" @click="saveParameters">
              保存参数并生成新版本
            </button>
          </div>
        </section>

        <VersionTimeline
          v-model="selectedVersionNumber"
          :entries="timelineEntries"
          :current-version="latestSignalVersion(selectedSystem).version"
          :locked-version="1"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.signal-systems {
  min-width: 0;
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
  margin: 0;
  color: #2d4939;
  font-size: 14px;
}

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.inline-link {
  border: 0;
  background: transparent;
  color: #2f6a47;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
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
.signal-form input,
.signal-form select,
.signal-form textarea,
.parameter-grid input {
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
  color: #24402f;
  font-weight: 700;
  font-size: 12px;
}

.version-description {
  margin: 0 0 12px;
  color: #5c6d62;
  font-size: 12px;
}

.detail-actions,
.form-actions,
.signal-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.signal-form {
  margin: 14px 0;
  padding: 14px;
  border: 1px solid #dbe4d9;
  border-radius: 12px;
  background: #ffffff;
}

.signal-form h4 {
  margin: 0 0 10px;
  color: #2d4939;
  font-size: 14px;
}

.signal-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 9px;
}

.signal-form-grid label,
.signal-text,
.signal-enabled,
.parameter-grid label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: #52655a;
  font-size: 12px;
  font-weight: 700;
}

.signal-text {
  margin-top: 9px;
}

.signal-enabled {
  flex-direction: row;
  align-items: center;
  margin-top: 10px;
}

.signals-title {
  margin: 18px 0 8px;
  color: #2d4939;
  font-size: 14px;
}

.signal-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.signal-card {
  padding: 12px 14px;
  border: 1px solid #e1e8df;
  border-radius: 12px;
  background: #ffffff;
}

.signal-card.disabled {
  opacity: 0.62;
}

.signal-card header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.signal-id {
  padding: 2px 7px;
  border-radius: 999px;
  background: #e8eef8;
  color: #2c4d7d;
  font-size: 10px;
  font-weight: 800;
}

.signal-card header strong {
  color: #24402f;
}

.signal-direction {
  margin-left: auto;
  color: #6c7c71;
  font-size: 11px;
}

.signal-card p {
  margin: 8px 0;
  color: #5c6d62;
  font-size: 12px;
  line-height: 1.55;
}

.signal-card dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 7px;
  margin: 0 0 10px;
}

.signal-card dl div {
  padding: 7px 9px;
  border-radius: 8px;
  background: #f5f8f4;
}

.signal-card dt {
  color: #6c7c71;
  font-size: 10px;
}

.signal-card dd {
  margin: 2px 0 0;
  color: #2f4a3a;
  font-size: 11px;
}

.disabled-badge {
  padding: 2px 7px;
  border-radius: 999px;
  background: #f2e7e7;
  color: #8b3d3d;
  font-size: 10px;
  font-weight: 800;
}

.signals-empty {
  margin: 0;
  padding: 12px;
  border-radius: 10px;
  background: #f4f7f3;
  color: #66776b;
  font-size: 13px;
}

.parameters {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px dashed #dbe4d9;
}

.parameters h4 {
  margin: 0 0 10px;
  color: #2d4939;
  font-size: 14px;
}

.parameter-grid {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 9px;
}

.mini-button.danger {
  color: #9b2c2c;
  border-color: #e4c4c4;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

@media (max-width: 860px) {
  .systems-grid {
    grid-template-columns: 1fr;
  }

  .systems-list {
    display: flex;
    gap: 7px;
    overflow-x: auto;
    padding-bottom: 2px;
  }

  .list-head {
    flex: none;
    flex-direction: column;
    justify-content: flex-start;
    margin: 0;
  }

  .system-row {
    flex: none;
    width: 210px;
    margin: 0;
  }
}

@media (max-width: 560px) {
  .systems-detail {
    padding: 12px;
  }

  .detail-head {
    flex-direction: column;
  }

  .signal-card header {
    align-items: flex-start;
  }

  .signal-direction {
    margin-left: 0;
  }
}
</style>
