import { fail } from './errors';
import {
  PARAMETER_ADAPTER_VERSION,
  assertExecutable,
  inspectExecutionCapability,
  type ExecutionCapability,
} from './execution';
import { loadPackage } from './package';
import { buildProfileRevision, computeParamsHash, profileRevisionId, resolveEffectiveConfig } from './profile';
import type {
  AuditEntry,
  ContentRecord,
  DefaultPointer,
  InstallRecord,
  Lease,
  LoadedPackage,
  PackageRole,
  PackageTrust,
  Parameters,
  ProfileRevision,
  RegistrySnapshot,
  StrategyBinding,
  StrategyRef,
} from './types';
import type { CreateProfileInput as CreateProfileInputType } from './profile';
import { validateProfileShape, validateParameters, validateRuleToggles } from './validate';
import { parseJsonStrict } from './canonical';

export interface InstallOptions {
  role?: PackageRole;
  trust?: PackageTrust;
  origin?: 'BUILTIN' | 'IMPORTED' | 'TRAINED';
  installedBy?: string;
  trainingJobId?: string;
}

export interface ResolvedStrategy {
  binding: StrategyBinding;
  pkg: LoadedPackage;
  profile: ProfileRevision | null;
  parameters: Parameters;
  ruleToggles: Record<string, boolean>;
  capability: ExecutionCapability;
}

/**
 * Persistence boundary for the registry. The core registry stays browser-safe;
 * Node file storage lives in `registry-node.ts` and a future server adapter can
 * implement the same interface against a database.
 */
export interface RegistryStorage {
  loadSnapshot(): Promise<RegistrySnapshot | null>;
  persistSnapshot(snapshot: RegistrySnapshot): Promise<void>;
  storePackage(pkg: LoadedPackage): Promise<void>;
  removePackage(checksum: string): Promise<void>;
  loadPackages(): Promise<LoadedPackage[]>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function emptySnapshot(): RegistrySnapshot {
  return {
    schemaVersion: 1,
    installs: [],
    contents: [],
    profiles: [],
    defaultPointers: [],
    leases: [],
    audit: [],
  };
}

export class StrategyRegistry {
  private snapshot: RegistrySnapshot;
  private readonly storage: RegistryStorage | undefined;
  private readonly packages = new Map<string, LoadedPackage>();

  private constructor(snapshot: RegistrySnapshot, storage?: RegistryStorage) {
    this.snapshot = snapshot;
    this.storage = storage;
  }

  static async openWithStorage(storage: RegistryStorage): Promise<StrategyRegistry> {
    const snapshot = (await storage.loadSnapshot()) ?? emptySnapshot();
    const registry = new StrategyRegistry(snapshot, storage);
    for (const pkg of await storage.loadPackages()) {
      registry.packages.set(pkg.checksum, pkg);
    }
    return registry;
  }

  static memory(): StrategyRegistry {
    return new StrategyRegistry(emptySnapshot());
  }

  private async persist(): Promise<void> {
    if (!this.storage) return;
    await this.storage.persistSnapshot(this.snapshot);
  }

  private audit(action: string, details: Readonly<Record<string, unknown>>): void {
    const entry: AuditEntry = { at: nowIso(), action, details };
    this.snapshot.audit.push(entry);
  }

  private findInstall(packageId: string, version: string): InstallRecord {
    const record = this.snapshot.installs.find(
      (item) =>
        item.packageId === packageId &&
        item.version === version &&
        item.state !== 'PURGED',
    );
    if (!record) fail('PACKAGE_NOT_FOUND', `Package ${packageId}@${version} is not installed`);
    return record;
  }

  private findContent(checksum: string): ContentRecord | undefined {
    return this.snapshot.contents.find((item) => item.checksum === checksum);
  }

  private bumpContent(checksum: string, protectedContent: boolean): void {
    const existing = this.findContent(checksum);
    if (existing) {
      existing.refCount += 1;
      existing.protected = existing.protected || protectedContent;
      return;
    }
    this.snapshot.contents.push({
      checksum,
      refCount: 1,
      protected: protectedContent,
      createdAt: nowIso(),
    });
  }

