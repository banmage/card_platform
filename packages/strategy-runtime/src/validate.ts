import { StrategyError, fail, type StrategyErrorCode } from './errors';
import {
  FEATURE_CATALOG,
  MANIFEST_VERSION,
  POLICY_SCHEMA,
  type Expr,
  type GamePhase,
  type IntegerParamSpec,
  type Manifest,
  type ParamsSchema,
  type Parameters,
  type PhasePolicy,
  type PolicyFile,
  type ProfileRevision,
  type ValidationItem,
  type ValidationReport,
} from './types';
import type { JsonValue } from './canonical';

const PACKAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PROFILE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PARAM_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9._-]{0,63}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const CHECKSUM_PATTERN = /^sha256:[0-9a-f]{64}$/;

const KNOWN_FEATURES = new Set([
  'card.suit',
  'card.rank',
  'card.isLeadSuit',
  'card.isKeyCard',
  'card.basePenaltyValue',
  'card.penaltyValue',
  'option.isEmpty',
  'option.size',
  'option.containsKeyCard',
  'option.containsCard',
  'option.penaltyValue',
  'hand.countInSuit',
  'hand.isVoidInSuit',
  'hand.isVoidInLeadSuit',
  'hand.count',
  'hand.penaltyCount',
  'trick.isLeading',
  'trick.position',
  'trick.leadSuit',
  'trick.hasPenaltyOnTable',
  'trick.penaltyValueOnTable',
  'trick.currentWinningRank',
  'trick.currentWinningSeat',
  'trick.currentWinningTeam',
  'trick.isPartnerWinning',
  'public.playedCountInSuit',
  'public.unplayedCountInSuit',
  'public.isCardPlayed',
  'public.redDoubled',
  'public.firstLedSuitStatus',
  'public.revealedLitCount',
  'public.collectedPenaltyValue',
  'score.myTeam',
  'score.oppTeam',
  'round.index',
  'board.index',
  'trick.index',
]);

const ONE_ARG_FEATURES = new Set([
  'option.containsKeyCard',
  'option.containsCard',
  'hand.countInSuit',
  'hand.isVoidInSuit',
  'public.playedCountInSuit',
  'public.unplayedCountInSuit',
  'public.isCardPlayed',
  'public.firstLedSuitStatus',
]);

const KNOWN_OPERATORS = new Set([
  'add',
  'sub',
  'mul',
  'neg',
  'min',
  'max',
  'abs',
  'eq',
  'ne',
  'lt',
  'le',
  'gt',
  'ge',
  'and',
  'or',
  'not',
  'in',
]);

const MAX_EXPR_DEPTH = 8;
const MAX_EXPR_NODES = 2048;
const MAX_FILTERS = 32;
const MAX_SCORE_TERMS = 64;
const MAX_NOTE_LENGTH = 512;

