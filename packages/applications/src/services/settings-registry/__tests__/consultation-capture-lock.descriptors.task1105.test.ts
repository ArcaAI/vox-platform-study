/**
 * TASK-1105 L1 (T5) — the three capture-lock settings: registered under the frozen keys, at the
 * frozen scopes and defaults, all `open-to-default`. The two switches are tenant-scoped (tenant →
 * SYSTEM cascade); the lease length is platform-only.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  CONSULTATION_CAPTURE_EXCLUSIVE_DEFAULT,
  CONSULTATION_CAPTURE_EXCLUSIVE_KEY,
  CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT,
  CONSULTATION_CAPTURE_LEASE_SECONDS_KEY,
  CONSULTATION_CAPTURE_STOP_IS_FINAL_DEFAULT,
  CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY,
  CONSULTATION_LIFECYCLE_SETTINGS,
} from '../descriptors/consultation-lifecycle.descriptors';
import { STT_GATEWAY_DEFAULTS, STT_RESUME_GRACE_MS_KEY } from '../descriptors/stt-gateway.descriptors';

const problem = (key: string, value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow(key).validate?.(value);

describe('TASK-1105 — capture-lock settings descriptors', () => {
  it('registers the three frozen keys in the lifecycle descriptor set', () => {
    expect(CONSULTATION_CAPTURE_EXCLUSIVE_KEY).toBe('consultation.capture.exclusive');
    expect(CONSULTATION_CAPTURE_LEASE_SECONDS_KEY).toBe('consultation.capture.leaseSeconds');
    expect(CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY).toBe('consultation.capture.stopIsFinal');
    for (const key of [CONSULTATION_CAPTURE_EXCLUSIVE_KEY, CONSULTATION_CAPTURE_LEASE_SECONDS_KEY, CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY]) {
      const d = CONSULTATION_LIFECYCLE_SETTINGS.find((descriptor) => descriptor.key === key);
      expect(d, key).toBeDefined();
      expect(HOPE_SETTINGS_REGISTRY.get(key), key).toBe(d);
      expect(d).toMatchObject({ tier: 'global-kv', failMode: 'open-to-default', editableBy: 'GlobalSetting', sensitivity: 'internal' });
      expect(d?.consumedBy, `${key} is read by the gateway and the lifecycle, never on the pull route`).toBeUndefined();
    }
  });

  it('exclusive: boolean, tenant scope, default false (OD-2)', () => {
    expect(CONSULTATION_CAPTURE_EXCLUSIVE_DEFAULT).toBe(false);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(CONSULTATION_CAPTURE_EXCLUSIVE_KEY);
    expect(d).toMatchObject({ dataType: 'boolean', maxScope: 'tenant', default: false });
    expect(d.globalOnly).not.toBe(true);
  });

  it('stopIsFinal: boolean, tenant scope, default false (OD-6)', () => {
    expect(CONSULTATION_CAPTURE_STOP_IS_FINAL_DEFAULT).toBe(false);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY);
    expect(d).toMatchObject({ dataType: 'boolean', maxScope: 'tenant', default: false });
    expect(d.globalOnly).not.toBe(true);
  });

  it('leaseSeconds: number, platform-only, default 180 — three times the default WS resume grace (TASK-1184 OD-W7-19a)', () => {
    expect(CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT).toBe(180);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(CONSULTATION_CAPTURE_LEASE_SECONDS_KEY)).toMatchObject({
      dataType: 'number',
      maxScope: 'system',
      globalOnly: true,
      default: 180,
    });
    expect(CONSULTATION_CAPTURE_LEASE_SECONDS_DEFAULT * 1000).toBeGreaterThanOrEqual(2 * Number(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY]));
  });

  it('leaseSeconds accepts whole seconds 20..300 only', () => {
    for (const ok of [20, 45, 300]) expect(problem(CONSULTATION_CAPTURE_LEASE_SECONDS_KEY, ok), String(ok)).toBeUndefined();
    for (const bad of [19, 301, 45.5, '45', null, -1]) {
      expect(problem(CONSULTATION_CAPTURE_LEASE_SECONDS_KEY, bad), String(bad)).toEqual(expect.any(String));
    }
  });
});