  private decrementContent(checksum: string): ContentRecord {
    const existing = this.findContent(checksum);
    if (!existing) fail('PACKAGE_NOT_FOUND', `Content ${checksum} is missing from the registry`);
    existing.refCount -= 1;
    return existing;
  }

  async install(pkg: LoadedPackage, options: InstallOptions = {}): Promise<InstallRecord> {
    const role = options.role ?? pkg.manifest.role;
    const trust = options.trust ?? pkg.manifest.trust;
    if (role === 'FALLBACK_BASELINE' && trust !== 'PLATFORM_SIGNED') {
      fail('PKG_INVALID_MANIFEST', 'FALLBACK_BASELINE must be PLATFORM_SIGNED');
    }
    if (pkg.manifest.packageId.startsWith('builtin.') && trust !== 'PLATFORM_SIGNED') {
      fail('PACKAGE_NAMESPACE_RESERVED', 'builtin.* packages must be PLATFORM_SIGNED');
    }

    const sameVersion = this.snapshot.installs.find(
      (item) =>
        item.packageId === pkg.manifest.packageId &&
        item.version === pkg.manifest.version &&
        item.state !== 'PURGED',
    );
    if (sameVersion) {
      if (sameVersion.checksum !== pkg.checksum) {
        fail(
          'PACKAGE_CONFLICT',
          `${pkg.manifest.packageId}@${pkg.manifest.version} is already installed with a different checksum`,
        );
      }
      return sameVersion;
    }

    if (this.storage) {
      await this.storage.storePackage(pkg);
    }
    this.packages.set(pkg.checksum, pkg);
    this.bumpContent(pkg.checksum, role === 'FALLBACK_BASELINE');

    const at = nowIso();
    const capability = inspectExecutionCapability(pkg);
    const record: InstallRecord = {
      packageId: pkg.manifest.packageId,
      version: pkg.manifest.version,
      checksum: pkg.checksum,
      state: 'VALIDATED',
      role,
      trust,
      engineKind: pkg.manifest.engine.kind,
      source: {
        origin: options.origin ?? 'IMPORTED',
        importedAt: at,
        ...(options.trainingJobId ? { trainingJobId: options.trainingJobId } : {}),
      },
      manifest: pkg.manifest,
      validationReport: {
        checkedAt: at,
        ok: true,
        items: [
          { id: 'package.validate', ok: true },
          {
            id: 'execution.capability',
            ok: capability.executable,
            ...(capability.executable
              ? {}
              : {
                  message: `Unsupported parameters: ${capability.unsupportedParameters.join(', ')}`,
                }),
          },
        ],
      },
      installedBy: options.installedBy ?? 'local',
      installedAt: at,
      stateChangedAt: at,
      stateChangeReason: 'install',
    };
    this.snapshot.installs.push(record);
    this.audit('install', {
      packageId: record.packageId,
      version: record.version,
      checksum: record.checksum,
      role,
      trust,
    });
    await this.persist();
    return record;
  }

  getPackage(checksum: string): LoadedPackage {
    const pkg = this.packages.get(checksum);
    if (!pkg) fail('PACKAGE_NOT_FOUND', `Package content ${checksum} is not available`);
    return pkg;
  }

  getInstall(packageId: string, version: string): InstallRecord {
    return this.findInstall(packageId, version);
  }

  list(filter: Partial<Pick<InstallRecord, 'state' | 'role'>> = {}): InstallRecord[] {
    return this.snapshot.installs
      .filter((item) => item.state !== 'PURGED')
      .filter((item) => (filter.state ? item.state === filter.state : true))
      .filter((item) => (filter.role ? item.role === filter.role : true))
      .slice()
      .sort((left, right) =>
        `${left.packageId}@${left.version}`.localeCompare(`${right.packageId}@${right.version}`),
      );
  }