function isObject(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(
  object: Record<string, JsonValue>,
  key: string,
  code: StrategyErrorCode,
): string {
  const value = object[key];
  if (typeof value !== 'string' || value.length === 0) {
    fail(code, `${key} must be a non-empty string`);
  }
  return value;
}

function readOptionalString(
  object: Record<string, JsonValue>,
  key: string,
  code: StrategyErrorCode,
): string | undefined {
  const value = object[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') fail(code, `${key} must be a string`);
  return value;
}

function readStringArray(
  object: Record<string, JsonValue>,
  key: string,
  code: StrategyErrorCode,
): string[] {
  const value = object[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    fail(code, `${key} must be an array of strings`);
  }
  return value as string[];
}

export function validateManifest(raw: JsonValue): Manifest {
  if (!isObject(raw)) fail('PKG_INVALID_MANIFEST', 'manifest.json must be an object');
  const manifestVersion = readString(raw, 'manifestVersion', 'PKG_INVALID_MANIFEST');
  if (manifestVersion !== MANIFEST_VERSION) {
    fail(
      'PKG_INVALID_MANIFEST',
      `Unsupported manifestVersion ${manifestVersion}; expected ${MANIFEST_VERSION}`,
    );
  }
  const packageId = readString(raw, 'packageId', 'PKG_INVALID_MANIFEST');
  if (!PACKAGE_ID_PATTERN.test(packageId)) {
    fail('PKG_INVALID_MANIFEST', 'packageId has an invalid format');
  }
  const version = readString(raw, 'version', 'PKG_INVALID_MANIFEST');
  if (!VERSION_PATTERN.test(version)) fail('PKG_INVALID_MANIFEST', 'version must be semver');

  const packageType = readString(raw, 'packageType', 'PKG_INVALID_MANIFEST');
  if (!['LIGHT_POLICY', 'PLAY_POLICY', 'SIGNAL_PACK', 'EXPLAIN_POLICY'].includes(packageType)) {
    fail('PKG_INVALID_MANIFEST', `Unknown packageType ${packageType}`);
  }
  const role = readString(raw, 'role', 'PKG_INVALID_MANIFEST');
  if (!['DEFAULT', 'USER', 'FALLBACK_BASELINE'].includes(role)) {
    fail('PKG_INVALID_MANIFEST', `Unknown role ${role}`);
  }
  const trust = readString(raw, 'trust', 'PKG_INVALID_MANIFEST');
  if (!['PLATFORM_SIGNED', 'USER_SIGNED', 'UNSIGNED_LOCAL'].includes(trust)) {
    fail('PKG_INVALID_MANIFEST', `Unknown trust ${trust}`);
  }
  if (packageId.startsWith('builtin.') && trust !== 'PLATFORM_SIGNED') {
    fail(
      'PACKAGE_NAMESPACE_RESERVED',
      'builtin.* packages must be PLATFORM_SIGNED',
    );
  }
  if (role === 'FALLBACK_BASELINE' && trust !== 'PLATFORM_SIGNED') {
    fail('PKG_INVALID_MANIFEST', 'FALLBACK_BASELINE must be PLATFORM_SIGNED');
  }

  const engineRaw = raw.engine;
  if (!isObject(engineRaw)) fail('PKG_INVALID_MANIFEST', 'engine must be an object');
  const engineKind = readString(engineRaw, 'kind', 'PKG_INVALID_MANIFEST');
  if (engineKind !== 'declarative') {
    fail(
      'PKG_INVALID_MANIFEST',
      `This runtime only supports engine.kind=declarative, got ${engineKind}`,
    );
  }
  const engine = {
    kind: 'declarative' as const,
    ...(readOptionalString(engineRaw, 'interpreter', 'PKG_INVALID_MANIFEST') === undefined
      ? {}
      : { interpreter: readOptionalString(engineRaw, 'interpreter', 'PKG_INVALID_MANIFEST') }),
    ...(readOptionalString(engineRaw, 'policyFile', 'PKG_INVALID_MANIFEST') === undefined
      ? {}
      : { policyFile: readOptionalString(engineRaw, 'policyFile', 'PKG_INVALID_MANIFEST') }),
  };

  const featureCatalog = readString(raw, 'featureCatalog', 'PKG_INVALID_MANIFEST');
  if (featureCatalog !== FEATURE_CATALOG) {
    fail('PKG_INVALID_MANIFEST', `Unsupported featureCatalog ${featureCatalog}`);
  }
  const gameId = readString(raw, 'gameId', 'PKG_INVALID_MANIFEST');
  const ruleSetId = readString(raw, 'ruleSetId', 'PKG_INVALID_MANIFEST');
  const parametersSchema = readString(raw, 'parametersSchema', 'PKG_INVALID_MANIFEST');
  if (!parametersSchema.startsWith('config/') || parametersSchema.includes('..')) {
    fail('PKG_INVALID_MANIFEST', 'parametersSchema must be a safe path under config/');
  }

  const supportedPhasesRaw = raw.supportedPhases;
  if (!Array.isArray(supportedPhasesRaw) || supportedPhasesRaw.length === 0) {
    fail('PKG_INVALID_MANIFEST', 'supportedPhases must be a non-empty array');
  }
  const supportedPhases: GamePhase[] = [];
  for (const phase of supportedPhasesRaw) {
    if (phase !== 'LIGHTING' && phase !== 'PLAYING') {
      fail('PKG_INVALID_MANIFEST', `Unknown phase ${String(phase)}`);
    }
    if (supportedPhases.includes(phase)) {
      fail('PKG_INVALID_MANIFEST', `Duplicate phase ${phase}`);
    }
    supportedPhases.push(phase);
  }

  const checksum = readString(raw, 'checksum', 'PKG_INVALID_MANIFEST');
  if (!CHECKSUM_PATTERN.test(checksum)) {
    fail('PKG_INVALID_MANIFEST', 'checksum must be sha256:<64 lowercase hex chars>');
  }

  let presets: Record<string, string> | undefined;
  if (raw.presets !== undefined) {
    if (!isObject(raw.presets)) fail('PKG_INVALID_MANIFEST', 'presets must be an object');
    presets = {};
    for (const [name, path] of Object.entries(raw.presets)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
        fail('PKG_INVALID_MANIFEST', `Invalid preset name ${name}`);
      }
      if (typeof path !== 'string' || !path.startsWith('config/presets/') || path.includes('..')) {
        fail('PKG_INVALID_MANIFEST', `Preset ${name} must reference config/presets/*.json`);
      }
      presets[name] = path;
    }
  }

  const dependencies = raw.dependencies === undefined
    ? undefined
    : readStringArray(raw, 'dependencies', 'PKG_INVALID_MANIFEST');

  const manifest: Manifest = {
    manifestVersion,
    packageId,
    version,
    packageType: packageType as Manifest['packageType'],
    role: role as Manifest['role'],
    trust: trust as Manifest['trust'],
    engine,
    featureCatalog,
    gameId,
    ruleSetId,
    parametersSchema,
    supportedPhases,
    checksum,
  };
  const optionalStrings: Array<keyof Manifest> = [
    'observationPreference',
    'ruleSetVersion',
    'pluginApiVersionRange',
    'gameVersionRange',
    'strategyApiVersion',
    'ruleBaseline',
    'ruleBaselineHash',
    'trainingDataPolicy',
  ];
  for (const key of optionalStrings) {
    const value = readOptionalString(raw, key, 'PKG_INVALID_MANIFEST');
    if (value !== undefined) {
      (manifest as unknown as Record<string, unknown>)[key] = value;
    }
  }
  if (presets) manifest.presets = presets;
  if (dependencies) manifest.dependencies = dependencies;
  if (raw.license !== undefined) manifest.license = raw.license;
  if (raw.signature !== undefined) manifest.signature = raw.signature;
  return manifest;
}

function validateExpression(
  raw: unknown,
  schema: ParamsSchema,
  context: { nodes: number },
  depth: number,
): Expr {
  if (!isObject(raw)) fail('PKG_POLICY_INVALID', 'Expression must be an object');
  const keys = Object.keys(raw);
  const kindKeys = keys.filter((key) =>
    key === 'const' || key === 'param' || key === 'feat' || key === 'op',
  );
  if (kindKeys.length !== 1) {
    fail('PKG_POLICY_INVALID', 'Expression must contain exactly one of const/param/feat/op');
  }
  const kind = kindKeys[0] as 'const' | 'param' | 'feat' | 'op';
  const allowedKeys = kind === 'feat' ? new Set([kind, 'args']) : kind === 'op'
    ? new Set([kind, 'args'])
    : new Set([kind]);
  for (const key of keys) {
    if (!allowedKeys.has(key)) {
      fail('PKG_POLICY_INVALID', `Unknown expression field ${key}`);
    }
  }

  context.nodes += 1;
  if (context.nodes > MAX_EXPR_NODES) {
    fail('PKG_LIMIT_EXCEEDED', `Expression node count exceeds ${MAX_EXPR_NODES}`);
  }
  if (depth > MAX_EXPR_DEPTH) {
    fail('PKG_LIMIT_EXCEEDED', `Expression depth exceeds ${MAX_EXPR_DEPTH}`);
  }

  if (kind === 'const') {
    if (typeof raw.const !== 'number' || !Number.isSafeInteger(raw.const)) {
      fail('PKG_POLICY_INVALID', 'const must be a safe integer');
    }
    return { const: raw.const };
  }
  if (kind === 'param') {
    if (typeof raw.param !== 'string' || !PARAM_NAME_PATTERN.test(raw.param)) {
      fail('PKG_POLICY_INVALID', 'param must be a valid parameter name');
    }
    if (!(raw.param in schema.properties)) {
      fail('PKG_UNKNOWN_FEATURE', `Unknown parameter ${raw.param}`);
    }
    return { param: raw.param };
  }
  if (kind === 'feat') {
    if (typeof raw.feat !== 'string' || !KNOWN_FEATURES.has(raw.feat)) {
      fail('PKG_UNKNOWN_FEATURE', `Unknown feature ${String(raw.feat)}`);
    }
    const args = readExprArgs(raw.args, schema, context, depth);
    const expected = ONE_ARG_FEATURES.has(raw.feat) ? 1 : 0;
    if (args.length !== expected) {
      fail(
        'PKG_POLICY_INVALID',
        `Feature ${raw.feat} expects ${expected} argument(s), got ${args.length}`,
      );
    }
    return { feat: raw.feat, ...(args.length > 0 ? { args } : {}) };
  }

  const op = raw.op;
  if (typeof op !== 'string' || !KNOWN_OPERATORS.has(op)) {
    fail('PKG_UNKNOWN_FEATURE', `Unknown operator ${String(op)}`);
  }
  const args = readExprArgs(raw.args, schema, context, depth);
  const arity = operatorArity(op);
  if (args.length < arity.min || (arity.max !== undefined && args.length > arity.max)) {
    fail(
      'PKG_POLICY_INVALID',
      `Operator ${op} expects between ${arity.min} and ${arity.max ?? 'unbounded'} arguments`,
    );
  }
  return { op, args };
}

function readExprArgs(
  raw: JsonValue | undefined,
  schema: ParamsSchema,
  context: { nodes: number },
  depth: number,
): Expr[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail('PKG_POLICY_INVALID', 'Expression args must be an array');
  return raw.map((item) => validateExpression(item, schema, context, depth + 1));
}

function operatorArity(op: string): { min: number; max?: number } {
  switch (op) {
    case 'neg':
    case 'not':
    case 'abs':
      return { min: 1, max: 1 };
    case 'eq':
    case 'ne':
    case 'lt':
    case 'le':
    case 'gt':
    case 'ge':
      return { min: 2, max: 2 };
    case 'min':
    case 'max':
      return { min: 1 };
    case 'in':
    case 'add':
    case 'sub':
    case 'mul':
    case 'and':
    case 'or':
      return { min: 2 };
    default:
      return { min: 0 };
  }
}

function validatePhasePolicy(
  phaseName: GamePhase,
  raw: unknown,
  schema: ParamsSchema,
  ruleIds: Set<string>,
): PhasePolicy {
  if (!isObject(raw)) fail('PKG_POLICY_INVALID', `Phase ${phaseName} must be an object`);

  const filtersRaw = raw.filters ?? [];
  const scoreTermsRaw = raw.scoreTerms ?? [];
  if (!Array.isArray(filtersRaw)) fail('PKG_POLICY_INVALID', 'filters must be an array');
  if (!Array.isArray(scoreTermsRaw)) fail('PKG_POLICY_INVALID', 'scoreTerms must be an array');
  if (filtersRaw.length > MAX_FILTERS) {
    fail('PKG_LIMIT_EXCEEDED', `Phase ${phaseName} has more than ${MAX_FILTERS} filters`);
  }
  if (scoreTermsRaw.length > MAX_SCORE_TERMS) {
    fail('PKG_LIMIT_EXCEEDED', `Phase ${phaseName} has more than ${MAX_SCORE_TERMS} score terms`);
  }

  const filters = filtersRaw.map((item) => {
    if (!isObject(item)) fail('PKG_POLICY_INVALID', 'Filter must be an object');
    const id = readString(item, 'id', 'PKG_POLICY_INVALID');
    if (ruleIds.has(id)) fail('PKG_POLICY_INVALID', `Duplicate rule id ${id}`);
    ruleIds.add(id);
    if (item.note !== undefined && (typeof item.note !== 'string' || item.note.length > MAX_NOTE_LENGTH)) {
      fail('PKG_POLICY_INVALID', `Filter ${id} has an invalid note`);
    }
    const when = validateExpression(item.when, schema, { nodes: 0 }, 1);
    const keep = validateExpression(item.keep, schema, { nodes: 0 }, 1);
    return {
      id,
      ...(typeof item.note === 'string' ? { note: item.note } : {}),
      when,
      keep,
    };
  });

  const scoreTerms = scoreTermsRaw.map((item) => {
    if (!isObject(item)) fail('PKG_POLICY_INVALID', 'ScoreTerm must be an object');
    const id = readString(item, 'id', 'PKG_POLICY_INVALID');
    if (ruleIds.has(id)) fail('PKG_POLICY_INVALID', `Duplicate rule id ${id}`);
    ruleIds.add(id);
    if (item.note !== undefined && (typeof item.note !== 'string' || item.note.length > MAX_NOTE_LENGTH)) {
      fail('PKG_POLICY_INVALID', `ScoreTerm ${id} has an invalid note`);
    }
    const when = item.when === undefined
      ? undefined
      : validateExpression(item.when, schema, { nodes: 0 }, 1);
    const score = validateExpression(item.score, schema, { nodes: 0 }, 1);
    let weight: number | { param: string };
    if (typeof item.weight === 'number') {
      if (!Number.isSafeInteger(item.weight) || Math.abs(item.weight) > 1_000_000) {
        fail('PKG_POLICY_INVALID', `ScoreTerm ${id} weight must be an integer in [-1000000, 1000000]`);
      }
      weight = item.weight;
    } else if (isObject(item.weight) && typeof item.weight.param === 'string') {
      if (!(item.weight.param in schema.properties)) {
        fail('PKG_UNKNOWN_FEATURE', `Unknown weight parameter ${item.weight.param}`);
      }
      weight = { param: item.weight.param };
    } else {
      fail('PKG_POLICY_INVALID', `ScoreTerm ${id} weight must be an integer or {param}`);
    }
    return {
      id,
      ...(typeof item.note === 'string' ? { note: item.note } : {}),
      ...(when !== undefined ? { when } : {}),
      score,
      weight,
    };
  });

  const selectRaw = raw.select;
  if (!isObject(selectRaw)) fail('PKG_POLICY_INVALID', 'select must be an object');
  if (selectRaw.by !== 'score') fail('PKG_POLICY_INVALID', 'select.by must be "score"');
  const tie = selectRaw.tie;
  if (tie !== 'lowestCanonical' && tie !== 'seeded' && tie !== 'emptyFirst') {
    fail('PKG_POLICY_INVALID', `Unknown select.tie ${String(tie)}`);
  }
  if (tie === 'emptyFirst' && phaseName !== 'LIGHTING') {
    fail('PKG_POLICY_INVALID', 'emptyFirst is only allowed in LIGHTING');
  }
  if (tie === 'seeded' && phaseName !== 'PLAYING') {
    fail('PKG_POLICY_INVALID', 'seeded is only allowed in PLAYING');
  }

  if (phaseName === 'LIGHTING') {
    const hasEmptyScore = scoreTerms.some(
      (term) =>
        typeof term.weight === 'number' &&
        term.weight > 0 &&
        containsFeature(term.score, 'option.isEmpty'),
    );
    if (tie !== 'emptyFirst' && !hasEmptyScore) {
      fail(
        'PKG_POLICY_INVALID',
        'LIGHTING must use tie=emptyFirst or a positive scoreTerm on option.isEmpty',
      );
    }
  }

  return {
    ...(filters.length > 0 ? { filters } : {}),
    ...(scoreTerms.length > 0 ? { scoreTerms } : {}),
    select: { by: 'score', tie },
  };
}

function containsFeature(expr: Expr, feature: string): boolean {
  if ('feat' in expr) {
    if (expr.feat === feature) return true;
    return (expr.args ?? []).some((arg) => containsFeature(arg, feature));
  }
  if ('op' in expr) return expr.args.some((arg) => containsFeature(arg, feature));
  return false;
}

export function validatePolicy(raw: JsonValue, manifest: Manifest, schema: ParamsSchema): PolicyFile {
  if (!isObject(raw)) fail('PKG_POLICY_INVALID', 'policy.json must be an object');
  if (raw.schema !== POLICY_SCHEMA) {
    fail('PKG_POLICY_INVALID', `Unsupported policy schema ${String(raw.schema)}`);
  }
  if (raw.featureCatalog !== manifest.featureCatalog) {
    fail('PKG_POLICY_INVALID', 'policy.featureCatalog must match manifest.featureCatalog');
  }
  if (!isObject(raw.phases)) fail('PKG_POLICY_INVALID', 'policy.phases must be an object');
  const phaseNames = Object.keys(raw.phases);
  const expected = [...manifest.supportedPhases].sort();
  const actual = [...phaseNames].sort();
  if (expected.length !== actual.length || expected.some((phase, index) => phase !== actual[index])) {
    fail(
      'PKG_POLICY_INVALID',
      `policy.phases keys [${actual.join(', ')}] must exactly equal manifest.supportedPhases [${expected.join(', ')}]`,
    );
  }
  const ruleIds = new Set<string>();
  const phases: Record<string, PhasePolicy> = {};
  for (const phaseName of phaseNames) {
    phases[phaseName] = validatePhasePolicy(
      phaseName as GamePhase,
      raw.phases[phaseName],
      schema,
      ruleIds,
    );
  }
  return {
    schema: POLICY_SCHEMA,
    featureCatalog: FEATURE_CATALOG,
    phases,
  };
}

export function validateParamsSchema(raw: JsonValue): ParamsSchema {
  if (!isObject(raw)) fail('PKG_POLICY_INVALID', 'params.schema.json must be an object');
  if (raw.type !== 'object') fail('PKG_POLICY_INVALID', 'params schema type must be "object"');
  if (raw.additionalProperties !== false) {
    fail('PKG_POLICY_INVALID', 'params schema must set additionalProperties=false');
  }
  if (!isObject(raw.properties)) {
    fail('PKG_POLICY_INVALID', 'params schema properties must be an object');
  }
  const properties: Record<string, IntegerParamSpec> = {};
  for (const [name, specRaw] of Object.entries(raw.properties)) {
    if (!PARAM_NAME_PATTERN.test(name)) {
      fail('PKG_POLICY_INVALID', `Invalid parameter name ${name}`);
    }
    if (!isObject(specRaw)) fail('PKG_POLICY_INVALID', `Parameter ${name} schema must be an object`);
    if (specRaw.type !== 'integer') {
      fail('PKG_POLICY_INVALID', `Parameter ${name} must be an integer`);
    }
    if (typeof specRaw.default !== 'number' || !Number.isSafeInteger(specRaw.default)) {
      fail('PKG_POLICY_INVALID', `Parameter ${name} must have an integer default`);
    }
    const minimum = specRaw.minimum;
    const maximum = specRaw.maximum;
    if (minimum !== undefined && (typeof minimum !== 'number' || !Number.isSafeInteger(minimum))) {
      fail('PKG_POLICY_INVALID', `Parameter ${name} minimum must be an integer`);
    }
    if (maximum !== undefined && (typeof maximum !== 'number' || !Number.isSafeInteger(maximum))) {
      fail('PKG_POLICY_INVALID', `Parameter ${name} maximum must be an integer`);
    }
    if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
      fail('PKG_POLICY_INVALID', `Parameter ${name} minimum exceeds maximum`);
    }
    let enumValues: number[] | undefined;
    if (specRaw.enum !== undefined) {
      if (!Array.isArray(specRaw.enum) || specRaw.enum.length === 0) {
        fail('PKG_POLICY_INVALID', `Parameter ${name} enum must be a non-empty array`);
      }
      enumValues = specRaw.enum.map((value) => {
        if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
          fail('PKG_POLICY_INVALID', `Parameter ${name} enum values must be integers`);
        }
        return value;
      });
      if (new Set(enumValues).size !== enumValues.length) {
        fail('PKG_POLICY_INVALID', `Parameter ${name} enum contains duplicates`);
      }
    }
    properties[name] = {
      type: 'integer',
      ...(minimum !== undefined ? { minimum } : {}),
      ...(maximum !== undefined ? { maximum } : {}),
      ...(enumValues ? { enum: enumValues } : {}),
      default: specRaw.default,
      ...(typeof specRaw['x-label'] === 'string' ? { 'x-label': specRaw['x-label'] } : {}),
      ...(typeof specRaw['x-description'] === 'string'
        ? { 'x-description': specRaw['x-description'] }
        : {}),
      ...(isObject(specRaw['x-labels'])
        ? { 'x-labels': specRaw['x-labels'] as unknown as Record<string, string> }
        : {}),
    };
  }
  const schema: ParamsSchema = {
    type: 'object',
    additionalProperties: false,
    properties,
  };
  if (typeof raw.$schema === 'string') schema.$schema = raw.$schema;
  return schema;
}

