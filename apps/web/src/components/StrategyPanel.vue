<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';
import {
  StrategyRegistry,
  inspectExecutionCapability,
  readPackageFromZipBytes,
  writePackageToZipBytes,
  type DefaultPointer,
  type InstallRecord,
  type LoadedPackage,
  type ProfileRevision,
  type ResolvedStrategy,
} from '@card-platform/strategy-runtime';
import {
  BASELINE_STRATEGY_EXPLANATION,
  STRATEGY_IMPLEMENTATION_EXPLANATION,
  explainStrategy,
  parameterLabel,
} from '@card-platform/pig-strategy';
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
const defaultPointer = shallowRef<DefaultPointer | null>(null);
const selectedPackageKey = ref('');
const selectedProfileKey = ref('');
const draftProfileId = ref('my-profile');
const draftPreset = ref('');
const draftParameters = ref<Record<string, number>>({});
const editingProfile = ref(false);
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
const defaultImplementationInfo = computed(
  () => STRATEGY_IMPLEMENTATION_EXPLANATION.implementations.find(({ isDefault }) => isDefault) ?? null,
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
const selectedProfile = computed<ProfileRevision | null>(() => {
  const reference = selectedProfileKey.value;
  if (!reference) return null;
  const match = /^(.+)@(\d+)$/.exec(reference);
  if (!match) return null;
  const profileId = match[1];
  const revision = Number(match[2]);
  return (
    profiles.value.find(
      (profile) => profile.profileId === profileId && profile.revision === revision,
    ) ?? null
  );
});
const strategyExplanation = computed(() =>
  selectedPkg.value ? explainStrategy(selectedPkg.value, selectedProfile.value) : null,
);
const profileOptions = computed(() => {
  const pkg = selectedPkg.value;
  if (!pkg) return [];
  return selectedProfiles.value.map((profile) => {
    const explanation = explainStrategy(pkg, profile);
    const changed = explanation.parameters.filter((parameter) => parameter.changedFromBaseline);
    const summary = changed.length === 0
      ? profile.basePreset
        ? `预设 ${profile.basePreset}`
        : '沿用包默认'
      : `${changed
          .slice(0, 3)
          .map((parameter) => `${parameter.label}=${parameter.effectiveValue}`)
          .join('，')}${changed.length > 3 ? ` 等 ${changed.length} 项` : ''}`;
    return {
      key: `${profile.profileId}@${profile.revision}`,
      label: `${profile.profileId}@${profile.revision} · ${summary}`,
    };
  });
});
const parameterSpecs = computed(() =>
  strategyExplanation.value
    ? strategyExplanation.value.parameters.map((parameter) => ({
        name: parameter.name,
        label: parameter.label,
        description: parameter.description,
        minimum: parameter.minimum ?? 0,
        maximum: parameter.maximum ?? 5,
        default: parameter.packageDefault,
      }))
    : [],
);
const policyFilePath = computed(
  () => selectedPkg.value?.manifest.engine.policyFile ?? 'policy.json',
);
const rawPolicy = computed(() =>
  selectedPkg.value ? packageFileText(selectedPkg.value, policyFilePath.value) : '',
);
const rawParamsSchema = computed(() => {
  const pkg = selectedPkg.value;
  return pkg ? packageFileText(pkg, pkg.manifest.parametersSchema) : '';
});
const rawDefaults = computed(() => {
  const pkg = selectedPkg.value;
  return pkg ? packageFileText(pkg, 'config/default.json') : '';
});
const rawPresets = computed(() => {
  const pkg = selectedPkg.value;
  if (!pkg) return [];
  return Object.entries(pkg.manifest.presets ?? {}).map(([name, path]) => ({
    name,
    path,
    text: packageFileText(pkg, path),
  }));
});
const profileJson = computed(() =>
  selectedProfile.value ? JSON.stringify(selectedProfile.value, null, 2) : '',
);
const bindingParametersJson = computed(() =>
  binding.value
    ? JSON.stringify(
        {
          package: `${binding.value.binding.packageId}@${binding.value.binding.version}`,
          executionModel: binding.value.binding.executionModel,
          profileRevisionId: binding.value.binding.profileRevisionId ?? null,
          paramsHash: binding.value.binding.paramsHash,
          parameters: binding.value.parameters,
          ruleToggles: binding.value.ruleToggles,
        },
        null,
        2,
      )
    : '',
);
const defaultPointerLabel = computed(() => {
  const pointer = defaultPointer.value;
  if (!pointer) return '';
  return `${pointer.packageId}@${pointer.version}${
    pointer.profileRevisionId ? ` + ${pointer.profileRevisionId}` : ''
  }`;
});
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

function packageFileText(pkg: LoadedPackage, path: string): string {
  const bytes = pkg.files.get(path);
  if (!bytes) return `（包内没有 ${path}）`;
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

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
  defaultPointer.value = current.getDefault('pig', 'pig.standard.v1') ?? null;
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

watch(selectedProfileKey, () => {
  editingProfile.value = false;
});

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

async function submitProfile(): Promise<void> {
  const record = selectedRecord.value;
  const current = registry.value;
  if (!record || !current) return;
  const profile = selectedProfile.value;
  if (editingProfile.value && profile) {
    await run(async () => {
      const next = current.updateProfile(
        profile.profileId,
        {
          parameters: { ...draftParameters.value },
          ...(draftPreset.value ? { basePreset: draftPreset.value } : {}),
        },
        profile.revision,
      );
      editingProfile.value = false;
      selectedProfileKey.value = `${next.profileId}@${next.revision}`;
      message.value = `已保存 ${next.profileId}@${next.revision}，paramsHash ${next.paramsHash.slice(0, 19)}…`;
    });
    return;
  }
  await run(async () => {
    const created = current.createProfile(record.packageId, record.version, {
      profileId: draftProfileId.value,
      parameters: { ...draftParameters.value },
    });
    selectedProfileKey.value = `${created.profileId}@${created.revision}`;
    message.value = `已创建 ${created.profileId}@${created.revision}，paramsHash ${created.paramsHash.slice(0, 19)}…`;
  });
}

async function startEditingProfile(): Promise<void> {
  const profile = selectedProfile.value;
  if (!profile) return;
  clearFeedback();
  editingProfile.value = true;
  draftProfileId.value = profile.profileId;
  draftPreset.value = profile.basePreset ?? '';
  // Let the preset watcher finish filling defaults, then overwrite with the
  // actual stored revision so the editor shows exactly what the user saved.
  await nextTick();
  draftParameters.value = { ...profile.parameters };
  message.value = `正在编辑 ${profile.profileId}@${profile.revision}；保存会生成新的 revision，不改变已开赛对局。`;
}

function cancelEditingProfile(): void {
  editingProfile.value = false;
  fillDraft(draftPreset.value);
  clearFeedback();
}

async function deleteSelectedProfile(): Promise<void> {
  const profile = selectedProfile.value;
  const current = registry.value;
  if (!profile || !current) return;
  const confirmed = window.confirm(
    `删除 Profile ${profile.profileId}@${profile.revision}？其他 revision、策略包和已冻结的对局不受影响。`,
  );
  if (!confirmed) return;
  await run(async () => {
    current.deleteProfile(profile.profileId, profile.revision);
    if (selectedProfileKey.value === `${profile.profileId}@${profile.revision}`) {
      selectedProfileKey.value = '';
    }
    editingProfile.value = false;
    message.value = `已删除 Profile ${profile.profileId}@${profile.revision}。`;
  });
}

async function deleteUserPackage(): Promise<void> {
  const record = selectedRecord.value;
  const current = registry.value;
  if (!record || !current || record.role !== 'USER') return;
  const confirmed = window.confirm(
    `彻底删除用户策略包 ${packageLabel(record)}？该包的 Profile 和内容会一起清理，已冻结的对局不受影响。`,
  );
  if (!confirmed) return;
  await run(async () => {
    if (record.state !== 'RETIRED' && record.state !== 'VALIDATION_FAILED') {
      await current.uninstall(record.packageId, record.version);
    }
    await current.purge(record.packageId, record.version);
    selectedPackageKey.value = '';
    selectedProfileKey.value = '';
    editingProfile.value = false;
    message.value = `已彻底删除 ${packageLabel(record)}。`;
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

function roleLabel(role: InstallRecord['role']): string {
  return {
    DEFAULT: '系统默认',
    USER: '用户策略',
    FALLBACK_BASELINE: '内置回退基线',
  }[role];
}

function trustLabel(trust: InstallRecord['trust']): string {
  return {
    PLATFORM_SIGNED: '平台签名',
    USER_SIGNED: '用户签名',
    UNSIGNED_LOCAL: '本地未签名',
  }[trust];
}

function engineLabel(engine: InstallRecord['engineKind']): string {
  return engine === 'declarative' ? '声明式数据包' : 'WASM 扩展包';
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
          下方把“规则基线”“包内参数与声明式规则”“我的 Profile”分开列出，便于逐项审计。
          <code>policy.json</code> 只做结构校验和版本冻结，声明式 filters/scoreTerms 延期执行。
        </p>
      </div>
      <div class="heading-chips">
        <span v-if="defaultPointerLabel" class="default-chip" title="当前系统默认指针">
          系统默认：{{ defaultPointerLabel }}
        </span>
        <span v-if="binding" class="binding-chip" title="开局时冻结">
          已绑定 {{ binding.binding.packageId }}@{{ binding.binding.version }}
        </span>
      </div>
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
                v{{ record.version }} · {{ roleLabel(record.role) }} · {{ trustLabel(record.trust) }} ·
                {{ stateLabel(record.state) }}
              </span>
              <span class="package-badge" :class="record.state.toLowerCase()">
                {{ engineLabel(record.engineKind) }}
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
            <dt>决策实现（默认）</dt>
            <dd>
              {{ defaultImplementationInfo?.id ?? 'v15-core' }}
              · {{ defaultImplementationInfo?.executionModel ?? 'NATIVE_V15_CORE' }}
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

        <div class="strategy-subsection implementation-audit">
          <h4>执行模型与 V1.5-lite 状态</h4>
          <p class="audit-note">{{ STRATEGY_IMPLEMENTATION_EXPLANATION.notice }}</p>

          <div class="audit-group">
            <h6>可用决策实现</h6>
            <ul class="audit-list">
              <li
                v-for="implementation in STRATEGY_IMPLEMENTATION_EXPLANATION.implementations"
                :key="implementation.id"
              >
                <strong>{{ implementation.label }}</strong>
                <span class="rule-ref">
                  {{ implementation.executionModel }} ·
                  {{ implementation.isDefault ? '平台默认' : implementation.id === 'baseline' ? '回退/基准' : '可选' }}
                </span>
                ：{{ implementation.summary }}
              </li>
            </ul>
          </div>

          <div class="audit-group">
            <h6>{{ STRATEGY_IMPLEMENTATION_EXPLANATION.v15Lite.statusLabel }}</h6>
            <p class="audit-note">{{ STRATEGY_IMPLEMENTATION_EXPLANATION.v15Lite.warning }}</p>
            <h6>已生效（Phase 1）</h6>
            <ul class="audit-list">
              <li
                v-for="item in STRATEGY_IMPLEMENTATION_EXPLANATION.v15Lite.activeRules"
                :key="`active-${item}`"
              >
                {{ item }}
              </li>
            </ul>
            <h6>未生效（Phase 2/3）</h6>
            <ul class="audit-list">
              <li
                v-for="item in STRATEGY_IMPLEMENTATION_EXPLANATION.v15Lite.deferredRules"
                :key="`deferred-${item}`"
              >
                {{ item }}
              </li>
            </ul>
            <p class="audit-note">{{ STRATEGY_IMPLEMENTATION_EXPLANATION.v15Lite.signalPolicy }}</p>
          </div>
        </div>

        <div class="strategy-subsection strategy-audit">
          <h4>策略说明与审核</h4>
          <p class="audit-summary">
            <span class="audit-badge">{{ roleLabel(selectedRecord.role) }}</span>
            <span class="audit-badge">{{ trustLabel(selectedRecord.trust) }}</span>
            <span class="audit-badge">{{ engineLabel(selectedRecord.engineKind) }}</span>
            当前策略包执行模型：{{ selectedCapability?.executionModel ?? '未知执行模型' }}；
            平台默认决策实现：{{ defaultImplementationInfo?.id ?? 'v15-core' }}（绑定策略包仍走 baseline 适配器）。
            包内声明式规则只作为冻结内容供审核，本期不参与决策。
          </p>

          <div v-if="strategyExplanation" class="audit-block">
            <h5>一、规则基线（回退与参照）</h5>
            <p class="audit-note">
              以下行为描述规则基线；绑定策略包按该基线执行，无绑定牌局的平台默认 v15-core
              在缺少公开字段或异常时回退到该基线。包参数只在此基础上做有限补充。
            </p>
            <div class="audit-group">
              <h6>亮牌</h6>
              <ul class="audit-list">
                <li v-for="item in BASELINE_STRATEGY_EXPLANATION.lighting" :key="`l-${item.title}`">
                  <strong>{{ item.title }}</strong>：{{ item.detail }}
                  <span class="rule-ref">{{ item.ruleRefs.join(' · ') }}</span>
                </li>
              </ul>
            </div>
            <div class="audit-group">
              <h6>出牌</h6>
              <ul class="audit-list">
                <li v-for="item in BASELINE_STRATEGY_EXPLANATION.playing" :key="`p-${item.title}`">
                  <strong>{{ item.title }}</strong>：{{ item.detail }}
                  <span class="rule-ref">{{ item.ruleRefs.join(' · ') }}</span>
                </li>
              </ul>
            </div>
            <div class="audit-group">
              <h6>保护与回退</h6>
              <ul class="audit-list">
                <li v-for="item in BASELINE_STRATEGY_EXPLANATION.safeguards" :key="`s-${item.title}`">
                  <strong>{{ item.title }}</strong>：{{ item.detail }}
                  <span class="rule-ref">{{ item.ruleRefs.join(' · ') }}</span>
                </li>
              </ul>
            </div>
          </div>

          <div v-if="strategyExplanation" class="audit-block">
            <h5>二、包参数（本期实际生效）</h5>
            <p class="audit-note">
              数值是包默认参数与下方所选 Profile 合并后的实际值；规则开关和声明式规则仍只做冻结审核。
            </p>
            <div class="audit-table-wrap">
              <table class="audit-table">
                <thead>
                  <tr>
                    <th>参数</th>
                    <th>实际值</th>
                    <th>范围</th>
                    <th>来源</th>
                    <th>作用</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="parameter in strategyExplanation.parameters" :key="parameter.name">
                    <td>
                      <strong>{{ parameter.label }}</strong>
                      <code>{{ parameter.name }}</code>
                    </td>
                    <td class="audit-value">{{ parameter.effectiveValue }}</td>
                    <td>{{ parameter.rangeLabel }}</td>
                    <td>
                      <span
                        class="audit-badge"
                        :class="{ changed: parameter.changedFromBaseline }"
                      >{{ parameter.sourceLabel }}</span>
                    </td>
                    <td>{{ parameter.valueDescription }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div v-if="strategyExplanation" class="audit-block">
            <h5>三、包内声明式规则（policy.json，仅校验/冻结）</h5>
            <p class="audit-note">{{ strategyExplanation.policy.executionNote }}</p>
            <ul class="audit-list policy-list">
              <li v-for="rule in strategyExplanation.policy.rules" :key="rule.id">
                <div class="policy-line">
                  <code>{{ rule.id }}</code>
                  <span class="audit-badge">{{ rule.phaseLabel }}</span>
                  <strong>{{ rule.label }}</strong>
                </div>
                <div>条件：{{ rule.when }}</div>
                <div>{{ rule.effect }}；权重：{{ rule.weight }}</div>
              </li>
            </ul>
            <div v-if="strategyExplanation.ruleToggles.length > 0" class="toggle-list">
              <span class="audit-note">规则开关（冻结值）：</span>
              <span
                v-for="toggle in strategyExplanation.ruleToggles"
                :key="toggle.id"
                class="toggle-chip"
                :class="{ off: !toggle.enabled }"
              >
                {{ toggle.label }}：{{ toggle.enabled ? '启用' : '关闭' }}
              </span>
            </div>
          </div>

          <details class="raw-block">
            <summary>查看原始 policy.json（审核原文）</summary>
            <pre>{{ rawPolicy }}</pre>
          </details>
          <details class="raw-block">
            <summary>查看原始参数 Schema 与包默认值</summary>
            <h6>参数 Schema（{{ selectedPkg.manifest.parametersSchema }}）</h6>
            <pre>{{ rawParamsSchema }}</pre>
            <h6>包默认值（config/default.json）</h6>
            <pre>{{ rawDefaults }}</pre>
            <template v-for="preset in rawPresets" :key="preset.path">
              <h6>预设 {{ preset.name }}（{{ preset.path }}）</h6>
              <pre>{{ preset.text }}</pre>
            </template>
          </details>
        </div>

        <div class="profile-actions">
          <button type="button" :disabled="busy" @click="validateSelected">重新校验</button>
          <button type="button" :disabled="busy || !canEnable" @click="enableSelected">启用</button>
          <button type="button" :disabled="busy || !canDisable" @click="disableSelected">停用</button>
          <button type="button" :disabled="busy || !canUninstall" @click="uninstallSelected">卸载</button>
          <button type="button" :disabled="busy || !canPurge" @click="purgeSelected">清理内容</button>
          <button
            v-if="selectedRecord.role === 'USER'"
            type="button"
            class="danger-button"
            :disabled="busy"
            @click="deleteUserPackage"
          >
            彻底删除用户策略包
          </button>
          <button type="button" :disabled="busy" @click="exportPackage">导出包</button>
        </div>

        <div class="strategy-subsection">
          <h4>
            {{ editingProfile && selectedProfile
              ? `编辑个性化策略：${selectedProfile.profileId}@${selectedProfile.revision}`
              : '创建个性化策略（Profile）' }}
          </h4>
          <p v-if="editingProfile" class="audit-note">
            保存后生成新的 revision；当前 revision 和已冻结的对局不会被改写。可随时取消编辑。
          </p>
          <div class="profile-form">
            <label class="field">
              Profile ID
              <input v-model.trim="draftProfileId" maxlength="64" :disabled="busy || editingProfile">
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
              <span :title="`${spec.name}：${spec.description}`">{{ spec.label }}</span>
              <input
                v-model.number="draftParameters[spec.name]"
                type="range"
                :min="spec.minimum"
                :max="spec.maximum"
                :aria-label="`${spec.label}（${spec.name}）：${spec.description}`"
                :disabled="busy"
              >
              <b>{{ draftParameters[spec.name] ?? spec.default }}</b>
            </label>
          </div>
          <p class="audit-note">
            滑块使用可读名称；鼠标悬停可查看完整参数名与作用。创建后可在下方“个性化策略内容”逐项核对最终值。
          </p>
          <div class="profile-actions">
            <button
              type="button"
              class="primary-button"
              :disabled="busy || !draftProfileId || selectedRecord.state === 'RETIRED'"
              @click="submitProfile"
            >
              {{ editingProfile ? '保存为新 revision' : '创建新 revision' }}
            </button>
            <button v-if="editingProfile" type="button" :disabled="busy" @click="cancelEditingProfile">
              取消编辑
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
          <p class="audit-note">
            选择一个 Profile 后，页面会显示它的可读设置、来源和原始 JSON；未选择时使用包默认参数。
          </p>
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
                  v-for="option in profileOptions"
                  :key="option.key"
                  :value="option.key"
                >
                  {{ option.label }}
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
          <details v-if="binding" class="raw-block">
            <summary>查看已冻结的实际参数（审核）</summary>
            <pre>{{ bindingParametersJson }}</pre>
          </details>
        </div>

        <div v-if="selectedProfile && strategyExplanation" class="strategy-subsection profile-audit">
          <div class="strategy-column-head profile-audit-head">
            <h4>个性化策略内容：{{ selectedProfile.profileId }}@{{ selectedProfile.revision }}</h4>
            <div class="audit-actions">
              <button type="button" :disabled="busy" @click="startEditingProfile">编辑参数</button>
              <button
                type="button"
                class="danger-button"
                :disabled="busy"
                @click="deleteSelectedProfile"
              >
                删除此 revision
              </button>
            </div>
          </div>
          <p class="audit-summary">
            这个 Profile 属于
            {{ selectedProfile.packageRef.packageId }}@{{ selectedProfile.packageRef.version }}。
            “包基准”是包默认参数（若设置 presets 则是预设值），“你的设置”是实际会参与绑定的值。
          </p>
          <dl class="package-facts">
            <div>
              <dt>创建时间</dt>
              <dd>{{ new Date(selectedProfile.createdAt).toLocaleString() }}</dd>
            </div>
            <div>
              <dt>基准预设</dt>
              <dd>{{ selectedProfile.basePreset ?? '未使用预设' }}</dd>
            </div>
            <div>
              <dt>paramsHash</dt>
              <dd class="mono">{{ selectedProfile.paramsHash.slice(0, 19) }}…</dd>
            </div>
            <div>
              <dt>自定义项</dt>
              <dd>
                {{ strategyExplanation.parameters.filter((parameter) => parameter.changedFromBaseline).length }}
                项与包基准不同
              </dd>
            </div>
          </dl>
          <div class="audit-table-wrap">
            <table class="audit-table">
              <thead>
                <tr>
                  <th>参数</th>
                  <th>包基准</th>
                  <th>你的设置</th>
                  <th>状态</th>
                  <th>作用</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="parameter in strategyExplanation.parameters" :key="parameter.name">
                  <td>
                    <strong>{{ parameter.label }}</strong>
                    <code>{{ parameter.name }}</code>
                  </td>
                  <td>{{ parameter.presetValue ?? parameter.packageDefault }}</td>
                  <td class="audit-value">{{ parameter.effectiveValue }}</td>
                  <td>
                    <span
                      class="audit-badge"
                      :class="{ changed: parameter.changedFromBaseline }"
                    >
                      {{ parameter.changedFromBaseline ? '已修改' : parameter.sourceLabel }}
                    </span>
                  </td>
                  <td>{{ parameter.valueDescription }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="strategyExplanation.ruleToggles.length > 0" class="toggle-list">
            <span class="audit-note">规则开关（仅冻结审核）：</span>
            <span
              v-for="toggle in strategyExplanation.ruleToggles"
              :key="toggle.id"
              class="toggle-chip"
              :class="{ off: !toggle.enabled, changed: toggle.source === 'PROFILE' }"
            >
              {{ toggle.label }}：{{ toggle.enabled ? '启用' : '关闭' }}
              <template v-if="toggle.source === 'PROFILE'">（自定义）</template>
            </span>
          </div>
          <details class="raw-block">
            <summary>查看原始 Profile JSON（审核/导出内容）</summary>
            <pre>{{ profileJson }}</pre>
          </details>
        </div>
      </div>
    </div>

    <p class="profile-note">
      系统默认策略包由平台签名保护，不直接改写；用户调整通过 Profile 完成，可新建、编辑并保存为新
      revision，也可删除不需要的 revision 或自定义策略包。开局后冻结绑定，停用、卸载、替换或删除只影响
      之后的新牌局。浏览器内的注册表仅用于本切片演示，刷新页面会恢复内置包；服务端权威注册表在 1B 接入。
    </p>
  </section>
</template>