  async validate(packageId: string, version: string): Promise<InstallRecord> {
    const record = this.findInstall(packageId, version);
    const pkg = this.getPackage(record.checksum);
    const capability = inspectExecutionCapability(pkg);
    record.state = 'VALIDATED';
    record.stateChangedAt = nowIso();
    record.stateChangeReason = 'validate';
    record.validationReport = {
      checkedAt: nowIso(),
      ok: true,
      items: [
        { id: 'checksum', ok: true },
        { id: 'manifest', ok: true },
        { id: 'policy', ok: true },
        { id: 'params', ok: true },
        {
          id: 'execution.capability',
          ok: capability.executable,
          ...(capability.executable
            ? {}
            : {
                message: `Unsupported parameters: ${capability.unsupportedParameters.join(', ')}`,
              }),
        },
      ],
    };
    this.audit('validate', { packageId, version, checksum: pkg.checksum });
    await this.persist();
    return record;
  }

  async enable(packageId: string, version: string): Promise<InstallRecord> {
    const record = this.findInstall(packageId, version);
    if (record.state !== 'VALIDATED' && record.state !== 'DISABLED') {
      fail('PACKAGE_STATE_INVALID', `Cannot enable ${packageId}@${version} from ${record.state}`);
    }
    if (record.trust === 'UNSIGNED_LOCAL' && record.engineKind === 'wasm') {
      fail('PACKAGE_STATE_INVALID', 'UNSIGNED_LOCAL wasm packages cannot be enabled');
    }
    const capability = assertExecutable(this.getPackage(record.checksum));
    record.state = 'ENABLED';
    record.stateChangedAt = nowIso();
    record.stateChangeReason = 'enable';
    this.audit('enable', {
      packageId,
      version,
      executionModel: capability.executionModel,
      adapterVersion: capability.adapterVersion,
    });
    await this.persist();
    return record;
  }

  async disable(packageId: string, version: string): Promise<InstallRecord> {
    const record = this.findInstall(packageId, version);
    if (record.state !== 'ENABLED') {
      fail('PACKAGE_STATE_INVALID', `Cannot disable ${packageId}@${version} from ${record.state}`);
    }
    record.state = 'DISABLED';
    record.stateChangedAt = nowIso();
    record.stateChangeReason = 'disable';
    this.audit('disable', { packageId, version });
    await this.persist();
    return record;
  }

  async uninstall(packageId: string, version: string): Promise<InstallRecord> {
    const record = this.findInstall(packageId, version);
    if (record.role === 'FALLBACK_BASELINE') {
      fail('PACKAGE_STATE_INVALID', 'FALLBACK_BASELINE cannot be uninstalled');
    }
    record.state = 'RETIRED';
    record.stateChangedAt = nowIso();
    record.stateChangeReason = 'uninstall';
    this.repointIfDefault(record);
    this.audit('uninstall', { packageId, version });
    await this.persist();
    return record;
  }

  private repointIfDefault(record: InstallRecord): void {
    const pointer = this.snapshot.defaultPointers.find(
      (item) =>
        item.packageId === record.packageId &&
        item.version === record.version &&
        item.checksum === record.checksum,
    );
    if (!pointer) return;
    const factoryDefault = this.findFactoryDefault(pointer.gameId, pointer.ruleSetId);
    if (!factoryDefault) {
      fail(
        'NO_DEFAULT_STRATEGY',
        `Default pointer for ${pointer.gameId}/${pointer.ruleSetId} would become invalid`,
      );
    }
    pointer.packageId = factoryDefault.packageId;
    pointer.version = factoryDefault.version;
    pointer.checksum = factoryDefault.checksum;
    delete pointer.profileRevisionId;
  }

  private findFactoryDefault(gameId: string, ruleSetId: string): InstallRecord | undefined {
    return this.snapshot.installs.find(
      (item) =>
        item.role === 'DEFAULT' &&
        item.state === 'ENABLED' &&
        item.manifest.gameId === gameId &&
        item.manifest.ruleSetId === ruleSetId,
    );
  }

