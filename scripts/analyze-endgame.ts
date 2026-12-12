import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  SEATS,
  cardLabel,
  type Seat,
} from '@card-platform/pig-domain';
import {
  createStrategySession,
  resolveStrategyImplementation,
  type StrategyImplementation,
} from '@card-platform/pig-strategy';
import {
  buildTrainingDealContext,
  collectEndgameCounterfactuals,
  endgameObservationLabel,
  summarizeEndgameObservations,
  type ClusterBootstrapSummary,
  type EndgameGroup,
  type EndgameObservation,
  type SeatSessionFactories,
} from '@card-platform/pig-trainer';

const DEFAULT_DEALS = 30;
const DEFAULT_OUT = 'reports';
const DEFAULT_SUITE = 'endgame-v15';
const DEFAULT_MAX_HAND = 3;
const DEFAULT_MIN_SUPPORT = 20;
const DEFAULT_BOOTSTRAP = 2_000;

interface Args {
  readonly deals: number;
  readonly out: string;
  readonly suite: string;
  readonly strategy: StrategyImplementation;
  readonly lighting: 'SYSTEM' | 'NONE';
  readonly maxHand: number;
  readonly minSupport: number;
  readonly bootstrap: number;
  readonly maxAlternatives: number | null;
}

function parseArgs(argv: readonly string[]): Args {
  let deals = DEFAULT_DEALS;
  let out = DEFAULT_OUT;
  let suite = DEFAULT_SUITE;
  let strategy: StrategyImplementation = 'v15-core';
  let lighting: 'SYSTEM' | 'NONE' = 'SYSTEM';
  let maxHand = DEFAULT_MAX_HAND;
  let minSupport = DEFAULT_MIN_SUPPORT;
  let bootstrap = DEFAULT_BOOTSTRAP;
  let maxAlternatives: number | null = null;

  for (const arg of argv) {
    if (arg.startsWith('--deals=')) {
      deals = Number(arg.slice('--deals='.length));
    } else if (arg.startsWith('--out=')) {
      out = arg.slice('--out='.length);
    } else if (arg.startsWith('--suite=')) {
      suite = arg.slice('--suite='.length);
    } else if (arg.startsWith('--strategy=')) {
      strategy = resolveStrategyImplementation(arg.slice('--strategy='.length));
    } else if (arg.startsWith('--lighting=')) {
      const value = arg.slice('--lighting='.length);
      if (value !== 'SYSTEM' && value !== 'NONE') {
        throw new RangeError('--lighting must be SYSTEM or NONE');
      }
      lighting = value;
    } else if (arg.startsWith('--max-hand=')) {
      maxHand = Number(arg.slice('--max-hand='.length));
    } else if (arg.startsWith('--min-support=')) {
      minSupport = Number(arg.slice('--min-support='.length));
    } else if (arg.startsWith('--bootstrap=')) {
      bootstrap = Number(arg.slice('--bootstrap='.length));
    } else if (arg.startsWith('--max-alternatives=')) {
      maxAlternatives = Number(arg.slice('--max-alternatives='.length));
    } else if (arg === '--help' || arg === '-h') {
      process.stdout.write(HELP);
      process.exit(0);
    } else {
      throw new RangeError(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isSafeInteger(deals) || deals < 1) {
    throw new RangeError('--deals must be a positive integer');
  }
  if (suite.trim().length === 0) {
    throw new RangeError('--suite must not be empty');
  }
  if (!Number.isSafeInteger(maxHand) || maxHand < 1 || maxHand > 13) {
    throw new RangeError('--max-hand must be an integer between 1 and 13');
  }
  if (!Number.isSafeInteger(minSupport) || minSupport < 1) {
    throw new RangeError('--min-support must be a positive integer');
  }
  if (!Number.isSafeInteger(bootstrap) || bootstrap < 1) {
    throw new RangeError('--bootstrap must be a positive integer');
  }
  if (
    maxAlternatives !== null &&
    (!Number.isSafeInteger(maxAlternatives) || maxAlternatives < 1)
  ) {
    throw new RangeError('--max-alternatives must be a positive integer');
  }
  return {
    deals,
    out,
    suite,
    strategy,
    lighting,
    maxHand,
    minSupport,
    bootstrap,
    maxAlternatives,
  };
}

const HELP = `用法：npm run train:endgame -- [选项]

分析每个牌副最后 N 张手牌时的出牌决策：先记录当前策略的决策，
再在同一局面强制改打每一张其他合法牌，比较最终结算。

选项：
  --deals=30             牌副数（默认 30）
  --out=reports          输出目录（默认 reports）
  --suite=endgame-v15    确定性牌副种子前缀（默认 endgame-v15）
  --strategy=v15-core    策略实现：v15-core 或 baseline
  --lighting=SYSTEM      亮牌来源：SYSTEM 或 NONE
  --max-hand=3           手牌数不超过该值时视为残局（默认 3）
  --min-support=20       报告分组的最少观测数（默认 20）
  --bootstrap=2000       聚类 bootstrap 重采样次数（默认 2000）
  --max-alternatives=    每个决策最多比较多少张替代牌（默认全部）
`;

function sessionFactories(implementation: StrategyImplementation): SeatSessionFactories {
  return Object.fromEntries(
    SEATS.map((seat) => [
      seat,
      () => createStrategySession(null, implementation),
    ]),
  ) as Record<Seat, () => ReturnType<typeof createStrategySession>>;
}

function percent(value: number, total: number): string {
  if (total === 0) return '—';
  return `${((value / total) * 100).toFixed(1)}%`;
}

function formatInterval(summary: ClusterBootstrapSummary): string {
  return `[${summary.lower.toFixed(1)}, ${summary.upper.toFixed(1)}]`;
}

function summaryRow(
  label: string,
  summary: ClusterBootstrapSummary,
): string {
  return `| ${label} | ${summary.observations} | ${summary.clusters} | ` +
    `${summary.estimate.toFixed(1)} | ${formatInterval(summary)} | ` +
    `${percent(summary.positives, summary.observations)} / ` +
    `${percent(summary.zeros, summary.observations)} / ` +
    `${percent(summary.negatives, summary.observations)} |`;
}

function groupTable(
  groups: readonly EndgameGroup[],
  dimension: string,
  minSupport: number,
): string[] {
  const rows = groups
    .filter((group) => group.dimension === dimension)
    .filter((group) => group.summary.observations >= minSupport)
    .sort((left, right) =>
      right.summary.estimate - left.summary.estimate ||
      right.summary.observations - left.summary.observations
    );
  if (rows.length === 0) {
    return [`_没有达到 ${minSupport} 条观测的分组。_`, ''];
  }
  return [
    '| 分组 | 观测数 | 牌副数 | 平均 Δ本队终分 | 95% CI | 正 / 零 / 负 |',
    '|---|---:|---:|---:|---|---:|',
    ...rows.map((group) => summaryRow(group.key, group.summary)),
    '',
  ];
}

function overallVerdict(
  summary: ClusterBootstrapSummary,
  deals: number,
): string {
  if (summary.observations === 0) {
    return '没有可比较的残局决策，当前无法判断。';
  }
  if (deals < 100 || summary.clusters < 30) {
    return '样本量不足，暂不作方向性结论。';
  }
  if (summary.lower > 0) {
    return '在固定后续策略下，替代牌整体优于原选择。';
  }
  if (summary.upper < 0) {
    return '在固定后续策略下，替代牌整体劣于原选择。';
  }
  return '在固定后续策略下，替代牌与原选择的整体差异无法与 0 区分。';
}

function formatReport(input: {
  readonly args: Args;
  readonly deals: number;
  readonly endgameDecisions: number;
  readonly decisions: number;
  readonly observations: readonly EndgameObservation[];
}): string {
  const { args, deals, decisions, endgameDecisions, observations } = input;
  const summary = summarizeEndgameObservations(observations, {
    bootstrap: { samples: args.bootstrap, seed: `${args.suite}/endgame-bootstrap/v1` },
  });
  const warnings: string[] = [
    '- 这是**一步反事实**：只改变目标决策，之后仍按原策略打，不代表后续最优。',
    '- 观测按牌副聚类做 bootstrap；同一牌副的多个决策不是独立样本。',
    '- 分组结果是探索性线索，不是已经验证过的打法规则；未做多重比较校正。',
    '- 平均 Δ 是本队最终分的变化；正数只表示在这个固定后续策略下更好。',
  ];
  if (deals < 100) {
    warnings.push(`- 当前只有 ${deals} 副牌，样本量不足以下正式结论。`);
  }
  if (summary.overall.clusters < 30) {
    warnings.push(`- 当前只有 ${summary.overall.clusters} 个牌副聚类，置信区间仍会很宽。`);
  }
  if (summary.overall.observations === 0) {
    warnings.push('- 没有找到可比较的残局决策；可尝试增大 --max-hand 或牌副数。');
  }

  const lines = [
    `# 残局反事实分析：${args.suite}`,
    '',
    '> 这不是自动训练或参数搜索。它固定一套现有策略，在相同牌副、相同局面上',
    '> 只改一个出牌动作，观察最终结算变化，用来发现值得进一步验证的候选规律。',
    '',
    '## 结论',
    '',
    `- **总体判断**：${overallVerdict(summary.overall, deals)}`,
    `- **样本**：${deals} 副牌 / ${summary.overall.clusters} 个牌副聚类 / ` +
      `${summary.overall.observations} 条反事实观测。`,
    `- **总体均值**：平均 Δ本队终分 ${summary.overall.estimate.toFixed(1)}，` +
      `95% CI ${formatInterval(summary.overall)}。`,
    '- **适用边界**：只说明“在这一步替换、之后仍按原策略打”的结果；' +
      '不能说明替代牌全局最优，也不能直接写入线上策略。',
    '',
    '## 运行参数',
    '',
    '| 参数 | 值 |',
    '|---|---|',
    `| 策略实现 | ${args.strategy} |`,
    `| 亮牌来源 | ${args.lighting} |`,
    `| 牌副数 | ${deals} |`,
    `| 残局定义 | 手牌 ≤ ${args.maxHand} 张 |`,
    `| 全副决策数 | ${decisions} |`,
    `| 残局决策数 | ${endgameDecisions} |`,
    `| 反事实观测数 | ${observations.length} |`,
    `| 分组最少支持数 | ${args.minSupport} |`,
    `| Bootstrap 次数 | ${args.bootstrap} |`,
    '',
    '## 总体结果',
    '',
    '| 指标 | 值 |',
    '|---|---:|',
    `| 观测数 | ${summary.overall.observations} |`,
    `| 牌副聚类数 | ${summary.overall.clusters} |`,
    `| 平均 Δ本队终分 | ${summary.overall.estimate.toFixed(3)} |`,
    `| 95% CI | ${formatInterval(summary.overall)} |`,
    `| 正 / 零 / 负 | ${summary.overall.positives} / ${summary.overall.zeros} / ${summary.overall.negatives} |`,
    `| 最小 / 最大 Δ | ${summary.overall.minimum.toFixed(1)} / ${summary.overall.maximum.toFixed(1)} |`,
    '',
    '## 按出牌位置',
    '',
    ...groupTable(summary.groups, 'position', args.minSupport),
    '## 按比分压力',
    '',
    ...groupTable(summary.groups, 'scorePressure', args.minSupport),
    '## 按墩数',
    '',
    ...groupTable(summary.groups, 'trickNumber', args.minSupport),
    '## 按位置 × 比分压力',
    '',
    ...groupTable(summary.groups, 'position×scorePressure', args.minSupport),
    '## 按替代牌类型',
    '',
    ...groupTable(summary.groups, 'alternativeKind', args.minSupport),
    '## 观测样例',
    '',
    '| 场面 | 原选择 | 替代 | Δ本队终分 | 原结算 | 替代结算 |',
    '|---|---|---|---:|---|---|',
    ...observations
      .slice()
      .sort((left, right) => Math.abs(right.deltaTeamScore) - Math.abs(left.deltaTeamScore))
      .slice(0, 12)
      .map((observation) =>
        `| ${endgameObservationLabel(observation)} | ` +
        `${cardLabel(observation.baselineCard)} | ` +
        `${cardLabel(observation.alternativeCard)} | ` +
        `${observation.deltaTeamScore.toFixed(1)} | ` +
        `${observation.baselineOutcome.settlement?.reason ?? '—'} | ` +
        `${observation.alternativeOutcome.settlement?.reason ?? '—'} |`
      ),
    '',
    '## 读数边界',
    '',
    ...warnings,
    '',
    '## 下一步',
    '',
    '1. 先用更大的 `--deals` 和独立 `--suite` 重跑，确认分组方向是否稳定。',
    '2. 把稳定的“条件 → 动作”写成候选规则，而不是直接写死到线上策略。',
    '3. 用换位 A/B 和独立验证集复核，再决定是否进入策略系统的新版本。',
  ];
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(args.out, { recursive: true });
  const sessions = sessionFactories(args.strategy);
  const observations: EndgameObservation[] = [];
  const decisions: unknown[] = [];
  let decisionCount = 0;
  let endgameDecisionCount = 0;

  for (let index = 0; index < args.deals; index += 1) {
    const context = await buildTrainingDealContext({
      suiteSeed: args.suite,
      index,
    });
    const dealId = `${args.suite}:${index}`;
    const collection = await collectEndgameCounterfactuals({
      setup: {
        dealId,
        hands: context.hands,
        leaderSeat: context.leaderSeat,
        leaderSource: context.leaderSource,
        scoresBefore: context.scoresBefore,
        totalPigHeads: context.totalPigHeads,
        wins: context.wins,
        roundNumber: context.roundNumber,
        dealNumber: context.dealNumber,
        dealLimit: context.dealLimit,
      },
      sessions,
      lightingMode: args.lighting,
      fastFinish: false,
      seed: context.seed,
      criteria: { maxHandCards: args.maxHand },
      ...(args.maxAlternatives === null
        ? {}
        : { maxAlternatives: args.maxAlternatives }),
    });

    decisionCount += collection.trace.decisions.length;
    const endgameDecisions = collection.trace.decisions.filter(
      (decision) => decision.hand.length <= args.maxHand,
    );
    endgameDecisionCount += endgameDecisions.length;
    for (const decision of collection.trace.decisions) {
      decisions.push({
        kind: 'decision',
        dealId,
        endgame: decision.hand.length <= args.maxHand,
        decision,
      });
    }
    observations.push(...collection.observations);

    if ((index + 1) % 5 === 0 || index + 1 === args.deals) {
      process.stdout.write(
        `  ${index + 1}/${args.deals} 副，残局决策 ${endgameDecisionCount}，` +
        `反事实观测 ${observations.length}\n`,
      );
    }
  }

  const report = formatReport({
    args,
    deals: args.deals,
    decisions: decisionCount,
    endgameDecisions: endgameDecisionCount,
    observations,
  });
  const summary = summarizeEndgameObservations(observations, {
    bootstrap: { samples: args.bootstrap, seed: `${args.suite}/endgame-bootstrap/v1` },
  });
  const payload = {
    schemaVersion: 'endgame-counterfactual/v1',
    suite: args.suite,
    createdAt: new Date().toISOString(),
    strategy: args.strategy,
    lighting: args.lighting,
    deals: args.deals,
    maxHandCards: args.maxHand,
    minSupport: args.minSupport,
    bootstrapSamples: args.bootstrap,
    counts: {
      decisions: decisionCount,
      endgameDecisions: endgameDecisionCount,
      observations: observations.length,
    },
    summary,
    observations,
  };

  const markdownPath = resolve(args.out, `endgame-analysis-${args.suite}.md`);
  const jsonPath = resolve(args.out, `endgame-analysis-${args.suite}.json`);
  const decisionsPath = resolve(args.out, `endgame-decisions-${args.suite}.jsonl`);
  const observationsPath = resolve(args.out, `endgame-observations-${args.suite}.jsonl`);
  await Promise.all([
    writeFile(markdownPath, `${report}\n`, 'utf8'),
    writeFile(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8'),
    writeFile(
      decisionsPath,
      `${decisions.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
      'utf8',
    ),
    writeFile(
      observationsPath,
      `${observations.map((observation) => JSON.stringify({
        kind: 'counterfactual',
        ...observation,
        chosenLabel: cardLabel(observation.baselineCard),
        alternativeLabel: cardLabel(observation.alternativeCard),
      })).join('\n')}\n`,
      'utf8',
    ),
  ]);

  process.stdout.write([
    '',
    `[${args.suite}]`,
    `  deals: ${args.deals}`,
    `  decisions: ${decisionCount} (endgame ${endgameDecisionCount})`,
    `  counterfactual observations: ${observations.length}`,
    `  mean Δteam score: ${summary.overall.estimate.toFixed(3)} ` +
      `[${summary.overall.lower.toFixed(1)}, ${summary.overall.upper.toFixed(1)}]`,
    `  markdown: ${markdownPath}`,
    `  json: ${jsonPath}`,
    `  decisions: ${decisionsPath}`,
    `  observations: ${observationsPath}`,
    '',
  ].join('\n'));
}

await main();
