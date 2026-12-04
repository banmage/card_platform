<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import {
  StrategyRegistry,
  inspectExecutionCapability,
  readPackageFromZipBytes,
  writePackageToZipBytes,
  type InstallRecord,
  type LoadedPackage,
  type ProfileRevision,
  type ResolvedStrategy,
} from '@card-platform/strategy-runtime';
import {
  downloadBytes,
  downloadText,
  getStrategyRegistry,
  packageLabel,
} from '../strategyBrowser';

const emit = defineEmits<{
  (event: 'update:binding', value: ResolvedStrategy | null): void;
}>();

const registry = shallowRef<StrategyRegistry | null>(null);
const installs = shallowRef<InstallRecord[]>([]);
const profiles = shallowRef<ProfileRevision[]>([]);
const selectedPackageKey = ref('');
const selectedProfileKey = ref('');
const draftProfileId = ref('my-profile');
const draftPreset = ref('');
const draftParameters = ref<Record<string, number>>({});
const binding = shallowRef<ResolvedStrategy | null>(null);
const busy = ref(false);
const error = ref('');
const message = ref('');
const loading = ref(true);

const selectedRecord = computed(
  () => installs.value.find((record) => packageLabel(record) === selectedPackageKey.value) ?? null,
);
const selectedPkg = computed<LoadedPackage | null>(() => {
  const current = registry.value;
  const record = selectedRecord.value;
  if (!current || !record) return null;
  try {
    return current.getPackage(record.checksum);
  } catch {
    return null;
  }
});
const selectedCapability = computed(() =>
  selectedPkg.value ? inspectExecutionCapability(selectedPkg.value) : null,
);
const selectedProfiles = computed(() =>
  selectedRecord.value
    ? profiles.value.filter(
        (profile) =>
          profile.packageRef.packageId === selectedRecord.value?.packageId &&
          profile.packageRef.version === selectedRecord.value?.version,
      )
    : [],
);
const parameterSpecs = computed(() =>
  selectedPkg.value
    ? Object.entries(selectedPkg.value.paramsSchema.properties).map(([name, spec]) => ({
        name,
        label: spec['x-label'] ?? name,
        minimum: spec.minimum ?? 0,
        maximum: spec.maximum ?? 5,
        default: spec.default,
      }))
    : [],
);
const canEnable = computed(
  () =>
    selectedRecord.value !== null &&
    (selectedRecord.value.state === 'VALIDATED' || selectedRecord.value.state === 'DISABLED') &&
    selectedCapability.value?.executable === true,
);
const canDisable = computed(() => selectedRecord.value?.state === 'ENABLED');
const canUninstall = computed(
  () =>
    selectedRecord.value !== null &&
    selectedRecord.value.role !== 'FALLBACK_BASELINE' &&
    selectedRecord.value.state !== 'RETIRED' &&
    selectedRecord.value.state !== 'PURGED',
);
const canPurge = computed(
  () =>
    selectedRecord.value !== null &&
    selectedRecord.value.role !== 'FALLBACK_BASELINE' &&
    (selectedRecord.value.state === 'RETIRED' ||
      selectedRecord.value.state === 'VALIDATION_FAILED'),
);
const canBind = computed(
  () => selectedRecord.value?.state === 'ENABLED' && selectedCapability.value?.executable === true,
);

function reportError(value: unknown): void {
  error.value = value instanceof Error ? value.message : String(value);
}

function clearFeedback(): void {
  error.value = '';
  message.value = '';
}

async function refresh(): Promise<void> {
  const current = registry.value;
  if (!current) return;
  installs.value = current.list();
  profiles.value = current.listProfiles();
  if (!installs.value.some((record) => packageLabel(record) === selectedPackageKey.value)) {
    const preferred =
      installs.value.find((record) => record.role === 'DEFAULT' && record.state === 'ENABLED') ??
      installs.value[0];
    selectedPackageKey.value = preferred ? packageLabel(preferred) : '';
  }
  if (
    selectedProfileKey.value &&
    !profiles.value.some(
      (profile) => `${profile.profileId}@${profile.revision}` === selectedProfileKey.value,
    )
  ) {
    selectedProfileKey.value = '';
  }
}