  async purge(packageId: string, version: string): Promise<InstallRecord> {
    const record = this.findInstall(packageId, version);
    if (record.state !== 'RETIRED' && record.state !== 'VALIDATION_FAILED') {
      fail('PACKAGE_STATE_INVALID', `Cannot purge ${packageId}@${version} from ${record.state}`);
    }
    if (record.role === 'FALLBACK_BASELINE') {
      fail('PACKAGE_STATE_INVALID', 'FALLBACK_BASELINE can never be purged');
    }
    const content = this.findContent(record.checksum);
    if (!content) fail('PACKAGE_NOT_FOUND', `Content ${record.checksum} is missing`);
    if (content.protected) fail('CONTENT_IN_USE', 'Protected content cannot be purged');
    if (content.refCount > 1) {
      fail('CONTENT_IN_USE', `Content ${record.checksum} is still referenced (${content.refCount})`);
    }

    this.snapshot.profiles = this.snapshot.profiles.filter(
      (item) =>
        !(item.packageRef.packageId === record.packageId &&
          item.packageRef.version === record.version &&
          item.packageRef.checksum === record.checksum),
    );
    this.snapshot.contents = this.snapshot.contents.filter(
      (item) => item.checksum !== record.checksum,
    );
    this.packages.delete(record.checksum);
    if (this.storage) {
      await this.storage.removePackage(record.checksum);
    }
    record.state = 'PURGED';
    record.stateChangedAt = nowIso();
    record.stateChangeReason = 'purge';
    this.audit('purge', { packageId, version, checksum: record.checksum });
    await this.persist();
    return record;
  }

  createProfile(
    packageId: string,
    version: string,
    input: CreateProfileInputType,
  ): ProfileRevision {
    const record = this.findInstall(packageId, version);
    if (record.state === 'RETIRED') {
      fail('PACKAGE_STATE_INVALID', `Cannot create a profile for retired package ${packageId}@${version}`);
    }
    const pkg = this.getPackage(record.checksum);
    const profile = buildProfileRevision(pkg, input, this.snapshot.profiles);
    this.snapshot.profiles.push(profile);
    this.audit('profile.create', {
      profileId: profile.profileId,
      revision: profile.revision,
      packageId,
      version,
      paramsHash: profile.paramsHash,
    });
    return profile;
  }

  listProfiles(profileId?: string): ProfileRevision[] {
    return this.snapshot.profiles
      .filter((item) => (profileId ? item.profileId === profileId : true))
      .slice()
      .sort((left, right) => {
        if (left.profileId !== right.profileId) {
          return left.profileId.localeCompare(right.profileId);
        }
        return left.revision - right.revision;
      });
  }

  getProfile(profileId: string, revision: number): ProfileRevision {
    const profile = this.snapshot.profiles.find(
      (item) => item.profileId === profileId && item.revision === revision,
    );
    if (!profile) fail('PROFILE_NOT_FOUND', `Profile ${profileId}@${revision} is not found`);
    return profile;
  }

  updateProfile(
    profileId: string,
    changes: {
      parameters?: Parameters;
      ruleToggles?: Record<string, boolean>;
      basePreset?: string;
    },
    expectedRevision: number,
  ): ProfileRevision {
    const revisions = this.listProfiles(profileId);
    const current = revisions.at(-1);
    if (!current) fail('PROFILE_NOT_FOUND', `Profile ${profileId} does not exist`);
    if (current.revision !== expectedRevision) {
      fail(
        'PROFILE_REVISION_CONFLICT',
        `Expected revision ${expectedRevision}, current revision is ${current.revision}`,
      );
    }
    const record = this.findInstall(current.packageRef.packageId, current.packageRef.version);
    const pkg = this.getPackage(record.checksum);
    const profile = buildProfileRevision(
      pkg,
      {
        profileId,
        parameters: { ...current.parameters, ...(changes.parameters ?? {}) },
        ruleToggles: { ...current.ruleToggles, ...(changes.ruleToggles ?? {}) },
        ...(changes.basePreset ?? current.basePreset
          ? { basePreset: changes.basePreset ?? current.basePreset }
          : {}),
        expectedRevision,
      },
      this.snapshot.profiles,
    );
    this.snapshot.profiles.push(profile);
    this.audit('profile.update', {
      profileId,
      revision: profile.revision,
      paramsHash: profile.paramsHash,
    });
    return profile;
  }

