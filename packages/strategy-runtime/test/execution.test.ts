import { describe, expect, it } from 'vitest';
import {
  PARAMETER_ADAPTER_VERSION,
  StrategyError,
  SUPPORTED_EXECUTION_PARAMETERS,
  assertExecutable,
  inspectExecutionCapability,
} from '../src/index';
import { buildTestPackage, testParamsSchema } from './helpers';

describe('execution capability', () => {
  it('accepts the phase-1 parameter subset', () => {
    const pkg = buildTestPackage();
    const capability = inspectExecutionCapability(pkg);
    expect(capability).toMatchObject({
      executable: true,
      executionModel: 'PARAMETER_ADAPTER',
      adapterVersion: PARAMETER_ADAPTER_VERSION,
      declaredInterpreter: 'pig.declarative/1',
      unsupportedParameters: [],
    });
    expect(capability.supportedParameters).toEqual([...SUPPORTED_EXECUTION_PARAMETERS]);
    expect(assertExecutable(pkg)).toEqual(capability);
  });

  it('accepts every declared supported parameter', () => {
    const properties = Object.fromEntries(
      SUPPORTED_EXECUTION_PARAMETERS.map((name) => [
        name,
        { type: 'integer', minimum: 0, maximum: 5, default: 0 },
      ]),
    );
    const pkg = buildTestPackage({
      paramsSchema: { type: 'object', additionalProperties: false, properties },
    });
    expect(inspectExecutionCapability(pkg).executable).toBe(true);
  });

  it('reports and rejects unsupported parameters without silently ignoring them', () => {
    const pkg = buildTestPackage({
      paramsSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ...testParamsSchema.properties,
          'play.unsupportedKnob': { type: 'integer', minimum: 0, maximum: 5, default: 1 },
        },
      },
    });
    const capability = inspectExecutionCapability(pkg);
    expect(capability.executable).toBe(false);
    expect(capability.unsupportedParameters).toEqual(['play.unsupportedKnob']);

    try {
      assertExecutable(pkg);
      throw new Error('Expected assertExecutable to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(StrategyError);
      expect((error as StrategyError).code).toBe('PACKAGE_UNSUPPORTED_EXECUTION');
      expect((error as StrategyError).details).toEqual({
        unsupportedParameters: ['play.unsupportedKnob'],
      });
    }
  });
});