export function validateParameters(
  raw: JsonValue,
  schema: ParamsSchema,
  label: string,
): Parameters {
  if (!isObject(raw)) fail('PROFILE_INVALID_PARAM', `${label} must be an object`);
  const result: Parameters = {};
  for (const [name, value] of Object.entries(raw)) {
    const spec = schema.properties[name];
    if (!spec) fail('PROFILE_UNKNOWN_PARAM', `${label} contains unknown parameter ${name}`);
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      fail('PROFILE_INVALID_PARAM', `${label}.${name} must be an integer`);
    }
    assertParameterValue(name, value, spec);
    result[name] = value;
  }
  return result;
}

export function assertParameterValue(name: string, value: number, spec: IntegerParamSpec): void {
  if (spec.enum) {
    if (!spec.enum.includes(value)) {
      fail('PROFILE_INVALID_PARAM', `${name} must be one of ${spec.enum.join(', ')}`);
    }
    return;
  }
  if (spec.minimum !== undefined && value < spec.minimum) {
    fail('PROFILE_INVALID_PARAM', `${name} must be >= ${spec.minimum}`);
  }
  if (spec.maximum !== undefined && value > spec.maximum) {
    fail('PROFILE_INVALID_PARAM', `${name} must be <= ${spec.maximum}`);
  }
}

