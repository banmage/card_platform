import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  SEATS,
  dealHands,
  findSpade3Owner,
  shuffleWithDealSeed,
  type CardCode,
  type Seat,
  type TeamValues,
} from '@card-platform/pig-domain';
import {
  createStrategySession,
  type StrategyImplementation,
} from '@card-platform/pig-strategy';
import {
  aggregateDealMirrors,
  buildDealMirrorReport,
  formatDealMirrorReport,
  runDealMirror,
  type DealMirrorContext,
  type DealMirrorResult,
} from '@card-platform/pig-trainer';

const DEFAULT_PAIRS = 100;

interface Args {
  readonly pairs: number;
  readonly outputDir: string;
  readonly skipBaseline: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  let pairs = DEFAULT_PAIRS;
  let outputDir = 'reports';
  let skipBaseline = false;
  for (const arg of argv) {
    if (arg.startsWith('--pairs=')) {
      pairs = Number(arg.slice('--pairs='.length));
    } else if (arg.startsWith('--out=')) {
      outputDir = arg.slice('--out='.length);
    } else if (arg === '--skip-baseline') {
      skipBaseline = true;
    } else {
      throw new RangeError(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isSafeInteger(pairs) || pairs < 1) {
    throw new RangeError('--pairs must be a positive integer');
  }
  return { pairs, outputDir, skipBaseline };
}

function dealSeed(suiteOffset: number, index: number): string {
  return (suiteOffset + index).toString(16).padStart(64, '0');
}

function regularScores(index: number): TeamValues {
  return {
    A: ((index * 37) % 1001) - 500,
    B: ((index * 91 + 17) % 1001) - 500,
  };
}

function thresholdScores(index: number): TeamValues {
  return index % 2 === 0
    ? { A: -760 - (index % 200), B: ((index * 13) % 600) - 100 }
    : { A: 760 + (index % 200), B: -(((index * 17) % 600) - 100) };
}

function dealLimitScores(index: number): TeamValues {
  return {
    A: ((index * 53) % 301) - 150,
    B: ((index * 29) % 301) - 150,
  };
}

async function contextFor(index: number, suiteOffset: number): Promise<DealMirrorContext> {
  const seed = dealSeed(suiteOffset, index);
  const hands = dealHands(await shuffleWithDealSeed(seed));
  const bucket = index % 10;
  const samplingBucket = bucket < 5 ? 'REGULAR' : bucket < 9 ? 'THRESHOLD' : 'DEAL_LIMIT';
  const scoresBefore = samplingBucket === 'REGULAR'
    ? regularScores(index)
    : samplingBucket === 'THRESHOLD'
      ? thresholdScores(index)
      : dealLimitScores(index);
  const dealNumber = samplingBucket === 'DEAL_LIMIT'
    ? 20
    : 1 + (index % (samplingBucket === 'REGULAR' ? 15 : 19));
  const leaderSeat: Seat = dealNumber === 1
    ? findSpade3Owner(hands)
    : SEATS[index % SEATS.length];

  return {
    dealId: `mirror-${suiteOffset}-${index}`,
    hands,
    leaderSeat,
    leaderSource: dealNumber === 1 ? 'SPADE_3' : 'INJECTED',
    scoresBefore,
    totalPigHeads: { A: index % 3, B: (index * 2) % 3 },
    wins: { A: (index % 3) * 0.5, B: ((index + 1) % 3) * 0.5 },
    roundNumber: 1 + (index % 5),
    dealNumber,
    dealLimit: 20,
    seed,
  };
}

function sessionFactory(implementation: StrategyImplementation) {
  // The mirror calls this factory for every seat of every run, guaranteeing
  // that no mutable session state crosses seats or mirrored runs.
  return () => createStrategySession(null, implementation);
}

async function runSuite(
  suiteId: string,
  systemAImplementation: StrategyImplementation,
  systemBImplementation: StrategyImplementation,
  pairs: number,
  outputDir: string,
): Promise<{ readonly suiteId: string; readonly reportPath: string; readonly markdownPath: string; readonly results: readonly DealMirrorResult[] }> {
  const systemA = sessionFactory(systemAImplementation);
  const systemB = sessionFactory(systemBImplementation);
  const results: DealMirrorResult[] = [];
  const suiteOffset = suiteId.startsWith('baseline') ? 1_000_000 : 0;

  for (let index = 0; index < pairs; index += 1) {
    const context = await contextFor(index, suiteOffset);
    results.push(await runDealMirror({
      pairId: `${suiteId}:${index}`,
      context,
      systemA,
      systemB,
      lightingMode: 'SYSTEM',
      fastFinish: false,
    }));
    if ((index + 1) % 20 === 0) {
      process.stdout.write(`  ${suiteId}: ${index + 1}/${pairs}\n`);
    }
  }

  const aggregate = aggregateDealMirrors(results);
  const summary = buildDealMirrorReport(suiteId, results, {
    seed: `${suiteId}/bootstrap/v1`,
  });
  const report = {
    schemaVersion: 'deal-mirror-report/v1',
    suiteId,
    createdAt: new Date().toISOString(),
    systems: {
      A: { implementation: systemAImplementation, strategyId: systemAImplementation },
      B: { implementation: systemBImplementation, strategyId: systemBImplementation },
    },
    pairs,
    aggregate,
    bootstrap: summary.bootstrap,
    results,
  };
  const reportPath = resolve(outputDir, `deal-mirror-${suiteId}.json`);
  const markdownPath = resolve(outputDir, `deal-mirror-${suiteId}.md`);
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(
    markdownPath,
    formatDealMirrorReport(summary),
    'utf8',
  );
  return { suiteId, reportPath, markdownPath, results };
}

function printSummary(result: Awaited<ReturnType<typeof runSuite>>): void {
  const { aggregate } = aggregateReport(result.results);
  process.stdout.write([
    `\n[${result.suiteId}]`,
    `  pairs: ${aggregate.pairs}`,
    `  A paired score: ${aggregate.systemAScoreTotal}`,
    `  B paired score: ${aggregate.systemBScoreTotal}`,
    `  ΔDeal total/mean: ${aggregate.deltaDealTotal} / ${aggregate.deltaDealMean.toFixed(3)}`,
    `  threshold A/B: ${aggregate.aThresholdSettlements}/${aggregate.bThresholdSettlements}`,
    `  slams A/B: ${aggregate.aSlams}/${aggregate.bSlams}`,
    `  bankrupt A/B: ${aggregate.aBankrupt}/${aggregate.bBankrupt}`,
    `  json: ${result.reportPath}`,
    `  markdown: ${result.markdownPath}`,
  ].join('\n'));
  process.stdout.write('\n');
}

function aggregateReport(results: readonly DealMirrorResult[]) {
  return { aggregate: aggregateDealMirrors(results) };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(args.outputDir, { recursive: true });

  const sanity = await runSuite(
    'sanity-v15-vs-v15',
    'v15-core',
    'v15-core',
    args.pairs,
    args.outputDir,
  );
  printSummary(sanity);

  if (!args.skipBaseline) {
    const baseline = await runSuite(
      'baseline-v15-vs-baseline',
      'v15-core',
      'baseline',
      args.pairs,
      args.outputDir,
    );
    printSummary(baseline);
  }
}

await main();