function fillDraft(presetName = ''): void {
  const pkg = selectedPkg.value;
  if (!pkg) {
    draftParameters.value = {};
    return;
  }
  const values: Record<string, number> = {};
  for (const [name, spec] of Object.entries(pkg.paramsSchema.properties)) {
    values[name] = spec.default;
  }
  if (presetName && pkg.presets[presetName]) {
    Object.assign(values, pkg.presets[presetName]);
  }
  draftParameters.value = values;
}

watch(selectedPackageKey, () => {
  selectedProfileKey.value = '';
  draftPreset.value = '';
  const packageId = selectedRecord.value?.packageId.replace(/[^A-Za-z0-9._-]/g, '-') ?? 'profile';
  draftProfileId.value = `${packageId}-custom`.slice(0, 64);
  fillDraft();
});

watch(draftPreset, (value) => fillDraft(value));

onMounted(async () => {
  try {
    registry.value = await getStrategyRegistry();
    await refresh();
  } catch (value) {
    reportError(value);
  } finally {
    loading.value = false;
  }
});

async function run(action: () => Promise<void>): Promise<void> {
  clearFeedback();
  busy.value = true;
  try {
    await action();
    await refresh();
  } catch (value) {
    reportError(value);
  } finally {
    busy.value = false;
  }
}

async function validateSelected(): Promise<void> {
  const record = selectedRecord.value;
  if (!record || !registry.value) return;
  await run(async () => {
    await registry.value?.validate(record.packageId, record.version);
    message.value = `${packageLabel(record)} 校验通过；执行能力${selectedCapability.value?.executable ? '满足' : '不满足'}本期参数白名单。`;
  });
}

async function enableSelected(): Promise<void> {
  const record = selectedRecord.value;
  if (!record || !registry.value) return;
  await run(async () => {
    await registry.value?.enable(record.packageId, record.version);
    message.value = `${packageLabel(record)} 已启用，执行模型：参数化基线适配器。`;
  });
}

async function disableSelected(): Promise<void> {
  const record = selectedRecord.value;
  if (!record || !registry.value) return;
  await run(async () => {
    await registry.value?.disable(record.packageId, record.version);
    message.value = `${packageLabel(record)} 已停用；进行中的对局仍使用已冻结绑定。`;
  });
}

async function uninstallSelected(): Promise<void> {
  const record = selectedRecord.value;
  if (!record || !registry.value) return;
  await run(async () => {
    await registry.value?.uninstall(record.packageId, record.version);
    message.value = `${packageLabel(record)} 已卸载；内容保留到租约和引用释放后再清理。`;
  });
}

async function purgeSelected(): Promise<void> {
  const record = selectedRecord.value;
  if (!record || !registry.value) return;
  await run(async () => {
    await registry.value?.purge(record.packageId, record.version);
    message.value = `${packageLabel(record)} 内容已清理。`;
  });
}

async function importPackage(event: Event): Promise<void> {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  if (!file || !registry.value) return;
  await run(async () => {
    const pkg = readPackageFromZipBytes(new Uint8Array(await file.arrayBuffer()));
    const record = await registry.value?.install(pkg);
    if (record) selectedPackageKey.value = packageLabel(record);
    message.value = `已导入 ${pkg.manifest.packageId}@${pkg.manifest.version}；导入不会自动启用。`;
  });
  input.value = '';
}

async function importProfile(event: Event): Promise<void> {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  const file = input.files?.[0];
  if (!file || !registry.value) return;
  await run(async () => {
    const profile = registry.value?.importProfile(await file.text());
    if (profile) {
      selectedProfileKey.value = `${profile.profileId}@${profile.revision}`;
      message.value = `已导入 Profile ${profile.profileId}@${profile.revision}，paramsHash 校验通过。`;
    }
  });
  input.value = '';
}

async function createProfile(): Promise<void> {
  const record = selectedRecord.value;
  if (!record || !registry.value) return;
  await run(async () => {
    const profile = registry.value?.createProfile(record.packageId, record.version, {
      profileId: draftProfileId.value,
      parameters: { ...draftParameters.value },
    });
    if (profile) {
      selectedProfileKey.value = `${profile.profileId}@${profile.revision}`;
      message.value = `已创建 ${profile.profileId}@${profile.revision}，paramsHash ${profile.paramsHash.slice(0, 19)}…`;
    }
  });
}

function exportPackage(): void {
  const pkg = selectedPkg.value;
  if (!pkg) return;
  downloadBytes(
    writePackageToZipBytes(pkg),
    `${pkg.manifest.packageId}-${pkg.manifest.version}.gzpkg`,
    'application/zip',
  );
  message.value = `已导出 ${pkg.manifest.packageId}@${pkg.manifest.version}。`;
}