  deleteProfile(profileId: string, revision: number): void {
    const profile = this.getProfile(profileId, revision);
    const referenced = this.snapshot.defaultPointers.some(
      (item) => item.profileRevisionId === profileRevisionId(profileId, revision),
    );
    if (referenced) fail('CONTENT_IN_USE', 'Profile is the target of the default pointer');
    const leased = this.snapshot.leases.some(
      (item) => item.binding.profileRevisionId === profileRevisionId(profileId, revision),
    );
    if (leased) fail('CONTENT_IN_USE', 'Profile is referenced by an active lease');
    this.snapshot.profiles = this.snapshot.profiles.filter(
      (item) => !(item.profileId === profileId && item.revision === revision),
    );
    this.audit('profile.delete', { profileId, revision });
  }

  setDefault(
    packageId: string,
    version: string,
    profileRevisionIdValue?: string,
  ): DefaultPointer {
    const record = this.findInstall(packageId, version);
    if (record.state !== 'ENABLED') {
      fail('DEFAULT_POINTER_INVALID', `Default target ${packageId}@${version} must be ENABLED`);
    }
    if (record.role === 'FALLBACK_BASELINE') {
      fail('DEFAULT_POINTER_INVALID', 'FALLBACK_BASELINE cannot be the default pointer');
    }
    if (profileRevisionIdValue) {
      const profile = this.resolveProfile(profileRevisionIdValue);
      if (profile.packageRef.checksum !== record.checksum) {
        fail('DEFAULT_POINTER_INVALID', 'Profile does not belong to the target package checksum');
      }
    }
    const key = `${record.manifest.gameId}\u0000${record.manifest.ruleSetId}`;
    const existing = this.snapshot.defaultPointers.find(
      (item) => `${item.gameId}\u0000${item.ruleSetId}` === key,
    );
    const pointer: DefaultPointer = {
      gameId: record.manifest.gameId,
      ruleSetId: record.manifest.ruleSetId,
      packageId: record.packageId,
      version: record.version,
      checksum: record.checksum,
      ...(profileRevisionIdValue ? { profileRevisionId: profileRevisionIdValue } : {}),
    };
    if (existing) {
      Object.assign(existing, pointer);
      if (!profileRevisionIdValue) delete existing.profileRevisionId;
    } else {
      this.snapshot.defaultPointers.push(pointer);
    }
    this.audit('default.set', {
      packageId,
      version,
      ...(profileRevisionIdValue ? { profileRevisionId: profileRevisionIdValue } : {}),
    });
    return pointer;
  }

  getDefault(gameId: string, ruleSetId: string): DefaultPointer | undefined {
    return this.snapshot.defaultPointers.find(
      (item) => item.gameId === gameId && item.ruleSetId === ruleSetId,
    );
  }

  private resolveProfile(reference: string): ProfileRevision {
    const match = /^(.+)@(\d+)$/.exec(reference);
    if (!match) fail('PROFILE_NOT_FOUND', `Invalid profile revision id ${reference}`);
    return this.getProfile(match[1] as string, Number(match[2]));
  }

