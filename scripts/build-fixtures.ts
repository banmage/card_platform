import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computePackageChecksum,
  readPackageFromDirectory,
  writePackageToDirectory,
  type Manifest,
  type PolicyFile,
  type ParamsSchema,
} from '../packages/strategy-runtime/src/node';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

const paramsSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  properties: {
    'light.pig': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 0,
      'x-label': '补充亮猪',
      'x-description': '在规则基线之外，追加亮出猪 ♠Q 的倾向。',
    },
    'light.sheep': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 0,
      'x-label': '补充亮羊',
      'x-description': '在规则基线之外，追加亮出羊 ♦J 的倾向。',
    },
    'light.transformer': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 0,
      'x-label': '补充亮变',
      'x-description': '在规则基线之外，追加亮出变压器 ♣10 的倾向。',
    },
    'light.heartA': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 0,
      'x-label': '补充亮红',
      'x-description': '在规则基线之外，追加亮出红桃 A 的倾向。',
    },
    'play.preserveKeyCards': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 1,
      'x-label': '保留关键牌',
      'x-description': '调整猪、羊、变压器、红桃 A 在出牌排序中的保留强度。',
    },
    'play.preferLowerRank': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 1,
      'x-label': '优先低牌',
      'x-description': '调整同等级候选牌中先出小牌的强度。',
    },
    'play.dumpPenalty': {
      type: 'integer',
      minimum: 0,
      maximum: 5,
      default: 1,
      'x-label': '主动弃罚分牌',
      'x-description': '调整非搭档领先时主动打出猪或红桃等罚分牌的倾向。',
    },
  },
};

const policy = {
  schema: 'pig.declarative-policy/1',
  featureCatalog: 'pig.features/1',
  phases: {
    LIGHTING: {
      scoreTerms: [
        { id: 'L.empty', score: { feat: 'option.isEmpty' }, weight: 100 },
        {
          id: 'L.sheep',
          score: { feat: 'option.containsKeyCard', args: [{ const: 1 }] },
          weight: { param: 'light.sheep' },
        },
        {
          id: 'L.pig',
          score: { feat: 'option.containsKeyCard', args: [{ const: 0 }] },
          weight: { param: 'light.pig' },
        },
        {
          id: 'L.transformer',
          score: { feat: 'option.containsKeyCard', args: [{ const: 2 }] },
          weight: { param: 'light.transformer' },
        },
        {
          id: 'L.heartA',
          score: { feat: 'option.containsKeyCard', args: [{ const: 3 }] },
          weight: { param: 'light.heartA' },
        },
      ],
      select: { by: 'score', tie: 'emptyFirst' },
    },
    PLAYING: {
      scoreTerms: [
        {
          id: 'P.partner',
          when: { feat: 'trick.isPartnerWinning' },
          score: { feat: 'card.penaltyValue' },
          weight: { param: 'play.preserveKeyCards' },
        },
        {
          id: 'P.dump',
          when: { op: 'not', args: [{ feat: 'trick.isPartnerWinning' }] },
          score: { op: 'neg', args: [{ feat: 'card.penaltyValue' }] },
          weight: { param: 'play.dumpPenalty' },
        },
        {
          id: 'P.leadLow',
          when: { feat: 'trick.isLeading' },
          score: { op: 'neg', args: [{ feat: 'card.rank' }] },
          weight: { param: 'play.preferLowerRank' },
        },
      ],
      select: { by: 'score', tie: 'seeded' },
    },
  },
};

const defaults = {};
const presets = {
  cautious: {
    'play.preserveKeyCards': 3,
    'play.preferLowerRank': 2,
    'play.dumpPenalty': 2,
  },
};

function manifestFor(packageId: string, options: { role: Manifest['role']; trust: Manifest['trust'] }): Manifest {
  return {
    manifestVersion: '1.1',
    packageId,
    version: '1.0.0',
    packageType: 'PLAY_POLICY',
    role: options.role,
    trust: options.trust,
    engine: {
      kind: 'declarative',
      interpreter: 'pig.declarative/1',
      policyFile: 'policy.json',
    },
    featureCatalog: 'pig.features/1',
    observationPreference: 'FULL',
    gameId: 'pig',
    ruleSetId: 'pig.standard.v1',
    ruleSetVersion: '1.0.0',
    pluginApiVersionRange: '>=1.0.0 <2.0.0',
    gameVersionRange: '>=1.0.0 <2.0.0',
    strategyApiVersion: '1.0.0',
    ruleBaseline: 'v1.0',
    parametersSchema: 'config/params.schema.json',
    presets: { cautious: 'config/presets/cautious.json' },
    supportedPhases: ['LIGHTING', 'PLAYING'],
    dependencies: [],
    license: { type: 'platform', redistribute: false },
    trainingDataPolicy: 'allow_platform_training',
    checksum: `sha256:${'0'.repeat(64)}`,
  };
}

async function buildPackage(
  directory: string,
  packageId: string,
  options: { role: Manifest['role']; trust: Manifest['trust'] },
): Promise<void> {
  const manifest = manifestFor(packageId, options);
  const files = new Map<string, Uint8Array>();
  const encoder = new TextEncoder();
  files.set('manifest.json', encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`));
  files.set('policy.json', encoder.encode(`${JSON.stringify(policy, null, 2)}\n`));
  files.set('config/params.schema.json', encoder.encode(`${JSON.stringify(paramsSchema, null, 2)}\n`));
  files.set('config/default.json', encoder.encode(`${JSON.stringify(defaults, null, 2)}\n`));
  files.set('config/presets/cautious.json', encoder.encode(`${JSON.stringify(presets.cautious, null, 2)}\n`));

  const checksum = computePackageChecksum(files);
  manifest.checksum = checksum;
  files.set('manifest.json', encoder.encode(`${JSON.stringify(manifest, null, 2)}\n`));

  await fs.rm(directory, { recursive: true, force: true });
  await fs.mkdir(directory, { recursive: true });
  await writePackageToDirectory(
    {
      files,
      manifest,
      policy: policy as unknown as PolicyFile,
      paramsSchema: paramsSchema as unknown as ParamsSchema,
      defaults,
      presets: { cautious: presets.cautious },
      checksum,
    },
    directory,
  );
  const verified = await readPackageFromDirectory(directory);
  if (verified.checksum !== checksum) {
    throw new Error(`Checksum verification failed for ${packageId}`);
  }
  console.log(`built ${packageId} -> ${path.relative(root, directory)} (${checksum})`);
}

await buildPackage(
  path.join(root, 'strategies/factory/builtin.pig.mvp-bias'),
  'builtin.pig.mvp-bias',
  { role: 'DEFAULT', trust: 'PLATFORM_SIGNED' },
);
await buildPackage(
  path.join(root, 'strategies/samples/user.pig.cautious'),
  'user.pig.cautious',
  { role: 'USER', trust: 'UNSIGNED_LOCAL' },
);