function exportProfile(): void {
  if (!registry.value || !selectedProfileKey.value) return;
  const [profileId, revision] = selectedProfileKey.value.split('@');
  if (!profileId || !revision) return;
  downloadText(
    registry.value.exportProfile(profileId, Number(revision)),
    `${profileId}-${revision}.profile.json`,
    'application/json',
  );
  message.value = `已导出 Profile ${selectedProfileKey.value}。`;
}

function bindSelected(): void {
  const record = selectedRecord.value;
  const current = registry.value;
  if (!record || !current) return;
  clearFeedback();
  try {
    const profile = selectedProfileKey.value || undefined;
    binding.value = current.resolveBinding({
      packageId: record.packageId,
      version: record.version,
      ...(profile ? { profileRevisionId: profile } : {}),
    });
    emit('update:binding', binding.value);
    message.value = `已绑定 ${packageLabel(record)}${profile ? ` + ${profile}` : ''}；开局时冻结。`;
  } catch (value) {
    reportError(value);
  }
}

function clearBinding(): void {
  binding.value = null;
  emit('update:binding', null);
  message.value = '已改用内置基础策略。';
}

function stateLabel(state: InstallRecord['state']): string {
  return {
    INSTALLED: '已安装',
    VALIDATED: '已校验',
    ENABLED: '已启用',
    DISABLED: '已停用',
    RETIRED: '已卸载',
    PURGED: '已清理',
    VALIDATION_FAILED: '校验失败',
  }[state];
}
</script>

