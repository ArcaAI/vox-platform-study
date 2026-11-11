/**
 * TASK-1178 C-4 (AC-7) — `vllm.autoscale`: the saved autoscale POLICY per vLLM pool. global-kv beside
 * `vllm.pools`, platform tier only (OD-5), gateway-only (no vllm replica reads it: nothing scales on
 * its own, OD-3). Validation: 0 <= min <= max <= 16, target > 0, windows 30..3600 s, signal enum.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { autoscalePolicyProblem, VLLM_AUTOSCALE_DEFAULT, VLLM_AUTOSCALE_KEY } from '../descriptors/vllm.descriptors';
import { HOPE_SETTINGS_REGISTRY } from '../registry';

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-autoscale.fixture.json'), 'utf8')) as {
  setting: { key: string; value: Record<string, Record<string, unknown>> };
};
const POLICY = FIXTURE.setting.value.asr;
const validate = (value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow(VLLM_AUTOSCALE_KEY).validate?.(value);

describe('vllm.autoscale descriptor (TASK-1178 C-4)', () => {
  it('is registered under the fixture key as a SYSTEM-only, global-kv json knob written by its service, default no policies', () => {
    expect(VLLM_AUTOSCALE_KEY).toBe(FIXTURE.setting.key);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(VLLM_AUTOSCALE_KEY);
    expect(d).toMatchObject({
      tier: 'global-kv',
      maxScope: 'system',
      globalOnly: true,
      dataType: 'json',
      failMode: 'open-to-default',
      managedBy: 'vllm-autoscale',
    });
    expect(d.consumedBy ?? []).toEqual([]);
    expect(d.default).toEqual({});
    expect(VLLM_AUTOSCALE_DEFAULT).toEqual({});
    expect(validate(d.default)).toBeUndefined();
  });

  it('accepts the fixture value', () => {
    expect(validate(FIXTURE.setting.value)).toBeUndefined();
  });

  it('accepts the bounds: min = max = 0, max 16, windows 30 and 3600', () => {
    expect(validate({ asr: { ...POLICY, minReplicas: 0, maxReplicas: 0 } })).toBeUndefined();
    expect(validate({ asr: { ...POLICY, maxReplicas: 16, scaleUpAfterSeconds: 30, scaleDownAfterSeconds: 3600 } })).toBeUndefined();
  });

  const refusals: Array<[string, Record<string, unknown>, string]> = [
    ['min above max', { minReplicas: 3, maxReplicas: 2 }, 'maxReplicas'],
    ['negative min', { minReplicas: -1 }, 'minReplicas'],
    ['max above 16', { maxReplicas: 17 }, 'maxReplicas'],
    ['fractional max', { maxReplicas: 2.5 }, 'maxReplicas'],
    ['zero target', { target: 0 }, 'target'],
    ['non-number target', { target: '1' }, 'target'],
    ['scale-up window below 30', { scaleUpAfterSeconds: 29 }, 'scaleUpAfterSeconds'],
    ['scale-down window above 3600', { scaleDownAfterSeconds: 3601 }, 'scaleDownAfterSeconds'],
    ['unknown signal', { signal: 'gpu_util' }, 'signal'],
    ['unknown mode', { mode: 'auto' }, 'mode'],
    ['an extra field', { reason: 'x' }, 'reason'],
  ];
  for (const [what, patch, field] of refusals) {
    it(`refuses ${what}, naming the field`, () => {
      const policy = { ...POLICY, ...patch };
      expect(autoscalePolicyProblem(policy)?.field).toBe(field);
      expect(validate({ asr: policy })).toMatch(new RegExp(`pool "asr"`));
    });
  }

  it('refuses a missing field, a non-object map and a bad pool name', () => {
    const { target: _t, ...noTarget } = POLICY;
    expect(autoscalePolicyProblem(noTarget)?.field).toBe('target');
    expect(validate([])).toMatch(/vllm\.autoscale must be a JSON object/);
    expect(validate({ ASR: POLICY })).toMatch(/pool name "ASR"/);
  });
});
