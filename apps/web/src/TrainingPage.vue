<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onDeactivated,
  ref,
  shallowRef,
  watch,
} from 'vue';
import type { RoundSettlement, Seat } from '@card-platform/pig-domain';
import {
  createTrainedStrategySystem,
  latestStrategyVersion,
  type MountSnapshot,
  type StrategyImplementation,
  type StrategySystemSource,
} from '@card-platform/pig-strategy';
import {
  aggregateDealMirrors,
  buildDealMirrorReport,
  formatDealMirrorReport,
  runDealMirror,
  type DealMirrorReport,
  type DealMirrorResult,
} from '@card-platform/pig-trainer';
import HandsCompass from './components/HandsCompass.vue';
import {
  buildTrainingDealContext,
  trainingBucketForIndex,
  type TrainingBucket,
  type TrainingReplayRequest,
} from './training';
import {
  getStrategySystemStore,
  listStrategySystems,
  persistStrategySystems,
  strategySystemsRevision,
} from './strategySystems';
import { listSignalSystems, signalSystemsRevision } from './signalSystems';
import {
  createTeamMountedSession,
  previewTeamMount,
  signalModeLabel,
  signalMountOptions,
  type TeamMountPreview,
} from './mounting';

const emit = defineEmits<{
  (event: 'back'): void;
  (event: 'replay', request: TrainingReplayRequest): void;
}>();

const SEAT_NAMES: Readonly<Record<Seat, string>> = {
  S: '南',
  E: '东',
  N: '北',
  W: '西',
};
const BUCKET_NAMES: Readonly<Record<TrainingBucket, string>> = {
  REGULAR: '常规局面',
  THRESHOLD: '阈值附近',
  DEAL_LIMIT: '第 20 副兜底',
};
const MAX_DEALS = 200;

type LightingMode = 'SYSTEM' | 'NONE';

interface TrainingRunMeta {
  readonly suiteSeed: string;
  readonly deals: number;
  readonly systemA: StrategyImplementation;
  readonly systemB: StrategyImplementation;
  readonly strategyMountA: string;
  readonly strategyMountB: string;
  readonly signalMountA: string;
  readonly signalMountB: string;
  readonly mountA: MountSnapshot | null;
  readonly mountB: MountSnapshot | null;
  readonly lightingMode: LightingMode;
  readonly fastFinish: boolean;
}

const suiteSeed = ref(newSuiteLabel());
const dealCount = ref(20);
const strategyMountA = ref('builtin:v15-core');
const strategyMountB = ref('builtin:baseline');
const signalMountA = ref('inherit');
const signalMountB = ref('inherit');
const lightingMode = ref<LightingMode>('SYSTEM');
const fastFinish = ref(false);
const results = shallowRef<DealMirrorResult[]>([]);
const report = shallowRef<DealMirrorReport | null>(null);
const resultMeta = shallowRef<TrainingRunMeta | null>(null);
const expandedPairKey = ref<string | null>(null);
const plannedDeals = ref(0);
const running = ref(false);
const cancelRequested = ref(false);
const runStage = ref('');
const error = ref('');
const elapsedMs = ref<number | null>(null);

type AdoptedSystem = 'A' | 'B';
interface SaveSystemForm {
  mode: 'new' | 'existing';
  systemId: string;
  name: string;
  description: string;
  versionLabel: string;
  versionDescription: string;
  adopted: AdoptedSystem;
}
const saveDialogVisible = ref(false);
const saveError = ref('');
const saveMessage = ref('');
const saveForm = ref<SaveSystemForm>({
  mode: 'new',
  systemId: '',
  name: '',
  description: '',
  versionLabel: '',
  versionDescription: '',
  adopted: 'A',
});
const savedSystems = computed(() => {
  void strategySystemsRevision.value;
  return listStrategySystems();
});
const strategyMountOptions = computed(() => {
  void strategySystemsRevision.value;
  const options = [
    { value: 'builtin:v15-core', label: '内置 v15-core' },
    { value: 'builtin:baseline', label: '内置 baseline' },
  ];
  for (const system of listStrategySystems()) {
    for (const version of [...system.versions].reverse()) {
      options.push({
        value: `system:${system.id}@${version.version}`,
        label: `${system.name} · v${version.version}${version.source.kind === 'TRAINED' ? '（训练）' : ''}`,
      });
    }
  }
  return options;
});
const signalOptions = computed(() => {
  void signalSystemsRevision.value;
  return signalMountOptions(listSignalSystems());
});
const mountPreviewA = computed<TeamMountPreview>(() =>
  previewTeamMount(strategyMountA.value, signalMountA.value, null, 'v15-core'),
);
const mountPreviewB = computed<TeamMountPreview>(() =>
  previewTeamMount(strategyMountB.value, signalMountB.value, null, 'baseline'),
);
const systemA = computed(() => mountPreviewA.value.strategy.implementation);
const systemB = computed(() => mountPreviewB.value.strategy.implementation);
const signalDifference = computed(
  () =>
    mountPreviewA.value.snapshot?.signalSystemId !==
      mountPreviewB.value.snapshot?.signalSystemId ||
    mountPreviewA.value.snapshot?.signalVersion !==
      mountPreviewB.value.snapshot?.signalVersion ||
    mountPreviewA.value.snapshot?.hintMode !== mountPreviewB.value.snapshot?.hintMode,
);
const mountBlocked = computed(() =>
  Boolean(mountPreviewA.value.error || mountPreviewB.value.error),
);

function newSuiteLabel(): string {
  const id = globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return `web-${id.slice(0, 8)}`;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : String(value);
}

function fixed(value: number, digits = 2): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}

function signedFixed(value: number, digits = 2): string {
  const text = fixed(value, digits);
  return value > 0 ? `+${text}` : text;
}

function settlementLabel(settlement: RoundSettlement | null): string {
  if (!settlement) return '未触发结算';
  const status = [
    settlement.status.A === 'BANKRUPT' ? 'A 破产' : settlement.status.A === 'IMMORTAL' ? 'A 成仙' : '',
    settlement.status.B === 'BANKRUPT' ? 'B 破产' : settlement.status.B === 'IMMORTAL' ? 'B 成仙' : '',
  ].filter(Boolean).join(' · ');
  const reason = settlement.reason === 'THRESHOLD'
    ? '阈值结算'
    : settlement.reason === 'SLAM' ? '满贯结算' : '20 副结算';
  return status ? `${reason} · ${status}` : reason;
}