<template>
  <section class="strategy-settings strategy-packages" aria-labelledby="strategy-title">
    <div class="strategy-heading">
      <div>
        <p class="section-label">AI · 策略包与 Profile</p>
        <h2 id="strategy-title">参数化策略（本期）</h2>
        <p>
          第一阶段执行参数化基线适配器：策略包提供参数和边界，决策仍由可信基线逻辑完成。
          <code>policy.json</code> 只做结构校验和版本冻结，声明式 filters/scoreTerms 延期执行。
        </p>
      </div>
      <span v-if="binding" class="binding-chip" title="开局时冻结">
        已绑定 {{ binding.binding.packageId }}@{{ binding.binding.version }}
      </span>
    </div>

    <p v-if="loading" class="profile-message" role="status">正在载入内置策略包…</p>
    <p v-if="error" class="profile-error" role="alert">操作失败：{{ error }}</p>
    <p v-if="message" class="profile-message" role="status" aria-live="polite">{{ message }}</p>

    <div class="strategy-grid">
      <div class="strategy-column">
        <div class="strategy-column-head">
          <h3>已安装策略包</h3>
          <label class="file-button compact">
            导入 .gzpkg / .zip
            <input
              type="file"
              accept=".zip,.gzpkg,application/zip"
              :disabled="busy || loading"
              @change="importPackage"
            >
          </label>
        </div>

        <ul class="package-list">
          <li v-for="record in installs" :key="packageLabel(record)">
            <button
              type="button"
              class="package-row"
              :class="{ selected: packageLabel(record) === selectedPackageKey }"
              @click="selectedPackageKey = packageLabel(record)"
            >
              <span class="package-name">{{ record.packageId }}</span>
              <span class="package-meta">
                v{{ record.version }} · {{ record.role }} · {{ stateLabel(record.state) }}
              </span>
              <span class="package-badge" :class="record.state.toLowerCase()">
                {{ record.engineKind }}
              </span>
            </button>
          </li>
          <li v-if="!loading && installs.length === 0" class="empty-row">没有已安装的策略包。</li>
        </ul>
      </div>

      <div v-if="selectedRecord && selectedPkg" class="strategy-column">
        <div class="strategy-column-head">
          <h3>{{ selectedRecord.packageId }}</h3>
          <span class="package-badge" :class="selectedRecord.state.toLowerCase()">
            {{ stateLabel(selectedRecord.state) }}
          </span>
        </div>

        <dl class="package-facts">
          <div>
            <dt>执行模型</dt>
            <dd>{{ selectedCapability?.executionModel ?? '—' }}</dd>
          </div>
          <div>
            <dt>适配器版本</dt>
            <dd>{{ selectedCapability?.adapterVersion ?? '—' }}</dd>
          </div>
          <div>
            <dt>可执行</dt>
            <dd :class="selectedCapability?.executable ? 'ok-text' : 'warn-text'">
              {{ selectedCapability?.executable ? '是' : '否' }}
            </dd>
          </div>
          <div>
            <dt>checksum</dt>
            <dd class="mono">{{ selectedRecord.checksum.slice(0, 19) }}…</dd>
          </div>
        </dl>

        <p
          v-if="selectedCapability && !selectedCapability.executable"
          class="profile-error capability-warning"
          role="alert"
        >
          包含本期未支持的参数：{{ selectedCapability.unsupportedParameters.join('、') }}。
          包可以保留为“已校验”，但不能启用或绑定。
        </p>

        <div class="profile-actions">
          <button type="button" :disabled="busy" @click="validateSelected">重新校验</button>
          <button type="button" :disabled="busy || !canEnable" @click="enableSelected">启用</button>
          <button type="button" :disabled="busy || !canDisable" @click="disableSelected">停用</button>
          <button type="button" :disabled="busy || !canUninstall" @click="uninstallSelected">卸载</button>
          <button type="button" :disabled="busy || !canPurge" @click="purgeSelected">清理内容</button>
          <button type="button" :disabled="busy" @click="exportPackage">导出包</button>
        </div>

        <div class="strategy-subsection">
          <h4>创建 Profile</h4>
          <div class="profile-form">
            <label class="field">
              Profile ID
              <input v-model.trim="draftProfileId" maxlength="64" :disabled="busy">
            </label>
            <label class="field">
              预设（仅填充参数）
              <select v-model="draftPreset" aria-label="参数预设" :disabled="busy">
                <option value="">使用包默认参数</option>
                <option v-for="(_, name) in selectedPkg.presets" :key="name" :value="name">
                  {{ name }}
                </option>
              </select>
            </label>
          </div>
          <div class="parameter-grid">
            <label v-for="spec in parameterSpecs" :key="spec.name" class="parameter-field">
              <span>{{ spec.label }}</span>
              <input
                v-model.number="draftParameters[spec.name]"
                type="range"
                :min="spec.minimum"
                :max="spec.maximum"
                :disabled="busy"
              >
              <b>{{ draftParameters[spec.name] ?? spec.default }}</b>
            </label>
          </div>
          <div class="profile-actions">
            <button
              type="button"
              class="primary-button"
              :disabled="busy || !draftProfileId || selectedRecord.state === 'RETIRED'"
              @click="createProfile"
            >
              创建新 revision
            </button>
            <label class="file-button">
              导入 Profile JSON
              <input
                type="file"
                accept=".json,application/json"
                :disabled="busy"
                @change="importProfile"
              >
            </label>
          </div>
        </div>

        <div class="strategy-subsection">
          <h4>绑定 AI 席</h4>
          <div class="profile-form">
            <label class="field">
              Profile
              <select
                v-model="selectedProfileKey"
                aria-label="绑定 Profile"
                :disabled="busy || selectedProfiles.length === 0"
              >
                <option value="">包默认参数</option>
                <option
                  v-for="profile in selectedProfiles"
                  :key="`${profile.profileId}@${profile.revision}`"
                  :value="`${profile.profileId}@${profile.revision}`"
                >
                  {{ profile.profileId }}@{{ profile.revision }} · {{ profile.paramsHash.slice(0, 11) }}…
                </option>
              </select>
            </label>
            <button type="button" class="primary-button" :disabled="busy || !canBind" @click="bindSelected">
              绑定为下局 AI 策略
            </button>
            <button type="button" :disabled="busy || !selectedProfileKey" @click="exportProfile">
              导出 Profile
            </button>
            <button v-if="binding" type="button" :disabled="busy" @click="clearBinding">
              改用内置基线
            </button>
          </div>
          <p v-if="binding" class="binding-facts">
            冻结字段：{{ binding.binding.executionModel }} ·
            {{ binding.binding.adapterVersion }} · profile
            {{ binding.binding.profileRevisionId ?? '默认' }} · paramsHash
            {{ binding.binding.paramsHash.slice(0, 19) }}…
          </p>
        </div>
      </div>
    </div>

    <p class="profile-note">
      开局后冻结绑定，停用、卸载或替换策略包只影响之后的新牌局。浏览器内的注册表仅用于本切片演示，
      刷新页面会恢复内置包；服务端权威注册表在 1B 接入。
    </p>
  </section>
</template>
