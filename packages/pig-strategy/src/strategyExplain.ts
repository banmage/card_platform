import {
  KEY_CARD_NAMES,
  cardLabel,
  type CardCode,
} from '@card-platform/pig-domain';
import {
  completeParameters,
  resolveEffectiveConfig,
  type Expr,
  type Filter,
  type IntegerParamSpec,
  type LoadedPackage,
  type Parameters,
  type PhasePolicy,
  type ProfileRevision,
  type ScoreTerm,
} from '@card-platform/strategy-runtime';
import {
  DEFAULT_STRATEGY_IMPLEMENTATION,
  type StrategyImplementation,
} from './strategySession';

/**
 * Human-readable projection of the strategy that actually runs in phase 1.
 *
 * The projection is deliberately split into three layers so users can audit
 * what is a rule-derived baseline, what comes from the selected package, and
 * what the user changed in a Profile. It never claims that the declarative
 * policy interpreter is active: per ADR-0002 only the parameter adapter runs
 * in this phase, while policy.json is validated and frozen.
 */

export type StrategyParameterSource = 'DEFAULT' | 'PRESET' | 'PROFILE';

export interface ParameterMeta {
  label: string;
  description: string;
  describeValue(value: number): string;
}

export interface ExplainedParameter {
  name: string;
  label: string;
  description: string;
  valueDescription: string;
  packageDefault: number;
  presetValue?: number;
  effectiveValue: number;
  minimum?: number;
  maximum?: number;
  rangeLabel: string;
  source: StrategyParameterSource;
  sourceLabel: string;
  changedFromBaseline: boolean;
}

export interface ExplainedPolicyRule {
  id: string;
  kind: 'filter' | 'scoreTerm';
  phase: string;
  phaseLabel: string;
  label: string;
  when: string;
  effect: string;
  weight: string;
  weightParam?: string;
  weightParamValue?: number;
  activeInPhaseOne: false;
}

export interface ExplainedRuleToggle {
  id: string;
  label: string;
  enabled: boolean;
  source: 'DEFAULT' | 'PROFILE';
}

export interface ExplainedPolicy {
  rules: ExplainedPolicyRule[];
  executionNote: string;
}

export interface BaselinePrinciple {
  title: string;
  detail: string;
  ruleRefs: readonly string[];
}

export interface BaselineStrategyExplanation {
  lighting: readonly BaselinePrinciple[];
  playing: readonly BaselinePrinciple[];
  safeguards: readonly BaselinePrinciple[];
}

export interface StrategyExplanation {
  parameters: ExplainedParameter[];
  policy: ExplainedPolicy;
  ruleToggles: ExplainedRuleToggle[];
  effectiveParameters: Parameters;
  effectiveRuleToggles: Record<string, boolean>;
}

export interface StrategyImplementationInfo {
  id: StrategyImplementation;
  label: string;
  executionModel: 'PARAMETER_ADAPTER' | 'NATIVE_V15_CORE';
  isDefault: boolean;
  summary: string;
}

export interface V15LiteExplanation {
  statusLabel: string;
  warning: string;
  activeRules: readonly string[];
  deferredRules: readonly string[];
  signalPolicy: string;
}

export interface StrategyImplementationExplanation {
  defaultImplementation: StrategyImplementation;
  notice: string;
  implementations: readonly StrategyImplementationInfo[];
  v15Lite: V15LiteExplanation;
}

