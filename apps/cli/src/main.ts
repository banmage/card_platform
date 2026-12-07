import { promises as fs } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {
  StrategyError,
  inspectExecutionCapability,
  parseProfileRevisionId,
  type InstallRecord,
  type PackageRole,
  type PackageTrust,
  type ProfileRevision,
  type StrategyRef,
} from '@card-platform/strategy-runtime';
import {
  openStrategyRegistry,
  readPackageFromDirectory,
  readPackageFromZipFile,
  writePackageToZipFile,
} from '@card-platform/strategy-runtime/node';
import { MatchController } from '@card-platform/pig-domain';
import {
  createSessionFromResolvedStrategy,
  runAbComparison,
} from '@card-platform/pig-strategy';

const DEFAULT_ROOT = path.resolve('.card-platform/strategies');

interface ParsedArgs {
  command: string[];
  flags: Map<string, string[]>;
  positional: string[];
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags = new Map<string, string[]>();
  const tokens: string[] = [];
  let index = 0;
  while (index < argv.length) {
    const value = argv[index] as string;
    if (value.startsWith('--') || value === '-o') {
      const key = value === '-o' ? 'o' : value.slice(2);
      const next = argv[index + 1];
      const list = flags.get(key) ?? [];
      if (next !== undefined && !next.startsWith('-')) {
        list.push(next);
        index += 2;
      } else {
        list.push('true');
        index += 1;
      }
      flags.set(key, list);
      continue;
    }
    tokens.push(value);
    index += 1;
  }

  const [group, maybeAction, ...rest] = tokens;
  if (!group) return { command: [], flags, positional: [] };
  if (group === 'profile' || group === 'default') {
    return {
      command: [group, maybeAction ?? ''],
      flags,
      positional: rest,
    };
  }
  return {
    command: [group],
    flags,
    positional: tokens.slice(1),
  };
}

function flag(args: ParsedArgs, name: string): string | undefined {
  return args.flags.get(name)?.at(-1);
}

function hasFlag(args: ParsedArgs, name: string): boolean {
  return args.flags.has(name);
}

function root(args: ParsedArgs): string {
  return path.resolve(flag(args, 'root') ?? process.env.CARD_PLATFORM_STRATEGY_ROOT ?? DEFAULT_ROOT);
}

function parsePackageRef(value: string): { packageId: string; version: string } {
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) {
    throw new StrategyError('INVALID_ARGUMENT', `Expected <packageId>@<version>, got ${value}`);
  }
  return { packageId: value.slice(0, at), version: value.slice(at + 1) };
}

function parseStrategyRef(value: string): StrategyRef {
  const [packagePart, profilePart] = value.split('#', 2);
  const { packageId, version } = parsePackageRef(packagePart as string);
  return {
    packageId,
    version,
    ...(profilePart ? { profileRevisionId: profilePart } : {}),
  };
}

async function loadPackageFromPath(packagePath: string) {
  const stat = await fs.stat(packagePath);
  if (stat.isDirectory()) return readPackageFromDirectory(packagePath);
  if (packagePath.endsWith('.gzpkg') || packagePath.endsWith('.zip')) {
    return readPackageFromZipFile(packagePath);
  }
  throw new StrategyError(
    'INVALID_ARGUMENT',
    'Package path must be a directory or a .gzpkg/.zip file',
  );
}

function printInstall(record: InstallRecord): void {
  console.log(
    `${record.packageId}@${record.version}  ${record.state}  role=${record.role}  trust=${record.trust}  ${record.checksum}`,
  );
}

function printProfile(profile: ProfileRevision): void {
  console.log(
    `${profile.profileId}@${profile.revision}  package=${profile.packageRef.packageId}@${profile.packageRef.version}`,
  );
  console.log(`  paramsHash: ${profile.paramsHash}`);
  console.log(`  parameters: ${JSON.stringify(profile.parameters)}`);
  console.log(`  ruleToggles: ${JSON.stringify(profile.ruleToggles)}`);
  if (profile.basePreset) console.log(`  basePreset: ${profile.basePreset}`);
}

