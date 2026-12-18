import type { PlayDecision, PlayDecisionContext, StrategyHint } from '@card-platform/pig-domain';
import { NO_SIGNAL_SYSTEM, type PlaySignalSystem, type SignalLogEntry } from './playSignal';
import {
  NATIVE_SIGNAL_IMPLEMENTATION_ID,
  type SignalDefinition,
  type SignalHintMode,
  type SignalSystemVersion,
} from './signalSystem';
import type { StrategySystemVersion } from './strategySystem';
import { V15_SIGNAL_SYSTEM } from './v15/signals';

/** Runtime registry keyed by the stable `SignalDefinition.implementationId`. */
export interface SignalImplementationRegistry {
  resolve(implementationId: string): PlaySignalSystem | null;
}

/** The only implementations shipped with the first release. */
export const DEFAULT_SIGNAL_IMPLEMENTATION_REGISTRY: SignalImplementationRegistry =
  Object.freeze({
    resolve(implementationId: string): PlaySignalSystem | null {
      if (implementationId === NATIVE_SIGNAL_IMPLEMENTATION_ID) return V15_SIGNAL_SYSTEM;
      if (implementationId === 'none') return NO_SIGNAL_SYSTEM;
      return null;
    },
  });

export type SignalMountWarningCode =
  | 'UNKNOWN_SIGNAL'
  | 'DISABLED_SIGNAL'
  | 'MISSING_IMPLEMENTATION'
  /** Stored config hash does not match the mounted content; audit it before use. */
  | 'CONFIG_HASH_MISMATCH'
  /** V2 embeds its own conventions; the independently mounted signal system is recorded but never used for V2 play. */
  | 'V2_SIGNAL_IGNORED';

export interface SignalMountWarning {
  readonly code: SignalMountWarningCode;
  readonly message: string;
  readonly signalId?: string;
  readonly implementationId?: string;
}

export type SignalMountMode = 'EXPLICIT' | 'INHERITED';

export interface CompileSignalRuntimeOptions {
  readonly registry?: SignalImplementationRegistry;
  /**
   * `EXPLICIT` mounting fails when an enabled signal's implementation is
   * missing. `INHERITED` (the default) degrades to `none` and records a warning.
   */
  readonly mode?: SignalMountMode;
}

export interface MountedSignalRuntime {
  readonly systemId: string;
  readonly version: number;
  readonly configHash: string;
  readonly hintMode: SignalHintMode;
  /** Only signal ids that exist and are enabled in the mounted signal version. */
  readonly effectiveTrust: Readonly<Record<string, number>>;
  readonly runtime: PlaySignalSystem;
  readonly warnings: readonly SignalMountWarning[];
  /** True when an inherited mount fell back to `none` because of a missing impl. */
  readonly degraded: boolean;
}

export class MissingSignalImplementationError extends Error {
  readonly implementationId: string;

  constructor(implementationId: string) {
    super(
      `Signal implementation "${implementationId}" is not registered; choose another signal version or restore the implementation`,
    );
    this.name = 'MissingSignalImplementationError';
    this.implementationId = implementationId;
  }
}

function sortedTrust(
  trust: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(trust).sort(([left], [right]) => (left < right ? -1 : 1)),
    ),
  );
}

/**
 * Wraps a resolved implementation so only enabled, defined signal ids can
 * reach the strategy layer. `hints` is suppressed unless the mounted version is
 * `PUBLIC_HINTS`; `annotate` always runs because logs are the log-only mode.
 */
function wrapSignalRuntime(
  systemId: string,
  version: number,
  description: string,
  hintMode: SignalHintMode,
  effectiveTrust: Readonly<Record<string, number>>,
  enabled: ReadonlySet<string>,
  base: PlaySignalSystem,
): PlaySignalSystem {
  return Object.freeze({
    id: systemId,
    version: String(version),
    description,
    hints(context: PlayDecisionContext): readonly StrategyHint[] {
      if (hintMode !== 'PUBLIC_HINTS') return [];
      return base
        .hints(context)
        .filter(
          (hint) => enabled.has(hint.signalId) && (effectiveTrust[hint.signalId] ?? 0) > 0,
        );
    },
    annotate(
      context: PlayDecisionContext,
      decision: PlayDecision,
    ): readonly SignalLogEntry[] {
      return base.annotate(context, decision).filter((log) => enabled.has(log.signalId));
    },
  });
}