const PARAMETER_META: Readonly<Record<string, ParameterMeta>> = Object.freeze({
  'light.pig': {
    label: '补充亮猪',
    description: '在规则基线之外，追加亮出猪 ♠Q 的倾向。',
    describeValue: (value) =>
      value <= 0
        ? '不额外亮猪；是否亮猪完全由规则基线判断。'
        : `补充权重 ${value}；只要大于等于 1，即使规则基线不建议也会亮猪。`,
  },
  'light.sheep': {
    label: '补充亮羊',
    description: '在规则基线之外，追加亮出羊 ♦J 的倾向。',
    describeValue: (value) =>
      value <= 0
        ? '不额外亮羊；是否亮羊完全由规则基线判断。'
        : `补充权重 ${value}；只要大于等于 1，即使规则基线不建议也会亮羊。`,
  },
  'light.transformer': {
    label: '补充亮变',
    description: '在规则基线之外，追加亮出变压器 ♣10 的倾向。',
    describeValue: (value) =>
      value <= 0
        ? '不额外亮变压器；规则基线不会主动亮变压器。'
        : `补充权重 ${value}；只要大于等于 1，即使规则基线不建议也会亮变压器。`,
  },
  'light.heartA': {
    label: '补充亮红',
    description: '在规则基线之外，追加亮出红桃 A 的倾向。',
    describeValue: (value) =>
      value <= 0
        ? '不额外亮红桃 A；是否亮红完全由规则基线判断。'
        : `补充权重 ${value}；只要大于等于 1，即使规则基线不建议也会亮红桃 A。`,
  },
  'play.preserveKeyCards': {
    label: '保留关键牌',
    description: '调整猪、羊、变压器、红桃 A 在出牌排序中的保留强度。',
    describeValue: (value) =>
      value <= 0
        ? '不额外保护关键牌。'
        : `关键牌保护权重 ${value}；数值越大，越倾向把关键牌留到后面。`,
  },
  'play.preferLowerRank': {
    label: '优先低牌',
    description: '调整同等级候选牌中先出小牌的强度。',
    describeValue: (value) =>
      value <= 0
        ? '不额外偏好低牌，只使用基线排序。'
        : `低牌优先系数 ×${(1 + value / 5).toFixed(2)}；数值越大，越倾向先出小牌。`,
  },
  'play.dumpPenalty': {
    label: '主动弃罚分牌',
    description: '调整非搭档领先时主动打出猪或红桃等罚分牌的倾向。',
    describeValue: (value) =>
      value <= 0
        ? '不额外倾泻罚分牌。'
        : `罚分牌倾泻权重 ${value}；数值越大，越倾向在非搭档领先时打出猪或红桃。`,
  },
});

const RULE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'L.empty': '不亮（空选项）',
  'L.sheep': '亮羊',
  'L.pig': '亮猪',
  'L.transformer': '亮变压器',
  'L.heartA': '亮红桃 A',
  'P.partner': '搭档领先时保留关键牌',
  'P.dump': '非搭档领先时倾泻罚分牌',
  'P.leadLow': '领出时优先低牌',
});

const FEATURE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'card.suit': '该牌花色',
  'card.rank': '该牌点数',
  'card.isLeadSuit': '该牌属于领出花色',
  'card.isKeyCard': '该牌是猪、羊、变压器或红桃 A',
  'card.basePenaltyValue': '该牌基础计分价值',
  'card.penaltyValue': '该牌计分价值',
  'option.isEmpty': '候选为“不亮”',
  'option.size': '候选数量',
  'option.containsKeyCard': '候选包含指定关键牌',
  'option.containsCard': '候选包含指定牌',
  'option.penaltyValue': '候选计分价值',
  'hand.countInSuit': '手中该花色张数',
  'hand.isVoidInSuit': '手中该花色缺门',
  'hand.isVoidInLeadSuit': '手中领出花色缺门',
  'hand.count': '手牌张数',
  'hand.penaltyCount': '手中计分牌张数',
  'trick.isLeading': '本方领出本墩',
  'trick.position': '本墩位置',
  'trick.leadSuit': '本墩领出花色',
  'trick.hasPenaltyOnTable': '本墩已有计分牌',
  'trick.penaltyValueOnTable': '本墩桌面计分价值',
  'trick.currentWinningRank': '当前赢墩点数',
  'trick.currentWinningSeat': '当前赢墩座位',
  'trick.currentWinningTeam': '当前赢墩队伍',
  'trick.isPartnerWinning': '当前墩由搭档领先',
  'public.playedCountInSuit': '公开已出该花色张数',
  'public.unplayedCountInSuit': '公开未见该花色张数',
  'public.isCardPlayed': '该牌已公开打出',
  'public.redDoubled': '红桃是否已翻倍',
  'public.firstLedSuitStatus': '该花色首引状态',
  'public.revealedLitCount': '已亮关键牌数量',
  'public.collectedPenaltyValue': '公开已收计分价值',
  'score.myTeam': '己方小分',
  'score.oppTeam': '对方小分',
  'round.index': '局号',
  'board.index': '副号',
  'trick.index': '墩号',
});