function parseParameterAssignments(values: readonly string[]): Record<string, number> {
  const result: Record<string, number> = {};
  for (const assignment of values) {
    const index = assignment.indexOf('=');
    if (index <= 0) {
      throw new StrategyError('INVALID_ARGUMENT', `Expected key=value, got ${assignment}`);
    }
    const key = assignment.slice(0, index);
    const value = Number(assignment.slice(index + 1));
    if (!Number.isSafeInteger(value)) {
      throw new StrategyError('INVALID_ARGUMENT', `Parameter ${key} must be an integer`);
    }
    result[key] = value;
  }
  return result;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const [group, action] = args.command;
  if (!group || group === 'help' || hasFlag(args, 'help')) {
    printHelp();
    return;
  }

  // A/B does not touch the package registry; keep it usable even when the
  // local registry is absent or invalid.
  if (group === 'ab') {
    const seedCount = Number(flag(args, 'seeds') ?? '10');
    const deals = Number(flag(args, 'deals') ?? '1');
    if (!Number.isSafeInteger(seedCount) || seedCount < 1 || seedCount > 1000) {
      throw new StrategyError('INVALID_ARGUMENT', '--seeds must be an integer in [1, 1000]');
    }
    if (!Number.isSafeInteger(deals) || deals < 1 || deals > 100) {
      throw new StrategyError('INVALID_ARGUMENT', '--deals must be an integer in [1, 100]');
    }
    const report = await runAbComparison({ seedCount, dealLimit: deals });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const registry = await openStrategyRegistry(root(args));

  try {
    if (group === 'install' && action === undefined) {
      const packagePath = args.positional[0];
      if (!packagePath) throw new StrategyError('INVALID_ARGUMENT', 'install requires a package path');
      const loaded = await loadPackageFromPath(packagePath);
      const role = flag(args, 'role') as PackageRole | undefined;
      const trust = flag(args, 'trust') === 'local'
        ? 'UNSIGNED_LOCAL'
        : (flag(args, 'trust') as PackageTrust | undefined);
      const record = await registry.install(loaded, {
        ...(role ? { role } : {}),
        ...(trust ? { trust } : {}),
        origin: flag(args, 'origin') as 'BUILTIN' | 'IMPORTED' | 'TRAINED' | undefined,
      });
      if (hasFlag(args, 'enable')) {
        await registry.enable(record.packageId, record.version);
      }
      printInstall(record);
      const capability = inspectExecutionCapability(loaded);
      console.log(
        `execution=${capability.executionModel} adapter=${capability.adapterVersion} executable=${capability.executable}`,
      );
      await registry.persistNow();
      return;
    }

    if (group === 'validate') {
      const packagePath = args.positional[0];
      if (!packagePath) throw new StrategyError('INVALID_ARGUMENT', 'validate requires a package path');
      const loaded = await loadPackageFromPath(packagePath);
      const capability = inspectExecutionCapability(loaded);
      console.log(`OK ${loaded.manifest.packageId}@${loaded.manifest.version} ${loaded.checksum}`);
      console.log(
        `execution=${capability.executionModel} adapter=${capability.adapterVersion} executable=${capability.executable}`,
      );
      if (!capability.executable) {
        console.log(`unsupportedParameters=${capability.unsupportedParameters.join(',')}`);
      }
      return;
    }

    if (group === 'list') {
      const state = flag(args, 'state') as InstallRecord['state'] | undefined;
      const role = flag(args, 'role') as PackageRole | undefined;
      const records = registry.list({ ...(state ? { state } : {}), ...(role ? { role } : {}) });
      if (records.length === 0) {
        console.log('(no packages installed)');
        return;
      }
      for (const record of records) printInstall(record);
      return;
    }

    if (group === 'show') {
      const reference = args.positional[0];
      if (!reference) throw new StrategyError('INVALID_ARGUMENT', 'show requires <id@version>');
      const { packageId, version } = parsePackageRef(reference);
      const record = registry.getInstall(packageId, version);
      printInstall(record);
      console.log(JSON.stringify(record.manifest, null, 2));
      return;
    }

    if (['enable', 'disable', 'uninstall', 'purge'].includes(group)) {
      const reference = args.positional[0];
      if (!reference) throw new StrategyError('INVALID_ARGUMENT', `${group} requires <id@version>`);
      const { packageId, version } = parsePackageRef(reference);
      const record = group === 'enable'
        ? await registry.enable(packageId, version)
        : group === 'disable'
          ? await registry.disable(packageId, version)
          : group === 'uninstall'
            ? await registry.uninstall(packageId, version)
            : await registry.purge(packageId, version);
      printInstall(record);
      await registry.persistNow();
      return;
    }

    if (group === 'export') {
      const reference = args.positional[0];
      const output = flag(args, 'o') ?? flag(args, 'out');
      if (!reference || !output) {
        throw new StrategyError('INVALID_ARGUMENT', 'export requires <id@version> and -o <file.gzpkg>');
      }
      const { packageId, version } = parsePackageRef(reference);
      const record = registry.getInstall(packageId, version);
      const loaded = registry.getPackage(record.checksum);
      await writePackageToZipFile(loaded, output);
      console.log(`exported ${record.packageId}@${record.version} -> ${output}`);
      return;
    }

    if (group === 'default') {
      if (action === 'set') {
        const reference = args.positional[0];
        if (!reference) throw new StrategyError('INVALID_ARGUMENT', 'default set requires <id@version>');
        const { packageId, version } = parsePackageRef(reference);
        const pointer = registry.setDefault(packageId, version, flag(args, 'profile'));
        await registry.persistNow();
        console.log(JSON.stringify(pointer, null, 2));
        return;
      }
      if (action === 'show') {
        console.log(JSON.stringify(registry.snapshotValue().defaultPointers, null, 2));
        return;
      }
    }

    if (group === 'factory-reset') {
      const defaults = registry.list({ role: 'DEFAULT', state: 'ENABLED' });
      if (defaults.length === 0) {
        throw new StrategyError('NO_DEFAULT_STRATEGY', 'No enabled DEFAULT package is installed');
      }
      const target = defaults[0] as InstallRecord;
      const pointer = registry.setDefault(target.packageId, target.version);
      await registry.persistNow();
      console.log(JSON.stringify(pointer, null, 2));
      return;
    }

    if (group === 'profile') {
      if (action === 'create') {
        const profileId = args.positional[0];
        const packageRef = flag(args, 'package');
        if (!profileId || !packageRef) {
          throw new StrategyError(
            'INVALID_ARGUMENT',
            'profile create requires <profileId> --package <id@version>',
          );
        }
        const { packageId, version } = parsePackageRef(packageRef);
        const preset = flag(args, 'preset');
        const parameters = parseParameterAssignments(args.flags.get('set') ?? []);
        const profile = registry.createProfile(packageId, version, {
          profileId,
          parameters,
          ...(preset ? { basePreset: preset } : {}),
        });
        await registry.persistNow();
        printProfile(profile);
        return;
      }
      if (action === 'list') {
        const profileId = args.positional[0];
        const profiles = registry.listProfiles(profileId);
        if (profiles.length === 0) {
          console.log('(no profiles)');
          return;
        }
        for (const profile of profiles) printProfile(profile);
        return;
      }
      if (action === 'show') {
        const reference = args.positional[0];
        if (!reference) throw new StrategyError('INVALID_ARGUMENT', 'profile show requires <id>@<rev>');
        const parsed = parseProfileRevisionId(reference);
        printProfile(registry.getProfile(parsed.profileId, parsed.revision));
        return;
      }
      if (action === 'set') {
        const profileId = args.positional[0];
        const expected = Number(flag(args, 'expected-revision'));
        if (!profileId || !Number.isSafeInteger(expected)) {
          throw new StrategyError(
            'INVALID_ARGUMENT',
            'profile set requires <profileId> --expected-revision <n> key=value...',
          );
        }
        const parameters = parseParameterAssignments(args.positional.slice(1));
        const profile = registry.updateProfile(profileId, { parameters }, expected);
        await registry.persistNow();
        printProfile(profile);
        return;
      }
      if (action === 'delete') {
        const reference = args.positional[0];
        if (!reference) throw new StrategyError('INVALID_ARGUMENT', 'profile delete requires <id>@<rev>');
        const parsed = parseProfileRevisionId(reference);
        registry.deleteProfile(parsed.profileId, parsed.revision);
        await registry.persistNow();
        console.log(`deleted ${reference}`);
        return;
      }
      if (action === 'export') {
        const reference = args.positional[0];
        const output = flag(args, 'o') ?? flag(args, 'out');
        if (!reference || !output) {
          throw new StrategyError('INVALID_ARGUMENT', 'profile export requires <id>@<rev> -o <file>');
        }
        const parsed = parseProfileRevisionId(reference);
        await fs.writeFile(output, registry.exportProfile(parsed.profileId, parsed.revision), 'utf8');
        console.log(`exported ${reference} -> ${output}`);
        return;
      }
      if (action === 'import') {
        const input = args.positional[0];
        if (!input) throw new StrategyError('INVALID_ARGUMENT', 'profile import requires <file>');
        const json = await fs.readFile(input, 'utf8');
        const profile = registry.importProfile(json);
        await registry.persistNow();
        printProfile(profile);
        return;
      }
    }

    if (group === 'bind') {
      const reference = args.positional[0];
      if (!reference) throw new StrategyError('INVALID_ARGUMENT', 'bind requires <id@version>[#profile]');
      const resolved = registry.resolveBinding(parseStrategyRef(reference));
      console.log(JSON.stringify(resolved.binding, null, 2));
      console.log(
        `execution=${resolved.capability.executionModel} adapter=${resolved.capability.adapterVersion}`,
      );
      return;
    }

    if (group === 'run') {
      const reference = args.positional[0];
      if (!reference) throw new StrategyError('INVALID_ARGUMENT', 'run requires <id@version>[#profile]');
      const resolved = registry.resolveBinding(parseStrategyRef(reference));
      const session = await createSessionFromResolvedStrategy(resolved);
      const deals = Number(flag(args, 'deals') ?? '20');
      if (!Number.isSafeInteger(deals) || deals < 1 || deals > 100) {
        throw new StrategyError('INVALID_ARGUMENT', '--deals must be an integer in [1, 100]');
      }
      const seed = flag(args, 'seed') ?? randomSeed();
      if (!/^[0-9a-f]{64}$/i.test(seed)) {
        throw new StrategyError('INVALID_ARGUMENT', '--seed must be 64 hexadecimal characters');
      }
      const match = await MatchController.create({
        mode: 'FOUR_AI',
        seed,
        dealLimit: deals,
        strategy: session,
      });
      const final = await match.automateMatch();
      console.log(
        JSON.stringify(
          {
            binding: resolved.binding,
            seed,
            dealsPerRound: deals,
            rounds: final.rounds,
            result: final.matchResult,
          },
          null,
          2,
        ),
      );
      return;
    }

    printHelp();
    process.exitCode = 2;
  } finally {
    // Registry persists in the methods that need it; this keeps the object alive.
    void registry;
  }
}

function randomSeed(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function printHelp(): void {
  console.log(`Usage: npm run strategy -- <command> [options]

Packages:
  install <dir|file.gzpkg> [--role USER|DEFAULT] [--trust local] [--enable]
  validate <dir|file.gzpkg>
  list [--state STATE] [--role ROLE]
  show <id@version>
  enable|disable|uninstall|purge <id@version>
  export <id@version> -o <file.gzpkg>

Profiles:
  profile create <profileId> --package <id@version> [--preset NAME] [--set key=int ...]
  profile list [profileId]
  profile show <profileId@revision>
  profile set <profileId> --expected-revision <n> key=int ...
  profile delete <profileId@revision>
  profile export <profileId@revision> -o <file.json>
  profile import <file.json>

Defaults and validation:
  default set <id@version> [--profile <profileId@revision>]
  default show
  factory-reset
  bind <id@version>[#profileId@revision]
  run <id@version>[#profileId@revision] [--seed <64 hex>] [--deals N]
  ab [--seeds N] [--deals N]

Global:
  --root <dir>        Registry root (default .card-platform/strategies)
`);
}

main().catch((error: unknown) => {
  if (error instanceof StrategyError) {
    console.error(`${error.code}: ${error.message}`);
  } else if (error instanceof Error) {
    console.error(error.stack ?? error.message);
  } else {
    console.error(String(error));
  }
  process.exitCode = 1;
});
