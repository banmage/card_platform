import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildProfileRevision } from '@card-platform/strategy-runtime';
import { readPackageFromDirectory } from '@card-platform/strategy-runtime/node';
import {
  BASELINE_STRATEGY_EXPLANATION,
  STRATEGY_IMPLEMENTATION_EXPLANATION,
  explainStrategy,
  parameterLabel,
} from '../src/strategyExplain';

const FACTORY_PACKAGE = fileURLToPath(
  new URL('../../../strategies/factory/builtin.pig.mvp-bias', import.meta.url),
);

describe('auditable strategy explanation', () => {
  it('explains package defaults with readable parameter labels and frozen policy rules', async () => {
    const pkg = await readPackageFromDirectory(FACTORY_PACKAGE);
    const explanation = explainStrategy(pkg);

    expect(explanation.parameters).toHaveLength(7);
    const pig = explanation.parameters.find((parameter) => parameter.name === 'light.pig');
    expect(pig).toMatchObject({
      label: '补充亮猪',
      packageDefault: 0,
      effectiveValue: 0,
      source: 'DEFAULT',
      changedFromBaseline: false,
    });

    const policyRule = explanation.policy.rules.find((rule) => rule.id === 'L.pig');
    expect(policyRule).toMatchObject({
      kind: 'scoreTerm',
      phase: 'LIGHTING',
      phaseLabel: '亮牌阶段',
      label: '亮猪',
      activeInPhaseOne: false,
    });
    expect(policyRule?.when).toContain('始终参与');
    expect(policyRule?.effect).toContain('猪');
    expect(policyRule?.weight).toContain('补充亮猪');
    // ADR-0002: the declarative rules are frozen for audit, not executed.
    expect(explanation.policy.executionNote).toContain('尚未参与实际决策');
  });

  it('shows profile overrides, preset values and rule toggles as user-defined content', async () => {
    const pkg = await readPackageFromDirectory(FACTORY_PACKAGE);
    const profile = buildProfileRevision(
      pkg,
      {
        profileId: 'my-cautious',
        basePreset: 'cautious',
        parameters: {
          'play.preserveKeyCards': 5,
          'play.preferLowerRank': 2,
          'play.dumpPenalty': 2,
        },
        ruleToggles: { 'L.pig': false },
      },
      [],
    );

    const explanation = explainStrategy(pkg, profile);
    const preserve = explanation.parameters.find(
      (parameter) => parameter.name === 'play.preserveKeyCards',
    );
    expect(preserve).toMatchObject({
      packageDefault: 1,
      presetValue: 3,
      effectiveValue: 5,
      source: 'PROFILE',
      changedFromBaseline: true,
    });
    expect(preserve?.valueDescription).toContain('关键牌保护权重 5');

    const dump = explanation.parameters.find(
      (parameter) => parameter.name === 'play.dumpPenalty',
    );
    expect(dump).toMatchObject({ presetValue: 2, effectiveValue: 2, source: 'PRESET' });

    expect(explanation.ruleToggles.find((toggle) => toggle.id === 'L.pig')).toMatchObject({
      enabled: false,
      source: 'PROFILE',
    });
  });

  it('keeps a readable fallback for package parameters without a built-in label', () => {
    expect(parameterLabel('custom.unknown')).toBe('custom.unknown');
    expect(parameterLabel('custom.unknown', '导入包自带的标签')).toBe('导入包自带的标签');
  });

  it('documents the rule-derived baseline separately from package parameters', () => {
    expect(BASELINE_STRATEGY_EXPLANATION.lighting.length).toBeGreaterThan(0);
    expect(BASELINE_STRATEGY_EXPLANATION.playing.length).toBeGreaterThan(0);
    expect(
      BASELINE_STRATEGY_EXPLANATION.playing.some((item) => item.ruleRefs.includes('R-46')),
    ).toBe(true);
    expect(
      BASELINE_STRATEGY_EXPLANATION.safeguards.some((item) => item.ruleRefs.includes('ADR-0002')),
    ).toBe(true);
  });

  it('discloses v15-core as the default and V1.5-lite as an incomplete implementation', () => {
    const explanation = STRATEGY_IMPLEMENTATION_EXPLANATION;
    expect(explanation.defaultImplementation).toBe('v15-core');
    expect(explanation.implementations.find(({ id }) => id === 'baseline')).toMatchObject({
      executionModel: 'PARAMETER_ADAPTER',
      isDefault: false,
    });
    expect(explanation.implementations.find(({ id }) => id === 'v15-core')).toMatchObject({
      executionModel: 'NATIVE_V15_CORE',
      isDefault: true,
    });
    expect(
      explanation.implementations.find(({ id }) => id === 'v15-core')?.summary,
    ).toContain('A/B');
    expect(explanation.v15Lite.statusLabel).toContain('非完整 V1.5');
    expect(explanation.v15Lite.activeRules.join('\n')).toContain('S-01');
    expect(explanation.v15Lite.deferredRules.join('\n')).toContain('PBS');
    expect(explanation.v15Lite.deferredRules.join('\n')).toContain('TL-01');
    expect(explanation.v15Lite.signalPolicy).toContain('λ_sig=0');
    expect(explanation.notice).toContain('默认决策实现为原生 V1.5-lite v15-core');
    expect(explanation.notice).toContain('baseline 保留为回退');
  });
});