const PHASE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  LIGHTING: '亮牌阶段',
  PLAYING: '出牌阶段',
});

const SOURCE_LABELS: Readonly<Record<StrategyParameterSource, string>> = Object.freeze({
  DEFAULT: '沿用包默认',
  PRESET: '来自预设',
  PROFILE: '我的自定义',
});

const RULE_EXECUTION_NOTE =
  '本期执行参数化基线适配器：policy.json 中的 filters/scoreTerms 只做结构校验、版本冻结和 checksum 保护，尚未参与实际决策（ADR-0002）。下表用于审核包声明，不代表这些声明式规则已经生效。';

const KEY_CARD_TYPES = [
  { name: '猪', card: '♠Q' },
  { name: '羊', card: '♦J' },
  { name: '变压器', card: '♣10' },
  { name: '红桃 A', card: '♥A' },
] as const;

/**
 * `option.containsKeyCard` uses key-card type indexes 0..3 (see
 * pig.features/1), not raw CardCode values. Keep that distinction visible so
 * an audited policy is not misread as ♠2 for pig.
 */
function keyCardTypeName(type: number): string {
  const entry = KEY_CARD_TYPES[type];
  if (entry) return `${entry.name}（${entry.card}）`;
  return `关键牌类型 ${type}`;
}

function cardCodeName(code: number): string {
  const name = KEY_CARD_NAMES[code as CardCode];
  if (name) return `${name}（${cardLabel(code as CardCode)}）`;
  return cardLabel(code as CardCode);
}

function formatConst(value: number): string {
  return String(value);
}

function formatExpr(expr: Expr): string {
  if ('const' in expr) return formatConst(expr.const);
  if ('param' in expr) return `参数「${parameterLabel(expr.param)}」`;
  if ('op' in expr) {
    const args = expr.args.map(formatExpr);
    switch (expr.op) {
      case 'neg':
        return `−(${args[0] ?? ''})`;
      case 'not':
        return `非(${args[0] ?? ''})`;
      case 'add':
        return `(${args.join(' + ')})`;
      case 'sub':
        return `(${args[0] ?? ''} − ${args[1] ?? ''})`;
      case 'mul':
        return `(${args.join(' × ')})`;
      case 'min':
        return `最小(${args.join('，')})`;
      case 'max':
        return `最大(${args.join('，')})`;
      case 'abs':
        return `绝对值(${args[0] ?? ''})`;
      case 'eq':
        return `${args[0] ?? ''} 等于 ${args[1] ?? ''}`;
      case 'ne':
        return `${args[0] ?? ''} 不等于 ${args[1] ?? ''}`;
      case 'lt':
        return `${args[0] ?? ''} < ${args[1] ?? ''}`;
      case 'le':
        return `${args[0] ?? ''} ≤ ${args[1] ?? ''}`;
      case 'gt':
        return `${args[0] ?? ''} > ${args[1] ?? ''}`;
      case 'ge':
        return `${args[0] ?? ''} ≥ ${args[1] ?? ''}`;
      case 'and':
        return `(${args.join(' 且 ')})`;
      case 'or':
        return `(${args.join(' 或 ')})`;
      case 'in':
        return `(${args[0] ?? ''} 属于 ${args.slice(1).join('、')})`;
      default:
        return `${expr.op}(${args.join('，')})`;
    }
  }
  if (expr.feat === 'option.containsKeyCard' && expr.args?.[0] && 'const' in expr.args[0]) {
    return `候选包含「${keyCardTypeName(expr.args[0].const)}」`;
  }
  if (expr.feat === 'option.containsCard' && expr.args?.[0] && 'const' in expr.args[0]) {
    return `候选包含「${cardCodeName(expr.args[0].const)}」`;
  }
  const label = FEATURE_LABELS[expr.feat] ?? expr.feat;
  if (!expr.args || expr.args.length === 0) return label;
  return `${label}（${expr.args.map(formatExpr).join('，')}）`;
}

export function parameterLabel(name: string, declaredLabel?: string): string {
  const declared = declaredLabel?.trim();
  if (declared) return declared;
  return PARAMETER_META[name]?.label ?? name;
}

export function parameterDescription(name: string): string {
  return PARAMETER_META[name]?.description ?? `包声明的整数参数 ${name}。`;
}