const aggregate = computed(() => aggregateDealMirrors(results.value));
const completed = computed(() => results.value.length);
const progressPercent = computed(() =>
  plannedDeals.value === 0
    ? 0
    : Math.min(100, Math.round((completed.value / plannedDeals.value) * 100)),
);
const bucketSummary = computed(() => {
  const total = Math.max(1, Math.trunc(plannedDeals.value || Number(dealCount.value) || 1));
  const counts = { regular: 0, threshold: 0, dealLimit: 0 };
  for (let index = 0; index < total; index += 1) {
    const value = trainingBucketForIndex(index);
    if (value === 'REGULAR') counts.regular += 1;
    else if (value === 'THRESHOLD') counts.threshold += 1;
    else counts.dealLimit += 1;
  }
  return counts;
});
const isSingleDeal = computed(() => Math.trunc(Number(dealCount.value)) === 1);
const canStart = computed(() =>
  !running.value &&
  !mountBlocked.value &&
  suiteSeed.value.trim().length > 0 &&
  Number.isSafeInteger(dealCount.value) &&
  dealCount.value >= 1 &&
  dealCount.value <= MAX_DEALS,
);
const resultMetaLabel = computed(() => {
  const meta = resultMeta.value;
  if (!meta) return '';
  const mountLabel = (strategy: string, signal: string) =>
    `${strategy.replace(/^system:/, '').replace(/^builtin:/, '内置 ')} + ${signal.replace(/^signal:/, '').replace(/^inherit$/, '默认信号').replace(/^none$/, '无信号')}`;
  return `种子 ${meta.suiteSeed} · ${meta.deals} 副 · A ${mountLabel(meta.strategyMountA, meta.signalMountA)} / B ${mountLabel(meta.strategyMountB, meta.signalMountB)} · 亮牌 ${meta.lightingMode} · 快速收尾${meta.fastFinish ? '开' : '关'}`;
});

function pairFlags(result: DealMirrorResult): readonly string[] {
  const flags = result.runs.flatMap((run) => [
    run.result.flags.threshold ? '阈值' : '',
    run.result.flags.slam ? '满贯' : '',
    run.result.flags.bankrupt ? '破产' : '',
    run.result.flags.immortal ? '成仙' : '',
  ]);
  return [...new Set(flags.filter(Boolean))];
}

interface RunDetail {
  readonly key: string;
  readonly runIndex: 0 | 1;
  readonly seating: string;
  readonly aScore: number;
  readonly bScore: number;
  readonly settlement: string;
  readonly decisions: number;
  readonly lights: number;
  readonly flags: readonly string[];
}

function runDetail(pair: DealMirrorResult, runIndex: 0 | 1): RunDetail {
  const run = pair.runs[runIndex];
  const flags = [
    run.result.flags.threshold ? '阈值' : '',
    run.result.flags.slam ? '满贯' : '',
    run.result.flags.bankrupt ? '破产' : '',
    run.result.flags.immortal ? '成仙' : '',
  ].filter(Boolean);
  return {
    key: `${pair.pairId}:run-${runIndex}`,
    runIndex,
    seating: run.seating.SN === 'A'
      ? 'A 系统南北 / B 系统东西'
      : 'B 系统南北 / A 系统东西',
    aScore: runIndex === 0 ? pair.systemAScores.run0 : pair.systemAScores.run1,
    bScore: runIndex === 0 ? pair.systemBScores.run0 : pair.systemBScores.run1,
    settlement: settlementLabel(run.result.roundSettlement),
    decisions: run.result.decisions,
    lights: run.result.litCards.length,
    flags,
  };
}

function runDetails(pair: DealMirrorResult): readonly RunDetail[] {
  return [runDetail(pair, 0), runDetail(pair, 1)];
}

function togglePair(pairId: string): void {
  expandedPairKey.value = expandedPairKey.value === pairId ? null : pairId;
}