function resolveEnabledSignals(
  version: SignalSystemVersion,
  registry: SignalImplementationRegistry,
  mode: SignalMountMode,
  warnings: SignalMountWarning[],
): { readonly runtime: PlaySignalSystem; readonly degraded: boolean } {
  const enabled = version.signals.filter((signal: SignalDefinition) => signal.enabled);
  if (enabled.length === 0) {
    return { runtime: NO_SIGNAL_SYSTEM, degraded: false };
  }
  let primary: PlaySignalSystem | null = null;
  const missing = new Set<string>();
  for (const signal of enabled) {
    const resolved = registry.resolve(signal.implementationId);
    if (!resolved) {
      missing.add(signal.implementationId);
      warnings.push({
        code: 'MISSING_IMPLEMENTATION',
        message: `Signal ${signal.id} references unknown implementation "${signal.implementationId}"`,
        signalId: signal.id,
        implementationId: signal.implementationId,
      });
      continue;
    }
    primary ??= resolved;
  }
  if (missing.size > 0) {
    if (mode === 'EXPLICIT') {
      throw new MissingSignalImplementationError([...missing].sort()[0]!);
    }
    return { runtime: NO_SIGNAL_SYSTEM, degraded: true };
  }
  return { runtime: primary ?? NO_SIGNAL_SYSTEM, degraded: false };
}

/**
 * Compiles a mounted signal version plus a strategy version's `signalTrust`
 * into a runtime-ready configuration.
 *
 * The effective trust only contains ids that exist and are enabled in the
 * mounted signal version. Unknown ids are ignored with `UNKNOWN_SIGNAL` and
 * never throw during an inherited mount; explicit mounts fail loudly when an
 * enabled definition cannot be resolved.
 */
export function compileSignalRuntime(
  systemId: string,
  version: SignalSystemVersion,
  strategyVersion: StrategySystemVersion,
  options: CompileSignalRuntimeOptions = {},
): MountedSignalRuntime {
  const registry = options.registry ?? DEFAULT_SIGNAL_IMPLEMENTATION_REGISTRY;
  const mode = options.mode ?? 'INHERITED';
  const warnings: SignalMountWarning[] = [];
  const definitions = new Map(version.signals.map((signal) => [signal.id, signal]));
  const enabled = new Set(
    version.signals.filter((signal) => signal.enabled).map((signal) => signal.id),
  );

  const effectiveTrust: Record<string, number> = {};
  for (const binding of strategyVersion.signalTrust) {
    const definition = definitions.get(binding.signalId);
    if (!definition) {
      warnings.push({
        code: 'UNKNOWN_SIGNAL',
        message: `Strategy ${strategyVersion.version} references unknown signal ${binding.signalId}`,
        signalId: binding.signalId,
      });
      continue;
    }
    if (!definition.enabled) {
      warnings.push({
        code: 'DISABLED_SIGNAL',
        message: `Signal ${binding.signalId} is disabled in signal version ${version.version}`,
        signalId: binding.signalId,
      });
      continue;
    }
    effectiveTrust[binding.signalId] = binding.weight;
  }

  const resolved = resolveEnabledSignals(version, registry, mode, warnings);
  const runtime = wrapSignalRuntime(
    systemId,
    version.version,
    version.description,
    version.hintMode,
    effectiveTrust,
    enabled,
    resolved.runtime,
  );

  return Object.freeze({
    systemId,
    version: version.version,
    configHash: version.configHash,
    hintMode: version.hintMode,
    effectiveTrust: sortedTrust(effectiveTrust),
    runtime,
    warnings: Object.freeze(warnings),
    degraded: resolved.degraded,
  });
}

export function signalRuntimeConfigurationPayload(
  mounted: MountedSignalRuntime,
): Record<string, unknown> {
  return {
    systemId: mounted.systemId,
    version: mounted.version,
    configHash: mounted.configHash,
    hintMode: mounted.hintMode,
    effectiveTrust: mounted.effectiveTrust,
  };
}