export function describeParameterValue(name: string, value: number): string {
  return PARAMETER_META[name]?.describeValue(value) ?? `当前值为 ${value}。`;
}

function rangeLabel(spec: IntegerParamSpec): string {
  if (spec.enum) return spec.enum.join(' / ');
  const minimum = spec.minimum ?? 0;
  const maximum = spec.maximum;
  return maximum === undefined ? `≥ ${minimum}` : `${minimum} – ${maximum}`;
}

function completePreset(pkg: LoadedPackage, presetName: string | undefined): Parameters | null {
  if (!presetName) return null;
  const preset = pkg.presets[presetName];
  if (!preset) return null;
  return completeParameters(pkg.paramsSchema, preset, `preset ${presetName}`);
}

function buildParameters(
  pkg: LoadedPackage,
  profile: ProfileRevision | null,
): ExplainedParameter[] {
  const packageDefaults = completeParameters(
    pkg.paramsSchema,
    pkg.defaults,
    'config/default.json',
  );
  const presetRaw = profile?.basePreset ? pkg.presets[profile.basePreset] : undefined;
  const preset = completePreset(pkg, profile?.basePreset);
  const baseline: Parameters = { ...packageDefaults, ...(preset ?? {}) };
  const effective = profile ? resolveEffectiveConfig(pkg, profile).parameters : baseline;

  return Object.entries(pkg.paramsSchema.properties).map(([name, spec]) => {
    const packageDefault = packageDefaults[name] ?? spec.default;
    const baselineValue = baseline[name] ?? packageDefault;
    const effectiveValue = effective[name] ?? baselineValue;
    const changedFromBaseline = effectiveValue !== baselineValue;
    const presetOverridesValue = presetRaw !== undefined && Object.hasOwn(presetRaw, name);
    const source: StrategyParameterSource = changedFromBaseline
      ? 'PROFILE'
      : presetOverridesValue
        ? 'PRESET'
        : 'DEFAULT';
    return {
      name,
      label: parameterLabel(name, spec['x-label']),
      description: spec['x-description'] ?? parameterDescription(name),
      valueDescription: describeParameterValue(name, effectiveValue),
      packageDefault,
      ...(preset ? { presetValue: preset[name] ?? packageDefault } : {}),
      effectiveValue,
      ...(spec.minimum !== undefined ? { minimum: spec.minimum } : {}),
      ...(spec.maximum !== undefined ? { maximum: spec.maximum } : {}),
      rangeLabel: rangeLabel(spec),
      source,
      sourceLabel: SOURCE_LABELS[source],
      changedFromBaseline,
    };
  });
}

function describeFilter(filter: Filter, phase: string): ExplainedPolicyRule {
  return {
    id: filter.id,
    kind: 'filter',
    phase,
    phaseLabel: PHASE_LABELS[phase] ?? phase,
    label: filter.note ?? RULE_LABELS[filter.id] ?? filter.id,
    when: formatExpr(filter.when),
    effect: `保留满足条件：${formatExpr(filter.keep)}`,
    weight: '—',
    activeInPhaseOne: false,
  };
}

function describeScoreTerm(
  term: ScoreTerm,
  phase: string,
  effective: Parameters,
): ExplainedPolicyRule {
  const weightParam = typeof term.weight === 'number' ? undefined : term.weight.param;
  const weight = typeof term.weight === 'number'
    ? String(term.weight)
    : `参数「${parameterLabel(weightParam ?? '')}」${
        weightParam !== undefined && effective[weightParam] !== undefined
          ? `（当前 ${effective[weightParam]}）`
          : ''
      }`;
  return {
    id: term.id,
    kind: 'scoreTerm',
    phase,
    phaseLabel: PHASE_LABELS[phase] ?? phase,
    label: term.note ?? RULE_LABELS[term.id] ?? term.id,
    when: term.when ? formatExpr(term.when) : '始终参与',
    effect: `得分项：${formatExpr(term.score)}`,
    weight,
    ...(weightParam ? { weightParam } : {}),
    ...(weightParam !== undefined && effective[weightParam] !== undefined
      ? { weightParamValue: effective[weightParam] }
      : {}),
    activeInPhaseOne: false,
  };
}