function rerollSuite(): void {
  suiteSeed.value = newSuiteLabel();
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function buildCurrentReport(): DealMirrorReport {
  const meta = resultMeta.value;
  const seed = meta?.suiteSeed ?? suiteSeed.value;
  return buildDealMirrorReport(
    `browser:${seed}`,
    results.value,
    { seed: `${seed}:bootstrap` },
  );
}

async function startTraining(): Promise<void> {
  if (!canStart.value) return;
  const total = Math.trunc(dealCount.value);
  const previewA = mountPreviewA.value;
  const previewB = mountPreviewB.value;
  if (previewA.error || previewB.error) {
    error.value = previewA.error || previewB.error;
    return;
  }
  const meta: TrainingRunMeta = {
    suiteSeed: suiteSeed.value.trim(),
    deals: total,
    systemA: previewA.strategy.implementation,
    systemB: previewB.strategy.implementation,
    strategyMountA: strategyMountA.value,
    strategyMountB: strategyMountB.value,
    signalMountA: signalMountA.value,
    signalMountB: signalMountB.value,
    mountA: previewA.snapshot,
    mountB: previewB.snapshot,
    lightingMode: lightingMode.value,
    fastFinish: fastFinish.value,
  };
  resultMeta.value = meta;
  plannedDeals.value = total;
  results.value = [];
  report.value = null;
  expandedPairKey.value = null;
  error.value = '';
  elapsedMs.value = null;
  cancelRequested.value = false;
  running.value = true;
  const startedAt = performance.now();

  try {
    for (let index = 0; index < total; index += 1) {
      if (cancelRequested.value) break;
      const context = await buildTrainingDealContext({
        suiteSeed: meta.suiteSeed,
        index,
      });
      runStage.value = `第 ${index + 1}/${total} 副：准备 A/B 换位…`;
      const pair = await runDealMirror({
        pairId: `browser:${meta.suiteSeed}:${index}`,
        context,
        systemA: async () =>
          (
            await createTeamMountedSession(
              meta.strategyMountA,
              meta.signalMountA,
              null,
              meta.systemA,
            )
          ).session,
        systemB: async () =>
          (
            await createTeamMountedSession(
              meta.strategyMountB,
              meta.signalMountB,
              null,
              meta.systemB,
            )
          ).session,
        lightingMode: meta.lightingMode,
        fastFinish: meta.fastFinish,
        onRunStart: (runIndex, seating) => {
          const aSide = seating.SN === 'A' ? '南北' : '东西';
          runStage.value =
            `第 ${index + 1}/${total} 副 · 第 ${runIndex + 1}/2 次重打：A 系统坐${aSide}…`;
        },
      });
      results.value = [...results.value, pair];
      if (total === 1) expandedPairKey.value = pair.pairId;
      await nextPaint();
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    running.value = false;
    runStage.value = '';
    elapsedMs.value = performance.now() - startedAt;
    if (results.value.length > 0) report.value = buildCurrentReport();
  }
}

function requestCancel(): void {
  if (!running.value) return;
  cancelRequested.value = true;
  runStage.value = '正在结束当前副…';
}

function goBack(): void {
  if (running.value) {
    const confirmed = window.confirm('训练仍在进行，返回会停止本次训练。确定返回吗？');
    if (!confirmed) return;
    cancelRequested.value = true;
  }
  emit('back');
}

function replayRun(pair: DealMirrorResult, runIndex: 0 | 1): void {
  const run = pair.runs[runIndex];
  const sample = results.value.indexOf(pair) + 1;
  emit('replay', {
    label: `样本 #${sample} · 第 ${runIndex + 1} 次换位 · ${
      run.seating.SN === 'A' ? 'A 南北 / B 东西' : 'B 南北 / A 东西'
    }`,
    deal: {
      roundNumber: pair.context.roundNumber,
      dealNumber: pair.context.dealNumber,
      hands: run.result.hands,
      leaderSeat: pair.context.leaderSeat,
      litCards: run.result.litCards,
      playedCards: run.result.playedCards,
      scoresBefore: { ...pair.context.scoresBefore },
      ...(pair.context.totalPigHeads
        ? { totalPigHeads: { ...pair.context.totalPigHeads } }
        : {}),
      ...(pair.context.wins ? { wins: { ...pair.context.wins } } : {}),
    },
  });
}

function safeFilePart(value: string): string {
  return value.replace(/[^\da-z-]+/gi, '-').replace(/^-+|-+$/g, '') || 'training';
}

function download(content: string, filename: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function exportReport(): DealMirrorReport | null {
  if (report.value) return report.value;
  if (results.value.length === 0) return null;
  return buildCurrentReport();
}

function exportMeta(): TrainingRunMeta {
  return resultMeta.value ?? {
    suiteSeed: suiteSeed.value.trim(),
    deals: results.value.length,
    systemA: systemA.value,
    systemB: systemB.value,
    strategyMountA: strategyMountA.value,
    strategyMountB: strategyMountB.value,
    signalMountA: signalMountA.value,
    signalMountB: signalMountB.value,
    mountA: mountPreviewA.value.snapshot,
    mountB: mountPreviewB.value.snapshot,
    lightingMode: lightingMode.value,
    fastFinish: fastFinish.value,
  };
}

function strategyDisplayName(systemId: string): string {
  return systemId.startsWith('builtin:') ? `内置 ${systemId.slice('builtin:'.length)}` : systemId;
}

function mountStrategyLine(snapshot: MountSnapshot | null, fallback: string): string {
  if (!snapshot) return fallback;
  return `${strategyDisplayName(snapshot.strategySystemId)} · v${snapshot.strategyVersion}`;
}

function mountSignalLine(snapshot: MountSnapshot | null, fallback: string): string {
  if (!snapshot) return fallback;
  return `${snapshot.signalSystemId} · v${snapshot.signalVersion} · ${
    snapshot.hintMode === 'NONE' ? '只记录（不影响选牌）' : '影响选牌'
  }`;
}

function mountHashLine(snapshot: MountSnapshot | null): string {
  const hash = snapshot?.configurationHash;
  return hash ? `${hash.slice(0, 15)}…` : '—';
}

function mountMarkdownLine(snapshot: MountSnapshot | null, fallback: string): string {
  if (!snapshot) return fallback;
  return `策略 ${mountStrategyLine(snapshot, fallback)}；信号 ${mountSignalLine(snapshot, fallback)}；配置哈希 ${mountHashLine(snapshot)}`;
}

function downloadJson(): void {
  const value = exportReport();
  if (!value) return;
  const meta = exportMeta();
  const payload = {
    schemaVersion: 'single-deal-training/v1',
    suiteSeed: meta.suiteSeed,
    config: {
      deals: meta.deals,
      systemA: meta.systemA,
      systemB: meta.systemB,
      strategyMountA: meta.strategyMountA,
      strategyMountB: meta.strategyMountB,
      signalMountA: meta.signalMountA,
      signalMountB: meta.signalMountB,
      lightingMode: meta.lightingMode,
      fastFinish: meta.fastFinish,
      mountSnapshots: { A: meta.mountA, B: meta.mountB },
      signalDifference: signalDifference.value,
    },
    report: value,
  };
  download(
    `${JSON.stringify(payload, null, 2)}\n`,
    `single-deal-training-${safeFilePart(meta.suiteSeed)}.json`,
    'application/json;charset=utf-8',
  );
}

function downloadMarkdown(): void {
  const value = exportReport();
  if (!value) return;
  const meta = exportMeta();
  const frozen = [
    '## 冻结挂载配置',
    '',
    `- A 系统：${mountMarkdownLine(meta.mountA, `${meta.strategyMountA} + ${meta.signalMountA}`)}`,
    `- B 系统：${mountMarkdownLine(meta.mountB, `${meta.strategyMountB} + ${meta.signalMountB}`)}`,
    `- 差异归因：${signalDifference.value ? '本次 A/B 差异包含信号系统差异，不能解读为纯策略强度差。' : 'A/B 使用相同信号挂载，差异仅来自策略与座位。'}`,
    '',
    '---',
    '',
  ].join('\n');
  download(
    frozen + formatDealMirrorReport(value),
    `single-deal-training-${safeFilePart(meta.suiteSeed)}.md`,
    'text/markdown;charset=utf-8',
  );
}

function suggestSystemId(name: string): string {
  const store = getStrategySystemStore();
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .replace(/-+$/g, '')
      .slice(0, 40) || 'system';
  const base = `trained.${slug}`.slice(0, 64);
  if (!store.get(base)) return base;
  let index = 2;
  while (store.get(`${base}-${index}`.slice(0, 64))) index += 1;
  return `${base}-${index}`.slice(0, 64);
}

function trainingSource(form: SaveSystemForm): StrategySystemSource {
  const meta = resultMeta.value;
  if (!meta) throw new Error('没有可保存的训练结果');
  return {
    kind: 'TRAINED',
    trainingJobId: `web:${meta.suiteSeed}`,
    suiteSeed: meta.suiteSeed,
    deals: meta.deals,
    systemA: meta.systemA,
    systemB: meta.systemB,
    adoptedSystem: form.adopted,
    deltaDealMean: Number(aggregate.value.deltaDealMean),
    ...(report.value
      ? {
          bootstrapLower: report.value.bootstrap.lower,
          bootstrapUpper: report.value.bootstrap.upper,
        }
      : {}),
  };
}

function openSaveDialog(): void {
  const meta = resultMeta.value;
  if (!meta || results.value.length === 0) return;
  const adopted: AdoptedSystem = aggregate.value.deltaDealMean >= 0 ? 'A' : 'B';
  const adoptedName = adopted === 'A' ? meta.systemA : meta.systemB;
  saveError.value = '';
  saveMessage.value = '';
  saveForm.value = {
    mode: 'new',
    systemId: '',
    name: `训练系统 ${meta.suiteSeed}`,
    description: `由 ${meta.deals} 副单副换位训练生成，采用 ${adoptedName}。`,
    versionLabel: `${meta.deals} 副训练结果`,
    versionDescription:
      `采用 ${adopted === 'A' ? 'A' : 'B'} 系统（${adoptedName}）；` +
      `ΔDeal 均值 ${signedFixed(Number(aggregate.value.deltaDealMean), 3)}。`,
    adopted,
  };
  saveDialogVisible.value = true;
}

watch(
  () => saveForm.value.mode,
  (mode) => {
    saveError.value = '';
    saveMessage.value = '';
    if (mode === 'existing') {
      const target =
        savedSystems.value.find((system) => system.id !== 'o.original') ?? savedSystems.value[0];
      saveForm.value.systemId = target?.id ?? '';
    } else {
      saveForm.value.systemId = '';
    }
  },
);

function closeSaveDialog(): void {
  saveDialogVisible.value = false;
  saveError.value = '';
}

function saveTrainingSystem(): void {
  const meta = resultMeta.value;
  const form = saveForm.value;
  if (!meta) return;
  saveError.value = '';
  saveMessage.value = '';
  try {
    const store = getStrategySystemStore();
    const baseImplementation = form.adopted === 'A' ? meta.systemA : meta.systemB;
    if (form.mode === 'existing') {
      if (!form.systemId) throw new Error('请选择要追加版本的策略系统');
      const existing = store.require(form.systemId);
      const current = latestStrategyVersion(existing);
      const next = store.appendVersion(existing.id, {
        label: form.versionLabel,
        description: form.versionDescription,
        baseImplementation,
        policies: current.policies.map((policy) => ({
          id: policy.id,
          name: policy.name,
          description: policy.description,
          phase: policy.phase,
          enabled: policy.enabled,
          effect: policy.effect,
        })),
        source: trainingSource(form),
      });
      persistStrategySystems();
      saveMessage.value = `已追加到「${existing.name}」v${latestStrategyVersion(next).version}。可在主页的策略系统面板继续编辑。`;
    } else {
      const id = form.systemId.trim() || suggestSystemId(form.name);
      const system = createTrainedStrategySystem({
        systemId: id,
        systemName: form.name,
        systemDescription: form.description,
        versionLabel: form.versionLabel,
        versionDescription: form.versionDescription,
        baseImplementation,
        source: trainingSource(form),
      });
      store.add(system);
      persistStrategySystems();
      saveMessage.value = `已保存「${system.name}」v1（${system.id}）。可在主页按队伍挂载。`;
    }
  } catch (cause) {
    saveError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

onBeforeUnmount(() => {
  cancelRequested.value = true;
});

onDeactivated(() => {
  cancelRequested.value = true;
});
</script>

<template>
  <main class="page-shell training-shell">
    <header class="training-header">
      <button class="ghost-button" type="button" @click="goBack">
        ← 返回主页
      </button>
      <div class="training-title">
        <p class="section-label">TRAINING LAB</p>
        <h1>单副牌训练</h1>
      </div>
    </header>

    <details class="training-guide">
      <summary>
        <span class="guide-title">训练说明</span>
        <span class="guide-subtitle">单副镜像 · A/B 换位 · 本地训练</span>
      </summary>
      <div class="guide-body">
        <p>
          每副牌进行两次完整对局：A/B 交换南北与东西，两次得分差除以 2 得到本副
          <strong>ΔDeal</strong>；训练多副后汇总配对均值、置信区间与风险事件。
        </p>
        <ul class="guide-points">
          <li>固定手牌、同一领出与比分</li>
          <li>两次独立会话，运行时状态互不共享</li>
          <li>A/B 信号挂载不同时，结果包含信号差异</li>
          <li>结果可逐副回放，也可导出 JSON / Markdown</li>
          <li>仅用于本地对照，不写回任何策略包</li>
        </ul>
      </div>
    </details>

    <section class="training-card training-setup">
      <div class="card-heading">
        <h2>训练设置</h2>
      </div>

      <div class="training-setup-grid">
        <section class="training-setup-group">
          <h3>样本规模</h3>
          <label class="training-field">
            <span>训练种子</span>
            <input
              v-model="suiteSeed"
              type="text"
              spellcheck="false"
              :disabled="running"
            >
          </label>
          <div class="sample-actions">
            <button class="ghost-button" type="button" :disabled="running" @click="rerollSuite">
              换一组种子
            </button>
          </div>
          <label class="training-field deal-count-field">
            <span>训练副数（强度）</span>
            <input
              v-model.number="dealCount"
              type="number"
              min="1"
              :max="MAX_DEALS"
              step="1"
              inputmode="numeric"
              :disabled="running"
            >
            <small class="field-hint">1–200 副；每副完整重打两次 52 手</small>
          </label>
        </section>

        <section class="training-setup-group">
          <h3>A/B 对照</h3>
          <div class="ab-config-grid">
            <article class="ab-config-card">
              <header>
                <strong>A 系统</strong>
                <span>
                  策略 {{ strategyDisplayName(mountPreviewA.strategy.strategySystemId) }} · v{{ mountPreviewA.strategy.strategyVersion }}
                </span>
                <span>
                  信号 {{ mountPreviewA.signal.systemName }} · v{{ mountPreviewA.signal.version.version }}
                  · {{ signalModeLabel(mountPreviewA) }}
                </span>
              </header>
              <label class="training-field">
                <span>A 系统策略</span>
                <select v-model="strategyMountA" :disabled="running">
                  <option v-for="option in strategyMountOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label class="training-field">
                <span>A 系统信号</span>
                <select v-model="signalMountA" :disabled="running">
                  <option v-for="option in signalOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
            </article>
            <article class="ab-config-card">
              <header>
                <strong>B 系统</strong>
                <span>
                  策略 {{ strategyDisplayName(mountPreviewB.strategy.strategySystemId) }} · v{{ mountPreviewB.strategy.strategyVersion }}
                </span>
                <span>
                  信号 {{ mountPreviewB.signal.systemName }} · v{{ mountPreviewB.signal.version.version }}
                  · {{ signalModeLabel(mountPreviewB) }}
                </span>
              </header>
              <label class="training-field">
                <span>B 系统策略</span>
                <select v-model="strategyMountB" :disabled="running">
                  <option v-for="option in strategyMountOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
              <label class="training-field">
                <span>B 系统信号</span>
                <select v-model="signalMountB" :disabled="running">
                  <option v-for="option in signalOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </select>
              </label>
            </article>
          </div>
          <div
            v-if="signalDifference || mountPreviewA.error || mountPreviewB.error"
            class="training-mount-summary"
            aria-live="polite"
          >
            <p v-if="signalDifference" class="training-mount-warning">
              本次 A/B 差异包含信号系统差异，结果不能解读为纯策略强度差。
            </p>
            <p v-if="mountPreviewA.error || mountPreviewB.error" class="training-error" role="alert">
              {{ mountPreviewA.error || mountPreviewB.error }}
            </p>
          </div>
        </section>
      </div>

      <details class="training-advanced">
        <summary>高级选项：亮牌、快速收尾与分层</summary>
        <div class="training-advanced-grid">
          <label class="training-field">
            <span>亮牌模式</span>
            <select v-model="lightingMode" :disabled="running">
              <option value="SYSTEM">SYSTEM：各座位策略自行亮牌</option>
              <option value="NONE">NONE：本副不亮牌</option>
            </select>
          </label>
          <label class="training-check">
            <input v-model="fastFinish" type="checkbox" :disabled="running">
            <span>启用快速收尾</span>
          </label>
          <dl class="sample-meta">
            <div>
              <dt>计划分层</dt>
              <dd>
                常规 {{ bucketSummary.regular }} · 阈值 {{ bucketSummary.threshold }} ·
                兜底 {{ bucketSummary.dealLimit }}
              </dd>
            </div>
          </dl>
        </div>
      </details>

      <footer class="training-setup-footer">
        <p class="setup-summary">
          {{ isSingleDeal ? '单副训练' : `计划训练 ${Math.trunc(dealCount) || 0} 副` }}
          · 种子 <code>{{ suiteSeed.trim() || '未填写' }}</code>
        </p>
        <button
          class="primary-button"
          type="button"
          :disabled="!canStart"
          @click="startTraining"
        >
          {{
            running
              ? '训练中…'
              : isSingleDeal
                ? '开始单副训练'
                : `开始训练 ${Math.trunc(dealCount) || 0} 副`
          }}
        </button>
      </footer>
    </section>

    <section class="training-card run-card">
      <div class="card-heading">
        <h2>训练进度与结果</h2>
        <div class="run-actions">
          <button
            v-if="running"
            class="ghost-button"
            type="button"
            @click="requestCancel"
          >
            {{ cancelRequested ? '正在停止…' : '停止训练' }}
          </button>
        </div>
      </div>

      <div v-if="running || results.length > 0" class="progress-wrap" aria-live="polite">
        <div class="progress-label">
          <strong>已完成 {{ completed }} / {{ plannedDeals }} 副</strong>
          <span>{{ progressPercent }}%</span>
        </div>
        <div class="progress-track" role="progressbar" :aria-valuenow="progressPercent" aria-valuemin="0" aria-valuemax="100">
          <i :style="{ width: `${progressPercent}%` }" />
        </div>
        <p v-if="running" class="run-stage">
          <span class="run-spinner" aria-hidden="true" />
          {{ runStage }}
        </p>
        <p v-else-if="elapsedMs !== null" class="run-stage">
          本次训练耗时 {{ (elapsedMs / 1000).toFixed(2) }} 秒
          <template v-if="cancelRequested">（已手动停止，汇总仅包含已完成牌副）</template>
        </p>
      </div>

      <p v-if="error" class="training-error" role="alert">{{ error }}</p>

      <template v-if="results.length > 0">
        <p class="result-meta">{{ resultMetaLabel }}</p>
        <details class="result-mounts">
          <summary>本次冻结的挂载快照</summary>
          <div class="snapshot-block">
            <strong>A 系统</strong>
            <p><span class="snapshot-label">策略</span>{{ mountStrategyLine(resultMeta?.mountA ?? null, resultMeta?.strategyMountA ?? '') }}</p>
            <p><span class="snapshot-label">信号</span>{{ mountSignalLine(resultMeta?.mountA ?? null, resultMeta?.signalMountA ?? '') }}</p>
            <p class="snapshot-hint">
              配置哈希 <code>{{ mountHashLine(resultMeta?.mountA ?? null) }}</code>：挂载配置的指纹，用于判断两次训练/对局是否使用同一套策略与信号配置，不包含手牌与牌局种子。
            </p>
          </div>
          <div class="snapshot-block">
            <strong>B 系统</strong>
            <p><span class="snapshot-label">策略</span>{{ mountStrategyLine(resultMeta?.mountB ?? null, resultMeta?.strategyMountB ?? '') }}</p>
            <p><span class="snapshot-label">信号</span>{{ mountSignalLine(resultMeta?.mountB ?? null, resultMeta?.signalMountB ?? '') }}</p>
            <p class="snapshot-hint">
              配置哈希 <code>{{ mountHashLine(resultMeta?.mountB ?? null) }}</code>：挂载配置的指纹，用于判断两次训练/对局是否使用同一套策略与信号配置，不包含手牌与牌局种子。
            </p>
          </div>
          <p v-if="signalDifference">
            差异归因：A/B 信号挂载不同，结果包含信号系统差异。
          </p>
        </details>
        <div class="summary-grid">
          <div class="summary-card">
            <span>ΔDeal 均值</span>
            <strong :class="{ positive: aggregate.deltaDealMean > 0, negative: aggregate.deltaDealMean < 0 }">
              {{ signedFixed(Number(aggregate.deltaDealMean), 3) }}
            </strong>
            <small>以 A 系统为观察方；正值表示 A 在配对中占优。</small>
          </div>
          <div class="summary-card">
            <span>配对 bootstrap 95% CI</span>
            <strong v-if="report">
              [{{ fixed(report.bootstrap.lower) }}, {{ fixed(report.bootstrap.upper) }}]
            </strong>
            <strong v-else>训练完成后计算</strong>
            <small v-if="report">{{ report.bootstrap.samples.toLocaleString() }} 次重采样，每副为一个配对单位。</small>
            <small v-else>停止后会基于已完成牌副计算。</small>
          </div>
          <div class="summary-card">
            <span>A / B 配对得分</span>
            <strong>{{ signed(aggregate.systemAScoreTotal) }} / {{ signed(aggregate.systemBScoreTotal) }}</strong>
            <small>两次换位后的系统总得分，仅用于本批样本对照。</small>
          </div>
          <div class="summary-card">
            <span>风险事件</span>
            <strong class="compact-value">
              阈值 {{ aggregate.aThresholdSettlements + aggregate.bThresholdSettlements }} ·
              满贯 {{ aggregate.aSlams + aggregate.bSlams }} ·
              破产 {{ aggregate.aBankrupt + aggregate.bBankrupt }}
            </strong>
            <small>A/B 决策 {{ aggregate.aDecisions }} / {{ aggregate.bDecisions }}。</small>
          </div>
        </div>

        <div class="result-table-wrap">
          <table class="result-table">
            <thead>
              <tr>
                <th>#</th>
                <th>局面</th>
                <th>A 得分</th>
                <th>B 得分</th>
                <th>ΔDeal</th>
                <th>事件</th>
                <th>详细回放</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="(pair, index) in results" :key="pair.pairId">
                <tr>
                  <td>{{ index + 1 }}</td>
                  <td>
                    <span class="bucket-badge small">{{ BUCKET_NAMES[trainingBucketForIndex(index)] }}</span>
                    <span class="deal-number">第 {{ pair.context.dealNumber }} 副</span>
                  </td>
                  <td :class="{ positive: pair.systemAScores.total > 0, negative: pair.systemAScores.total < 0 }">
                    {{ signed(pair.systemAScores.total) }}
                  </td>
                  <td :class="{ positive: pair.systemBScores.total > 0, negative: pair.systemBScores.total < 0 }">
                    {{ signed(pair.systemBScores.total) }}
                  </td>
                  <td :class="{ positive: pair.deltaDeal > 0, negative: pair.deltaDeal < 0 }">
                    {{ signedFixed(Number(pair.deltaDeal)) }}
                  </td>
                  <td>
                    <span v-if="pairFlags(pair).length === 0" class="muted">—</span>
                    <span v-for="flag in pairFlags(pair)" :key="flag" class="flag-chip">{{ flag }}</span>
                  </td>
                  <td class="replay-cell">
                    <button
                      class="mini-button"
                      type="button"
                      :aria-expanded="expandedPairKey === pair.pairId"
                      @click="togglePair(pair.pairId)"
                    >
                      {{ expandedPairKey === pair.pairId ? '收起' : '详情' }}
                    </button>
                    <button
                      class="mini-button"
                      type="button"
                      :disabled="running"
                      :title="`回放样本 ${index + 1} 的第一次换位（A 南北）`"
                      @click="replayRun(pair, 0)"
                    >
                      回放①
                    </button>
                    <button
                      class="mini-button"
                      type="button"
                      :disabled="running"
                      :title="`回放样本 ${index + 1} 的第二次换位（B 南北）`"
                      @click="replayRun(pair, 1)"
                    >
                      回放②
                    </button>
                  </td>
                </tr>
                <tr v-if="expandedPairKey === pair.pairId" class="pair-detail-row">
                  <td colspan="7">
                    <div class="pair-detail">
                      <header class="pair-detail-header">
                        <div>
                          <strong>样本 #{{ index + 1 }} · 第 {{ pair.context.dealNumber }} 副</strong>
                          <span>
                            {{ SEAT_NAMES[pair.context.leaderSeat] }}家领出 ·
                            副前 A {{ pair.context.scoresBefore.A }} / B {{ pair.context.scoresBefore.B }} ·
                            本副 ΔDeal {{ signedFixed(Number(pair.deltaDeal)) }}
                          </span>
                        </div>
                        <button class="mini-button" type="button" @click="togglePair(pair.pairId)">
                          收起详情
                        </button>
                      </header>

                      <div class="run-detail-table-wrap">
                        <table class="run-detail-table">
                          <thead>
                            <tr>
                              <th>换位</th>
                              <th>A 得分</th>
                              <th>B 得分</th>
                              <th>分差</th>
                              <th>结算</th>
                              <th>出牌 / 亮牌</th>
                              <th>事件</th>
                              <th>回放</th>
                              <th>备注</th>
                            </tr>
                          </thead>
                          <tbody>
                            <tr v-for="run in runDetails(pair)" :key="run.key">
                              <td><strong>第 {{ run.runIndex + 1 }} 次</strong></td>
                              <td :class="{ positive: run.aScore > 0, negative: run.aScore < 0 }">
                                {{ signed(run.aScore) }}
                              </td>
                              <td :class="{ positive: run.bScore > 0, negative: run.bScore < 0 }">
                                {{ signed(run.bScore) }}
                              </td>
                              <td :class="{ positive: run.aScore > run.bScore, negative: run.aScore < run.bScore }">
                                {{ signed(run.aScore - run.bScore) }}
                              </td>
                              <td>{{ run.settlement }}</td>
                              <td>{{ run.decisions }} / {{ run.lights }}</td>
                              <td>
                                <span v-if="run.flags.length === 0" class="muted">—</span>
                                <span v-for="flag in run.flags" :key="flag" class="flag-chip">{{ flag }}</span>
                              </td>
                              <td>
                                <button
                                  class="mini-button"
                                  type="button"
                                  :disabled="running"
                                  @click="replayRun(pair, run.runIndex)"
                                >
                                  回放{{ run.runIndex === 0 ? '①' : '②' }}
                                </button>
                              </td>
                              <td class="run-note">{{ run.seating }}</td>
                            </tr>
                          </tbody>
                        </table>
                      </div>

                      <div class="detail-hands">
                        <h4>本副原始手牌</h4>
                        <HandsCompass :hands="pair.context.hands" />
                      </div>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>

        <div class="download-actions">
          <button class="primary-button" type="button" @click="openSaveDialog">保存为策略系统</button>
          <button class="ghost-button" type="button" @click="downloadJson">下载训练 JSON</button>
          <button class="ghost-button" type="button" @click="downloadMarkdown">下载 Markdown 报告</button>
        </div>
      </template>

      <div v-else-if="!running" class="empty-result">
        <p>还没有训练结果。开始训练后，这里会显示进度、汇总与逐副回放入口。</p>
      </div>
    </section>

    <div v-if="saveDialogVisible" class="save-system-backdrop" @click.self="closeSaveDialog">
      <section class="save-system-dialog" role="dialog" aria-modal="true" aria-labelledby="save-system-title">
        <header>
          <p class="section-label">TRAINED STRATEGY</p>
          <h2 id="save-system-title">保存为可挂载的策略系统</h2>
          <p>
            保存后可在主页把整个系统挂载到南北队或东西队，也可以同时挂到两边。
            策略系统带版本历史，后续编辑策略会生成新版本。
          </p>
        </header>

        <form @submit.prevent="saveTrainingSystem">
          <label class="save-field">
            <span>保存方式</span>
            <select v-model="saveForm.mode">
              <option value="new">新建策略系统</option>
              <option value="existing">追加到现有系统的新版本</option>
            </select>
          </label>

          <template v-if="saveForm.mode === 'new'">
            <label class="save-field">
              <span>系统名称</span>
              <input v-model="saveForm.name" type="text" maxlength="128" required>
            </label>
            <label class="save-field">
              <span>系统 ID（留空自动生成）</span>
              <input v-model="saveForm.systemId" type="text" spellcheck="false" placeholder="trained.example">
            </label>
            <label class="save-field">
              <span>系统说明</span>
              <textarea v-model="saveForm.description" rows="2" maxlength="512" required />
            </label>
          </template>

          <label v-else class="save-field">
            <span>目标系统</span>
            <select v-model="saveForm.systemId" required>
              <option value="" disabled>请选择系统</option>
              <option v-for="system in savedSystems" :key="system.id" :value="system.id">
                {{ system.name }}（当前 v{{ system.versions[system.versions.length - 1]?.version }}）
              </option>
            </select>
          </label>

          <div class="save-grid">
            <label class="save-field">
              <span>版本名称</span>
              <input v-model="saveForm.versionLabel" type="text" maxlength="128" required>
            </label>
            <label class="save-field">
              <span>采用哪个系统</span>
              <select v-model="saveForm.adopted">
                <option value="A">A 系统（{{ resultMeta?.systemA ?? systemA }}）</option>
                <option value="B">B 系统（{{ resultMeta?.systemB ?? systemB }}）</option>
              </select>
            </label>
          </div>

          <label class="save-field">
            <span>版本说明</span>
            <textarea v-model="saveForm.versionDescription" rows="2" maxlength="512" required />
          </label>

          <p class="save-hint">
            会保存本次训练的种子、副数、A/B 策略配置、ΔDeal 均值与 bootstrap 区间；
            初始策略使用 O 系统的亮牌与出牌清单，权重为零，之后可逐条编辑。
            信号系统挂载只写入训练报告，不会存进策略版本。
          </p>

          <p v-if="saveError" class="save-error" role="alert">{{ saveError }}</p>
          <p v-if="saveMessage" class="save-success" role="status">{{ saveMessage }}</p>

          <footer class="save-actions">
            <button class="primary-button" type="submit">保存策略系统</button>
            <button
              class="ghost-button"
              type="button"
              disabled
              title="信号系统保存入口后续开放；本次信号挂载已记录在训练报告中"
            >
              保存为信号系统（后续开放）
            </button>
            <button class="ghost-button" type="button" @click="closeSaveDialog">
              {{ saveMessage ? '关闭' : '取消' }}
            </button>
          </footer>
        </form>
      </section>
    </div>
  </main>
</template>

<style scoped>
.training-shell {
  padding-top: 18px;
}

.training-header {
  display: flex;
  align-items: center;
  gap: 18px;
  margin-bottom: 22px;
}

.training-title {
  flex: 1;
}

.training-title .section-label {
  margin: 0 0 2px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 800;
  letter-spacing: 0.12em;
}

.training-title h1 {
  margin: 0;
  font-size: clamp(24px, 3.2vw, 34px);
  color: #143b2a;
}

.training-guide {
  margin-bottom: 16px;
  border: 1px solid #dbe4d9;
  border-radius: 12px;
  background: #f6f9f5;
  color: #435449;
}

.training-guide > summary {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 12px 16px;
  cursor: pointer;
}

.training-guide[open] > summary {
  border-bottom: 1px solid #e2e9e1;
}

.guide-title {
  color: #2b5841;
  font-size: 13px;
  font-weight: 800;
}

.guide-subtitle {
  color: var(--muted);
  font-size: 12px;
}

.guide-body {
  padding: 12px 16px 14px;
}

.guide-body p {
  max-width: 820px;
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
}

.guide-points {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
  color: #476052;
  font-size: 12px;
}

.guide-points li::before {
  content: '·';
  margin-right: 6px;
  color: #6a9a7b;
}

.training-setup {
  margin-bottom: 16px;
}

.training-setup-grid {
  display: grid;
  grid-template-columns: minmax(240px, 0.72fr) minmax(0, 1.6fr);
  gap: 18px;
}

.training-setup-group {
  min-width: 0;
  padding: 14px;
  border: 1px solid #e2e9e1;
  border-radius: 12px;
  background: #fbfcfa;
}

.training-setup-group > h3 {
  margin: 0 0 12px;
  color: #2b5841;
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.08em;
}

.ab-config-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.ab-config-card {
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
}

.ab-config-card header {
  display: grid;
  gap: 2px;
  margin-bottom: 10px;
}

.ab-config-card header strong {
  color: #173f2d;
  font-size: 13px;
}

.ab-config-card header span {
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: 10px;
  line-height: 1.5;
}

.ab-config-card .training-field:last-child {
  margin-bottom: 0;
}

.training-advanced {
  margin-top: 14px;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}

.training-advanced > summary {
  color: #2b5841;
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
}

.training-advanced-grid {
  display: grid;
  grid-template-columns: minmax(220px, 0.8fr) minmax(0, 1.2fr);
  gap: 12px 18px;
  margin-top: 12px;
}

.training-advanced-grid .sample-meta {
  margin: 0;
  padding: 0;
  border: 0;
}

.training-card {
  border: 1px solid var(--line);
  border-radius: 16px;
  background: #fff;
  padding: 22px;
  box-shadow: 0 6px 18px #123c2b0a;
}

.training-card h2 {
  margin: 0 0 14px;
  font-size: 19px;
  color: #173f2d;
}

.training-field {
  display: grid;
  gap: 6px;
  margin-bottom: 12px;
  color: #435449;
  font-size: 13px;
  font-weight: 700;
}

.training-field input,
.training-field select {
  min-height: 40px;
  width: 100%;
  border: 1px solid #cfd9d0;
  border-radius: 8px;
  background: #fff;
  color: #24352a;
  padding: 8px 10px;
}

.training-field input:focus-visible,
.training-field select:focus-visible {
  outline: 3px solid #78a989;
  outline-offset: 1px;
}

.deal-count-field {
  margin-top: 14px;
  max-width: 220px;
}

.field-hint {
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
}

.sample-actions,
.download-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 9px;
}

.sample-meta {
  display: grid;
  gap: 7px;
  margin: 16px 0 0;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.sample-meta > div {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  font-size: 13px;
}

.sample-meta dt {
  flex: none;
  color: var(--muted);
}

.sample-meta dd {
  margin: 0;
  color: #24352a;
  font-weight: 700;
  text-align: right;
}

.training-check {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 4px 0 10px;
  color: #435449;
  font-size: 13px;
  font-weight: 700;
}

.training-setup-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.setup-summary {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.setup-summary code {
  color: #2b5841;
  font-family: inherit;
  font-weight: 700;
}

.training-setup-footer .primary-button {
  flex: none;
}

.training-mount-summary {
  margin: 2px 0 14px;
  padding: 10px 12px;
  border: 1px solid #dbe4d9;
  border-radius: 10px;
  background: #f6f9f5;
  color: #435449;
  font-size: 12px;
  line-height: 1.6;
}

.training-mount-summary p {
  margin: 0;
}

.training-mount-summary p + p {
  margin-top: 4px;
}

.training-mount-warning {
  color: #7a5715;
  font-weight: 700;
}

.result-mounts {
  margin: 0 0 14px;
  padding: 9px 12px;
  border: 1px dashed #cbd8cc;
  border-radius: 10px;
  color: #435449;
  font-size: 12px;
  line-height: 1.6;
}

.result-mounts summary {
  cursor: pointer;
  font-weight: 800;
}

.result-mounts p {
  margin: 5px 0 0;
}

.snapshot-block {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #f5f9f5;
}

.snapshot-block > strong {
  display: block;
  color: #2b5841;
  font-size: 11px;
}

.snapshot-label {
  display: inline-block;
  min-width: 36px;
  color: #74857a;
  font-weight: 800;
}

.snapshot-hint {
  color: var(--muted);
}

.snapshot-hint code {
  color: #2b5841;
  font-family: inherit;
  font-weight: 800;
}

.card-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 16px;
}

.card-heading h2 {
  margin-bottom: 0;
}

.bucket-badge {
  flex: none;
  border: 1px solid #c9dfd0;
  border-radius: 999px;
  background: #eef7f0;
  color: #27623e;
  padding: 6px 10px;
  font-size: 12px;
  font-weight: 800;
  white-space: nowrap;
}

.bucket-badge.small {
  padding: 3px 7px;
  font-size: 11px;
}

.run-card {
  margin-bottom: 24px;
}

.run-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 9px;
}

.progress-wrap {
  margin: 0 0 16px;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: #f8faf7;
}

.progress-label {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
  color: #435449;
  font-size: 12px;
}

.progress-label span {
  font-weight: 800;
}

.progress-track {
  height: 9px;
  overflow: hidden;
  border-radius: 999px;
  background: #e2e9df;
}

.progress-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #2f7a51, #6aa97f);
  transition: width 0.18s ease;
}

.run-stage {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 10px 0 0;
  color: #435449;
  font-size: 13px;
  font-weight: 700;
}

.run-spinner {
  width: 15px;
  height: 15px;
  border: 2px solid #cfd9d0;
  border-top-color: #2f7a51;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.training-error {
  margin: 0 0 14px;
  padding: 10px 12px;
  border: 1px solid #eccaca;
  border-radius: 9px;
  background: #fff5f5;
  color: #8b2424;
  font-size: 13px;
  line-height: 1.6;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}

.summary-card {
  display: grid;
  align-content: start;
  gap: 5px;
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 13px;
  background: #f8faf7;
}

.summary-card > span {
  color: var(--muted);
  font-size: 11px;
  font-weight: 800;
}

.summary-card strong {
  color: #173f2d;
  font-size: 25px;
  line-height: 1.15;
}

.summary-card strong.compact-value {
  font-size: 15px;
  line-height: 1.5;
}

.summary-card strong.positive,
.result-table td.positive,
.run-detail-table td.positive {
  color: #a13a2f;
}

.summary-card strong.negative,
.result-table td.negative,
.run-detail-table td.negative {
  color: #1d6b42;
}

.summary-card small {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.55;
}

.result-meta {
  margin: 0 0 10px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}

.pair-detail-row > td {
  padding: 0;
  background: #fbfcfa;
  white-space: normal;
}

.pair-detail {
  display: grid;
  gap: 14px;
  padding: 16px;
  border-top: 1px solid var(--line);
}

.pair-detail-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.pair-detail-header > div {
  display: grid;
  gap: 4px;
}

.pair-detail-header strong {
  color: #173f2d;
  font-size: 14px;
}

.pair-detail-header span {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.run-detail-table-wrap {
  overflow-x: auto;
  border: 1px solid #dce6dc;
  border-radius: 11px;
  background: #fff;
}

.run-detail-table {
  width: 100%;
  min-width: 720px;
  border-collapse: collapse;
  font-size: 12px;
}

.run-detail-table th,
.run-detail-table td {
  padding: 8px 10px;
  border-bottom: 1px solid #e8eee8;
  text-align: left;
  vertical-align: middle;
  white-space: nowrap;
}

.run-detail-table th {
  background: #f4f8f3;
  color: #435449;
  font-size: 10px;
  letter-spacing: 0.03em;
}

.run-detail-table tr:last-child td {
  border-bottom: 0;
}

.run-detail-table td.positive,
.run-detail-table td.negative {
  font-weight: 800;
}

.run-detail-table .run-note {
  color: var(--muted);
  white-space: normal;
}

.detail-hands {
  display: grid;
  gap: 9px;
}

.detail-hands h4 {
  margin: 0;
  color: #2b5841;
  font-size: 12px;
}

.result-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--line);
  border-radius: 12px;
}

.result-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.result-table th,
.result-table td {
  padding: 9px 11px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: middle;
  white-space: nowrap;
}

.result-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: #f4f8f3;
  color: #435449;
  font-size: 11px;
  letter-spacing: 0.03em;
}

.result-table tr:last-child td {
  border-bottom: 0;
}

.result-table td.positive {
  font-weight: 800;
}

.result-table td.negative {
  font-weight: 800;
}

.deal-number {
  margin-left: 6px;
  color: var(--muted);
  font-size: 11px;
}

.flag-chip {
  display: inline-block;
  margin-right: 4px;
  border: 1px solid #ecd8a8;
  border-radius: 999px;
  background: #fff9e9;
  color: #805b14;
  padding: 2px 7px;
  font-size: 10px;
  font-weight: 800;
}

.muted {
  color: var(--muted);
}

.replay-cell {
  display: flex;
  gap: 5px;
}

.mini-button {
  min-height: 28px;
  border: 1px solid #9fbea9;
  border-radius: 7px;
  background: #edf6ef;
  color: #1d533c;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 800;
  cursor: pointer;
}

.mini-button:hover:not(:disabled) {
  border-color: #2f7a51;
  background: #dcece1;
}

.download-actions {
  margin-top: 16px;
}

.empty-result {
  border: 1px dashed #cfd9d0;
  border-radius: 12px;
  padding: 22px;
  background: #fbfcfa;
  color: var(--muted);
  font-size: 13px;
  text-align: center;
}

.empty-result p {
  margin: 0;
}

@media (max-width: 1100px) {
  .summary-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 900px) {
  .training-setup-grid,
  .training-advanced-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .training-header {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .training-setup-footer {
    align-items: stretch;
    flex-direction: column;
  }

  .card-heading {
    flex-direction: column;
  }

  .ab-config-grid,
  .summary-grid {
    grid-template-columns: 1fr;
  }
}

.save-system-backdrop {
  position: fixed;
  z-index: 120;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: #102b1ecd;
}

.save-system-dialog {
  width: min(620px, 100%);
  max-height: calc(100vh - 40px);
  overflow: auto;
  padding: 24px;
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 24px 60px #06170e55;
}

.save-system-dialog h2 {
  margin: 4px 0 8px;
  color: #143b2a;
  font-size: 23px;
}

.save-system-dialog header p {
  margin: 0 0 14px;
  color: #5d6f63;
  font-size: 13px;
  line-height: 1.65;
}

.save-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-bottom: 11px;
  color: #42564a;
  font-size: 12px;
  font-weight: 700;
}

.save-field input,
.save-field select,
.save-field textarea {
  padding: 8px 10px;
  border: 1px solid #ccd9cd;
  border-radius: 8px;
  background: #fff;
  color: #1f3a2a;
  font: inherit;
  font-weight: 400;
}

.save-field textarea {
  resize: vertical;
}

.save-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
}

.save-hint {
  margin: 4px 0 12px;
  padding: 9px 11px;
  border-left: 3px solid #3d7a53;
  background: #f1f7f2;
  color: #476052;
  font-size: 12px;
  line-height: 1.6;
}

.save-error {
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #fdecec;
  color: #8b2525;
  font-size: 12px;
}

.save-success {
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: #e7f3ea;
  color: #1f5b37;
  font-size: 12px;
}

.save-actions {
  display: flex;
  justify-content: flex-end;
  gap: 9px;
  margin-top: 6px;
}

.download-actions .primary-button {
  min-height: 42px;
}
</style>
