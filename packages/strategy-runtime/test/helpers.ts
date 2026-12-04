import {
  computePackageChecksum,
  loadPackage,
  type LoadedPackage,
  type Manifest,
  type ParamsSchema,
  type Parameters,
  type PolicyFile,
} from '../src/index';

const encoder = new TextEncoder();

export const testParamsSchema: ParamsSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    'play.preserveKeyCards': { type: 'integer', minimum: 0, maximum: 5, default: 1 },
    'play.preferLowerRank': { type: 'integer', minimum: 0, maximum: 5, default: 1 },
    'play.dumpPenalty': { type: 'integer', minimum: 0, maximum: 5, default: 1 },
    'light.pig': { type: 'integer', minimum: 0, maximum: 5, default: 0 },
  },
};

export const testPolicy: PolicyFile = {
  schema: 'pig.declarative-policy/1',
  featureCatalog: 'pig.features/1',
  phases: {
    LIGHTING: {
      scoreTerms: [
        { id: 'L.empty', score: { feat: 'option.isEmpty' }, weight: 100 },
        {
          id: 'L.pig',
          score: { feat: 'option.containsKeyCard', args: [{ const: 0 }] },
          weight: { param: 'light.pig' },
        },
      ],
      select: { by: 'score', tie: 'emptyFirst' },
    },
    PLAYING: {
      scoreTerms: [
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

export function baseManifest(overrides: Partial<Manifest> = {}): Manifest {
  return {
    manifestVersion: '1.1',
    packageId: 'user.test.package',
    version: '1.0.0',
    packageType: 'PLAY_POLICY',
    role: 'USER',
    trust: 'UNSIGNED_LOCAL',
    engine: {
      kind: 'declarative',
      interpreter: 'pig.declarative/1',
      policyFile: 'policy.json',
    },
    featureCatalog: 'pig.features/1',
    gameId: 'pig',
    ruleSetId: 'pig.standard.v1',
    parametersSchema: 'config/params.schema.json',
    supportedPhases: ['LIGHTING', 'PLAYING'],
    presets: { cautious: 'config/presets/cautious.json' },
    checksum: `sha256:${'0'.repeat(64)}`,
    ...overrides,
  };
}

export interface BuildPackageOptions {
  manifest?: Partial<Manifest>;
  policy?: unknown;
  paramsSchema?: unknown;
  defaults?: Parameters;
  presets?: Record<string, Parameters>;
  extraFiles?: Record<string, string>;
}

export function buildTestPackage(options: BuildPackageOptions = {}): LoadedPackage {
  const manifest = baseManifest(options.manifest);
  const policy = options.policy ?? testPolicy;
  const schema = options.paramsSchema ?? testParamsSchema;
  const defaults = options.defaults ?? {};
  const presets = options.presets ?? { cautious: { 'play.preferLowerRank': 2 } };

  const files = new Map<string, Uint8Array>();
  const put = (path: string, value: unknown) => {
    files.set(path, encoder.encode(`${JSON.stringify(value, null, 2)}\n`));
  };
  put('manifest.json', manifest);
  put('policy.json', policy);
  put('config/params.schema.json', schema);
  put('config/default.json', defaults);
  for (const [name, params] of Object.entries(presets)) {
    put(`config/presets/${name}.json`, params);
  }
  for (const [path, content] of Object.entries(options.extraFiles ?? {})) {
    files.set(path, encoder.encode(content));
  }

  const checksum = computePackageChecksum(files);
  manifest.checksum = checksum;
  put('manifest.json', manifest);
  return loadPackage(files);
}