function explainPolicy(pkg: LoadedPackage, effective: Parameters): ExplainedPolicy {
  const rules: ExplainedPolicyRule[] = [];
  for (const [phase, phasePolicy] of Object.entries(pkg.policy.phases) as Array<
    [string, PhasePolicy]
  >) {
    for (const filter of phasePolicy.filters ?? []) {
      rules.push(describeFilter(filter, phase));
    }
    for (const term of phasePolicy.scoreTerms ?? []) {
      rules.push(describeScoreTerm(term, phase, effective));
    }
  }
  return { rules, executionNote: RULE_EXECUTION_NOTE };
}

function explainRuleToggles(
  pkg: LoadedPackage,
  profile: ProfileRevision | null,
  effectiveToggles: Record<string, boolean>,
): ExplainedRuleToggle[] {
  return Object.keys(effectiveToggles)
    .sort()
    .map((id) => ({
      id,
      label: RULE_LABELS[id] ?? id,
      enabled: effectiveToggles[id] ?? true,
      // Policy rule ids default to true. A stored `true` is indistinguishable
      // from the package default, so only a non-default false is a user change.
      source: profile?.ruleToggles[id] === false ? 'PROFILE' : 'DEFAULT',
    }));
}

/**
 * Build a complete, audit-friendly explanation of a package plus an optional
 * personalized Profile revision.
 */
export function explainStrategy(
  pkg: LoadedPackage,
  profile: ProfileRevision | null = null,
): StrategyExplanation {
  const config = resolveEffectiveConfig(pkg, profile ?? undefined);
  return {
    parameters: buildParameters(pkg, profile),
    policy: explainPolicy(pkg, config.parameters),
    ruleToggles: explainRuleToggles(pkg, profile, config.ruleToggles),
    effectiveParameters: config.parameters,
    effectiveRuleToggles: config.ruleToggles,
  };
}

export const PARAMETER_CATALOG = PARAMETER_META;

/**
 * Explicit execution-model disclosure for the UI. The package-level
 * `PARAMETER_ADAPTER` capability and the platform-native `NATIVE_V15_CORE`
 * implementation are different axes and must not be conflated.
 */
export const STRATEGY_IMPLEMENTATION_EXPLANATION = {
  defaultImplementation: DEFAULT_STRATEGY_IMPLEMENTATION,
  notice:
    '策略包执行模型仍为参数化适配器；无绑定策略包的平台牌局默认决策实现为原生 V1.5-lite v15-core。' +
    '绑定策略包仍按 baseline + PARAMETER_ADAPTER 执行；baseline 保留为回退与 A/B 基准。' +
    'V1.5-lite 的 PBS/HCE/StateValue/TL 与信号评分仍未生效，不能宣称完整 V1.5。',
  implementations: [
    {
      id: 'baseline',
      label: 'baseline（规则基线 + 包参数）',
      executionModel: 'PARAMETER_ADAPTER',
      isDefault: DEFAULT_STRATEGY_IMPLEMENTATION === 'baseline',
      summary:
        '绑定策略包的默认适配器，同时作为回退与 A/B 基准。执行规则基线、7 个包参数和有限信号证据排序；声明式 filters/scoreTerms 仍不执行。',
    },
    {
      id: 'v15-core',
      label: 'v15-core（V1.5-lite 原生实现）',
      executionModel: 'NATIVE_V15_CORE',
      isDefault: DEFAULT_STRATEGY_IMPLEMENTATION === 'v15-core',
      summary:
        '无绑定策略包的平台牌局默认实现。包含 V1.5 亮牌核心、出牌核心和只记日志的信号系统；PBS/HCE/StateValue/TL 后置。' +
        '100 seed A/B 已通过尾部风险不劣化检查（破产局 1 vs 14），baseline 保留为回退与基准。',
    },
  ],
  v15Lite: {
    statusLabel: 'V1.5-lite（非完整 V1.5）',
    warning:
      'V1.5-lite 只覆盖 Phase 1 已冻结的核心子集。任何“完整 V1.5 已生效”的表述都不准确，' +
      'PBS 采样、HCE 概率校准、StateValue、战术线与信号评分均在后续阶段。',
    activeRules: [
      '亮牌：§5.2 姿态闸门、§7 羊/红/变/猪有序分级与否决层、§4.3.1 脱手概率（卖红/缺门或单张卖猪/单缺四张羊升级）、关键牌组合复核。',
      '出牌：首墩试探、中间张/脱手张、同伴让墩、对手负分不抢、缺门垫牌、末家确定、羊直接落、猪圈保护、濒危避负分、首次红桃领出盖红。',
      '信号：S-01、S-06、S-12、S-13、S-14、S-15、S-22 只生成日志，λ_sig=0。',
    ],
    deferredRules: [
      'PBS 世界采样、ESS/CI、IF-02 PlayerPolicyModel。',
      'HCE 概率校准：P_FULL_HEARTS、P_SLAM、TRAP_DANGER 仅保留静态特征。',
      'SC-01 StateValue、V_strategic、Risk 与剩余货值。',
      'TL-01～04、TacticLedger、残局精确推演。',
      '信号参与评分、软证据与消融后的权重升级。',
    ],
    signalPolicy:
      '信号只写入决策 trace/reason，不改变合法集合、计分、倍率、画头、胜负或候选排序；λ_sig=0。',
  },
} as const satisfies StrategyImplementationExplanation;