  resolveBinding(ref: StrategyRef): ResolvedStrategy {
    const record = this.findInstall(ref.packageId, ref.version);
    if (record.state !== 'ENABLED') {
      fail('PACKAGE_STATE_INVALID', `${ref.packageId}@${ref.version} is not enabled`);
    }
    if (ref.checksum !== undefined && ref.checksum !== record.checksum) {
      fail('PKG_CHECKSUM_MISMATCH', 'Requested checksum does not match the installed package');
    }
    const pkg = this.getPackage(record.checksum);
    const capability = assertExecutable(pkg);
    let profile: ProfileRevision | null = null;
    if (ref.profileRevisionId !== undefined) {
      profile = this.resolveProfile(ref.profileRevisionId);
      if (profile.packageRef.checksum !== record.checksum) {
        fail('PROFILE_INVALID_PARAM', 'Profile does not belong to the requested package');
      }
    }
    const config = resolveEffectiveConfig(pkg, profile ?? undefined);
    const binding: StrategyBinding = {
      packageId: record.packageId,
      version: record.version,
      checksum: record.checksum,
      ...(profile ? { profileRevisionId: profileRevisionId(profile.profileId, profile.revision) } : {}),
      paramsHash: computeParamsHash(record.checksum, config),
      engineKind: 'DECLARATIVE',
      executionModel: capability.executionModel,
      adapterVersion: PARAMETER_ADAPTER_VERSION,
      ...(pkg.manifest.engine.interpreter
        ? { interpreterApiVersion: pkg.manifest.engine.interpreter }
        : {}),
      interpreterVersion: '1.0.0',
    };
    return {
      binding,
      pkg,
      profile,
      parameters: config.parameters,
      ruleToggles: config.ruleToggles,
      capability,
    };
  }

  acquireLease(ref: StrategyRef, matchId: string, ttlMs = 6 * 60 * 60 * 1000): Lease {
    const resolved = this.resolveBinding(ref);
    const createdAt = nowIso();
    const lease: Lease = {
      leaseId: `lease_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      binding: resolved.binding,
      matchId,
      createdAt,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    };
    this.snapshot.leases.push(lease);
    const content = this.findContent(resolved.binding.checksum);
    if (!content) fail('PACKAGE_NOT_FOUND', `Content ${resolved.binding.checksum} is missing`);
    content.refCount += 1;
    this.audit('lease.acquire', { leaseId: lease.leaseId, matchId, binding: resolved.binding });
    return lease;
  }

  releaseLease(leaseId: string): void {
    const index = this.snapshot.leases.findIndex((item) => item.leaseId === leaseId);
    if (index < 0) fail('LEASE_NOT_FOUND', `Lease ${leaseId} not found`);
    const [lease] = this.snapshot.leases.splice(index, 1);
    if (!lease) return;
    const content = this.findContent(lease.binding.checksum);
    if (content && content.refCount > 0) content.refCount -= 1;
    this.audit('lease.release', { leaseId, matchId: lease.matchId });
  }

  exportProfile(profileId: string, revision: number): string {
    const profile = this.getProfile(profileId, revision);
    return `${JSON.stringify(profile, null, 2)}\n`;
  }

  importProfile(json: string): ProfileRevision {
    const shape = validateProfileShape(parseJsonStrict(json));
    const record = this.findInstall(shape.packageRef.packageId, shape.packageRef.version);
    if (record.checksum !== shape.packageRef.checksum) {
      fail('PKG_CHECKSUM_MISMATCH', 'Profile packageRef.checksum does not match the installed package');
    }
    const pkg = this.getPackage(record.checksum);
    validateParameters(shape.parameters as unknown as import('./canonical').JsonValue, pkg.paramsSchema, 'profile.parameters');
    validateRuleToggles(shape.ruleToggles as unknown as import('./canonical').JsonValue, pkg.policy);
    const profile = buildProfileRevision(
      pkg,
      {
        profileId: shape.profileId,
        parameters: shape.parameters,
        ruleToggles: shape.ruleToggles,
        ...(shape.basePreset !== undefined ? { basePreset: shape.basePreset } : {}),
      },
      this.snapshot.profiles,
    );
    if (shape.paramsHash !== undefined && shape.paramsHash !== profile.paramsHash) {
      fail('PROFILE_INVALID_PARAM', 'Imported paramsHash does not match the recomputed value');
    }
    this.snapshot.profiles.push(profile);
    this.audit('profile.import', {
      profileId: profile.profileId,
      revision: profile.revision,
      paramsHash: profile.paramsHash,
    });
    return profile;
  }

  async persistNow(): Promise<void> {
    await this.persist();
  }

  snapshotValue(): RegistrySnapshot {
    return this.snapshot;
  }
}
