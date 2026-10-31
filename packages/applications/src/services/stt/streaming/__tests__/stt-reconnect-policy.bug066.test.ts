// BUG-066 OD-2 (owner decision 2026-10-31) — the client reconnect policy and the resume grace
// window are GOVERNED configuration on the standard tenant → SYSTEM cascade, resolved by the
// gateway for the request tenant and served to the client on the stream-session create response.
//
// Before this, the policy was a literal in the admin console hook (5 / 1 s / 15 s) and the grace
// window was platform-only, so a tenant on a poor network could neither lengthen its reconnect
// budget nor the window the gateway holds a dropped session for.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../../../settings-registry/registry';
import {
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_GATEWAY_DEFAULTS,
  STT_RESUME_GRACE_MS_KEY,
} from '../../../settings-registry/descriptors/stt-gateway.descriptors';
import { resolveSttReconnectPolicy } from '../stt-reconnect-policy';

const POLICY_KEYS = [
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_RESUME_GRACE_MS_KEY,
];

/**
 * A `TenantSettingsService.resolve` double with the real cascade semantics: tenant row (when the
 * key is tenant-scoped and a tenant is named) → SYSTEM row → descriptor default.
 */
function settingsWith(rows: { system?: Record<string, unknown>; tenants?: Record<string, Record<string, unknown>> }) {
  return {
    resolve: <T>(key: string, tenantId: string | null) => {
      const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
      const tenantValue = tenantId && descriptor.maxScope !== 'system' ? rows.tenants?.[tenantId]?.[key] : undefined;
      if (tenantValue !== undefined) return { key, value: tenantValue as T, source: 'tenant' as const };
      const systemValue = rows.system?.[key];
      if (systemValue !== undefined) return { key, value: systemValue as T, source: 'system' as const };
      return { key, value: descriptor.default as T, source: 'code-default' as const };
    },
  };
}

describe('BUG-066 OD-2 — reconnect policy descriptors', () => {
  it.each(POLICY_KEYS)('%s is a TENANT-cascaded tuning knob (tenant → SYSTEM), not platform-only', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.dataType).toBe('number');
    expect(descriptor.maxScope).toBe('tenant');
    expect(descriptor.globalOnly).toBeFalsy();
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.consumedBy).toBeUndefined();
  });

  it('SYSTEM defaults are today’s 5 attempts / 1 s / 15 s cap / 15 s grace — a retiering, not a re-tuning', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY).default).toBe(5);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY).default).toBe(1_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY).default).toBe(15_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_RESUME_GRACE_MS_KEY).default).toBe(15_000);
    for (const key of POLICY_KEYS)
      expect(HOPE_SETTINGS_REGISTRY.getOrThrow(key).default).toBe(STT_GATEWAY_DEFAULTS[key as keyof typeof STT_GATEWAY_DEFAULTS]);
  });

  it.each(POLICY_KEYS)('%s refuses a write that is not a positive integer', (key) => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(key).validate!;
    expect(validate(0)).toEqual(expect.any(String));
    expect(validate(-1)).toEqual(expect.any(String));
    expect(validate(1.5)).toEqual(expect.any(String));
    expect(validate(3)).toBeUndefined();
  });
});

describe('BUG-066 OD-2 — resolveSttReconnectPolicy', () => {
  it('absent everywhere → the SYSTEM defaults', () => {
    const resolved = resolveSttReconnectPolicy(settingsWith({}), 'tenant-a');
    expect(resolved.policy).toEqual({ maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 15_000 });
    expect(resolved.sources.resumeGraceMs).toBe('code-default');
  });

  it('a SYSTEM row applies to a tenant with no opinion', () => {
    const settings = settingsWith({ system: { [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 8, [STT_RESUME_GRACE_MS_KEY]: 30_000 } });
    const resolved = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(resolved.policy.maxAttempts).toBe(8);
    expect(resolved.policy.resumeGraceMs).toBe(30_000);
    expect(resolved.sources.maxAttempts).toBe('system');
  });

  it("the tenant's own row overrides SYSTEM — and only for that tenant", () => {
    const settings = settingsWith({
      system: { [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 8, [STT_RESUME_GRACE_MS_KEY]: 30_000 },
      tenants: { 'tenant-a': { [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 12, [STT_RESUME_GRACE_MS_KEY]: 45_000 } },
    });
    const a = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(a.policy.maxAttempts).toBe(12);
    expect(a.policy.resumeGraceMs).toBe(45_000);
    expect(a.sources.maxAttempts).toBe('tenant');
    // Another tenant still gets the SYSTEM value — a tenant row never leaks across tenants.
    const b = resolveSttReconnectPolicy(settings, 'tenant-b');
    expect(b.policy.maxAttempts).toBe(8);
    expect(b.policy.resumeGraceMs).toBe(30_000);
  });

  it('no tenant in context resolves SYSTEM only', () => {
    const settings = settingsWith({
      system: { [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 2_000 },
      tenants: { 'tenant-a': { [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 500 } },
    });
    expect(resolveSttReconnectPolicy(settings, null).policy.baseDelayMs).toBe(2_000);
  });

  it('an unusable stored value falls to the code default rather than disabling reconnect', () => {
    const settings = settingsWith({ system: { [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 0, [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 'x' } });
    const resolved = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(resolved.policy.maxAttempts).toBe(5);
    expect(resolved.policy.baseDelayMs).toBe(1_000);
  });

  it('a cap below the base delay is raised to the base — the backoff never shrinks', () => {
    const settings = settingsWith({
      tenants: { 'tenant-a': { [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 4_000, [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY]: 2_000 } },
    });
    const resolved = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(resolved.policy.maxDelayMs).toBe(4_000);
  });
});
