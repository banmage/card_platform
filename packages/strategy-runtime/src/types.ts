import type { JsonValue } from './canonical';

export const MANIFEST_VERSION = '1.1' as const;
export const POLICY_SCHEMA = 'pig.declarative-policy/1' as const;
export const FEATURE_CATALOG = 'pig.features/1' as const;

export type PackageRole = 'DEFAULT' | 'USER' | 'FALLBACK_BASELINE';
export type PackageTrust = 'PLATFORM_SIGNED' | 'USER_SIGNED' | 'UNSIGNED_LOCAL';
export type EngineKind = 'declarative' | 'wasm';
export type ExecutionModel = 'PARAMETER_ADAPTER' | 'DECLARATIVE_INTERPRETER';
export type PackageType = 'LIGHT_POLICY' | 'PLAY_POLICY' | 'SIGNAL_PACK' | 'EXPLAIN_POLICY';
export type GamePhase = 'LIGHTING' | 'PLAYING';
export type InstallState =
  | 'INSTALLED'
  | 'VALIDATED'
  | 'ENABLED'
  | 'DISABLED'
  | 'RETIRED'
  | 'PURGED'
  | 'VALIDATION_FAILED';

export interface PackageRef {
  packageId: string;
  version: string;
  checksum: string;
}

export interface ProfileRef {
  profileId: string;
  revision: number;
}

export interface StrategyRef {
  packageId: string;
  version: string;
  checksum?: string;
  profileRevisionId?: string;
}

export interface StrategyBinding extends PackageRef {
  profileRevisionId?: string;
  paramsHash: string;
  engineKind: 'DECLARATIVE' | 'WASM';
  executionModel: ExecutionModel;
  adapterVersion?: string;
  interpreterApiVersion?: string;
  interpreterVersion?: string;
}

export interface Manifest {
  manifestVersion: string;
  packageId: string;
  version: string;
  packageType: PackageType;
  role: PackageRole;
  trust: PackageTrust;
  engine: {
    kind: EngineKind;
    interpreter?: string;
    policyFile?: string;
    wasmFile?: string;
  };
  featureCatalog: string;
  observationPreference?: string;
  gameId: string;
  ruleSetId: string;
  ruleSetVersion?: string;
  pluginApiVersionRange?: string;
  gameVersionRange?: string;
  strategyApiVersion?: string;
  ruleBaseline?: string;
  ruleBaselineHash?: string;
  parametersSchema: string;
  presets?: Record<string, string>;
  supportedPhases: GamePhase[];
  dependencies?: string[];
  license?: JsonValue;
  trainingDataPolicy?: string;
  checksum: string;
  signature?: JsonValue;
}

export interface ExprConst {
  const: number;
}
export interface ExprParam {
  param: string;
}
export interface ExprFeature {
  feat: string;
  args?: Expr[];
}
export interface ExprOperation {
  op: string;
  args: Expr[];
}
export type Expr = ExprConst | ExprParam | ExprFeature | ExprOperation;

export interface Filter {
  id: string;
  note?: string;
  when: Expr;
  keep: Expr;
}

export interface ScoreTerm {
  id: string;
  note?: string;
  when?: Expr;
  score: Expr;
  weight: number | { param: string };
}

export interface PhasePolicy {
  filters?: Filter[];
  scoreTerms?: ScoreTerm[];
  select: {
    by: 'score';
    tie: 'lowestCanonical' | 'seeded' | 'emptyFirst';
  };
}

export interface PolicyFile {
  schema: string;
  featureCatalog: string;
  phases: Record<string, PhasePolicy>;
}

export interface IntegerParamSpec {
  type: 'integer';
  minimum?: number;
  maximum?: number;
  enum?: number[];
  default: number;
  'x-label'?: string;
  'x-description'?: string;
  'x-labels'?: Record<string, string>;
}

export interface ParamsSchema {
  $schema?: string;
  type: 'object';
  additionalProperties: false;
  properties: Record<string, IntegerParamSpec>;
}

export type Parameters = Record<string, number>;

export interface ProfileRevision {
  profileId: string;
  revision: number;
  packageRef: PackageRef;
  parameters: Parameters;
  ruleToggles: Record<string, boolean>;
  basePreset?: string;
  createdAt: string;
  paramsHash: string;
}

export interface PackageFiles {
  readonly files: ReadonlyMap<string, Uint8Array>;
}

export interface LoadedPackage extends PackageFiles {
  manifest: Manifest;
  policy: PolicyFile;
  paramsSchema: ParamsSchema;
  defaults: Parameters;
  presets: Record<string, Parameters>;
  checksum: string;
}

export interface ValidationItem {
  id: string;
  ok: boolean;
  message?: string;
}

export interface ValidationReport {
  checkedAt: string;
  ok: boolean;
  items: ValidationItem[];
}

export interface InstallRecord {
  packageId: string;
  version: string;
  checksum: string;
  state: InstallState;
  role: PackageRole;
  trust: PackageTrust;
  engineKind: EngineKind;
  source: {
    origin: 'BUILTIN' | 'IMPORTED' | 'TRAINED';
    importedAt: string;
    trainingJobId?: string;
  };
  manifest: Manifest;
  validationReport: ValidationReport;
  installedBy: string;
  installedAt: string;
  stateChangedAt: string;
  stateChangeReason?: string;
}

export interface ContentRecord {
  checksum: string;
  refCount: number;
  protected: boolean;
  createdAt: string;
}

export interface Lease {
  leaseId: string;
  binding: StrategyBinding;
  matchId: string;
  createdAt: string;
  expiresAt: string;
}

export interface DefaultPointer {
  gameId: string;
  ruleSetId: string;
  packageId: string;
  version: string;
  checksum: string;
  profileRevisionId?: string;
}

export interface AuditEntry {
  at: string;
  action: string;
  details: Readonly<Record<string, unknown>>;
}

export interface RegistrySnapshot {
  schemaVersion: 1;
  installs: InstallRecord[];
  contents: ContentRecord[];
  profiles: ProfileRevision[];
  defaultPointers: DefaultPointer[];
  leases: Lease[];
  audit: AuditEntry[];
}
