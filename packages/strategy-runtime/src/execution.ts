import { fail } from './errors';
import type { ExecutionModel, LoadedPackage } from './types';

/**
 * Phase 1 executes declarative packages through the parameterized baseline
 * adapter (ADR-0002). The policy file is still validated and frozen, but its
 * filters/scoreTerms are not interpreted yet. A package is executable only
 * when every parameter it declares is understood by the adapter.
 */
export const PARAMETER_ADAPTER_VERSION = '1.0.0';

export const SUPPORTED_EXECUTION_PARAMETERS = Object.freeze([
  'light.pig',
  'light.sheep',
  'light.transformer',
  'light.heartA',
  'play.preserveKeyCards',
  'play.preferLowerRank',
  'play.dumpPenalty',
] as const);

export type SupportedExecutionParameter = (typeof SUPPORTED_EXECUTION_PARAMETERS)[number];

export interface ExecutionCapability {
  executable: boolean;
  executionModel: ExecutionModel;
  adapterVersion: string;
  declaredInterpreter?: string;
  supportedParameters: readonly string[];
  unsupportedParameters: readonly string[];
}

const SUPPORTED = new Set<string>(SUPPORTED_EXECUTION_PARAMETERS);

export function inspectExecutionCapability(pkg: LoadedPackage): ExecutionCapability {
  const declaredParameters = Object.keys(pkg.paramsSchema.properties);
  const unsupportedParameters = declaredParameters.filter((name) => !SUPPORTED.has(name));
  return {
    executable: unsupportedParameters.length === 0,
    executionModel: 'PARAMETER_ADAPTER',
    adapterVersion: PARAMETER_ADAPTER_VERSION,
    ...(pkg.manifest.engine.interpreter !== undefined
      ? { declaredInterpreter: pkg.manifest.engine.interpreter }
      : {}),
    supportedParameters: [...SUPPORTED_EXECUTION_PARAMETERS],
    unsupportedParameters,
  };
}

export function assertExecutable(pkg: LoadedPackage): ExecutionCapability {
  const capability = inspectExecutionCapability(pkg);
  if (!capability.executable) {
    fail(
      'PACKAGE_UNSUPPORTED_EXECUTION',
      `Package ${pkg.manifest.packageId}@${pkg.manifest.version} declares parameters not supported by the phase-1 parameter adapter: ${capability.unsupportedParameters.join(', ')}`,
      { unsupportedParameters: capability.unsupportedParameters },
    );
  }
  return capability;
}