/**
 * The rule-derived baseline that always runs underneath every package. This
 * text mirrors `baselineStrategy.ts`; it is intentionally explicit about which
 * parts are rules and which parts are strategy heuristics.
 */
export const BASELINE_STRATEGY_EXPLANATION: BaselineStrategyExplanation = Object.freeze({
  lighting: [
    {
      title: '猪（♠Q）',
      detail:
        '手中只有一张黑桃时优先亮猪，避免窝猪风险；黑桃达到 5 张时轻微倾向亮猪；其余情况不主动亮。',
      ruleRefs: ['R-20', 'R-35'],
    },
    {
      title: '羊（♦J）',
      detail:
        '羊上方至少有两张自持方片控制牌时亮羊；缺少方片控制保护时不主动亮。',
      ruleRefs: ['R-20', 'R-35'],
    },
    {
      title: '红桃 A（♥A）',
      detail: '红桃不超过两张时轻微倾向亮红；红桃较多时不主动亮。',
      ruleRefs: ['R-20', 'R-36'],
    },
    {
      title: '变压器（♣10）',
      detail: '规则基线不对变压器的目标收益作未经证实的预测，因此不主动亮。',
      ruleRefs: ['R-20', 'R-37'],
    },
    {
      title: '包参数补充',
      detail:
        '如果当前绑定的包或 Profile 把某个补充亮牌参数设为 1 或以上，规则基线之外会追加亮出对应关键牌；参数 0 不会抑制规则基线。',
      ruleRefs: ['ADR-0002'],
    },
  ],
  playing: [
    {
      title: '只从合法牌中选择',
      detail:
        '所有候选先由规则引擎构造，策略只能排序和选择，不能打出合法集合之外的牌。',
      ruleRefs: ['R-46', 'R-47'],
    },
    {
      title: '先避免损害己方',
      detail:
        '搭档当前领先时，避免无明确收益地超过搭档；末手能确定收墩归属时，优先选择对己方有利的已知牌分。',
      ruleRefs: ['R-43', 'R-45'],
    },
    {
      title: '再用参数调整排序',
      detail:
        '在安全排序相同的情况下，按低牌优先系数、关键牌保留权重、罚分牌倾泻权重和公开信号证据做有限调整。',
      ruleRefs: ['ADR-0002'],
    },
    {
      title: '公开信息边界',
      detail:
        '策略只使用自己的手牌、公开出牌/收牌、已亮牌、公开分数与合法动作；不读取他人手牌、牌堆顺序或未揭晓亮牌。',
      ruleRefs: ['AC-20'],
    },
  ],
  safeguards: [
    {
      title: '唯一合法牌',
      detail: '轮到某家且合法牌唯一时，规则引擎可直接执行并标记“唯一合法牌”。',
      ruleRefs: ['R-47'],
    },
    {
      title: '执行失败回退',
      detail:
        '策略不可用或输出不合法时，回退到内置基线或规则引擎的安全默认行为，不会让非法动作进入正式对局。',
      ruleRefs: ['PLG-05'],
    },
    {
      title: '本期声明式规则不执行',
      detail:
        'policy.json 的 filters/scoreTerms 在本期只做校验与冻结；实际决策来自规则基线加参数化适配器。',
      ruleRefs: ['ADR-0002'],
    },
  ],
});