export function collectRuleIds(policy: PolicyFile): string[] {
  const ids: string[] = [];
  for (const phase of Object.values(policy.phases)) {
    for (const filter of phase.filters ?? []) ids.push(filter.id);
    for (const term of phase.scoreTerms ?? []) ids.push(term.id);
  }
  return ids.sort();
}

export function validateRuleToggles(
  raw: JsonValue,
  policy: PolicyFile,
): Record<string, boolean> {
  if (!isObject(raw)) fail('PROFILE_INVALID_PARAM', 'ruleToggles must be an object');
  const known = new Set(collectRuleIds(policy));
  const result: Record<string, boolean> = {};
  for (const [id, value] of Object.entries(raw)) {
    if (!known.has(id)) fail('PROFILE_UNKNOWN_PARAM', `Unknown rule toggle ${id}`);
    if (typeof value !== 'boolean') fail('PROFILE_INVALID_PARAM', `Toggle ${id} must be boolean`);
    result[id] = value;
  }
  return result;
}

export function createValidationReport(items: ValidationItem[]): ValidationReport {
  return {
    checkedAt: new Date().toISOString(),
    ok: items.every((item) => item.ok),
    items,
  };
}

export function validateProfileShape(raw: unknown): Omit<ProfileRevision, 'paramsHash' | 'createdAt'> & {
  createdAt?: string;
  paramsHash?: string;
} {
  if (!isObject(raw)) fail('PROFILE_INVALID_PARAM', 'Profile must be an object');
  const profileId = readString(raw, 'profileId', 'PROFILE_INVALID_PARAM');
  if (!PROFILE_ID_PATTERN.test(profileId)) {
    fail('PROFILE_INVALID_PARAM', 'profileId has an invalid format');
  }
  const revision = raw.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    fail('PROFILE_INVALID_PARAM', 'revision must be an integer >= 1');
  }
  const packageRefRaw = raw.packageRef;
  if (!isObject(packageRefRaw)) fail('PROFILE_INVALID_PARAM', 'packageRef must be an object');
  const packageId = readString(packageRefRaw, 'packageId', 'PROFILE_INVALID_PARAM');
  const version = readString(packageRefRaw, 'version', 'PROFILE_INVALID_PARAM');
  const checksum = readString(packageRefRaw, 'checksum', 'PROFILE_INVALID_PARAM');
  if (!CHECKSUM_PATTERN.test(checksum)) {
    fail('PROFILE_INVALID_PARAM', 'packageRef.checksum is invalid');
  }
  if (!isObject(raw.parameters)) {
    fail('PROFILE_INVALID_PARAM', 'parameters must be an object');
  }
  const ruleTogglesRaw = raw.ruleToggles ?? {};
  if (!isObject(ruleTogglesRaw)) {
    fail('PROFILE_INVALID_PARAM', 'ruleToggles must be an object');
  }
  const basePreset = raw.basePreset;
  if (basePreset !== undefined && typeof basePreset !== 'string') {
    fail('PROFILE_INVALID_PARAM', 'basePreset must be a string');
  }
  const createdAt = raw.createdAt;
  if (createdAt !== undefined && typeof createdAt !== 'string') {
    fail('PROFILE_INVALID_PARAM', 'createdAt must be a string');
  }
  const paramsHash = raw.paramsHash;
  if (paramsHash !== undefined && (typeof paramsHash !== 'string' || !CHECKSUM_PATTERN.test(paramsHash))) {
    fail('PROFILE_INVALID_PARAM', 'paramsHash is invalid');
  }
  return {
    profileId,
    revision,
    packageRef: { packageId, version, checksum },
    parameters: raw.parameters as unknown as Parameters,
    ruleToggles: ruleTogglesRaw as unknown as Record<string, boolean>,
    ...(typeof basePreset === 'string' ? { basePreset } : {}),
    ...(typeof createdAt === 'string' ? { createdAt } : {}),
    ...(typeof paramsHash === 'string' ? { paramsHash } : {}),
  };
}

export function isStrategyError(error: unknown): error is StrategyError {
  return error instanceof StrategyError;
}
