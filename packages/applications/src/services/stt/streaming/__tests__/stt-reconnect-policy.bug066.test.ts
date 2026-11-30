// BUG-066 OD-2 (owner decision 2026-10-31) — the client reconnect policy is GOVERNED configuration
// on the standard tenant → SYSTEM cascade, resolved by the gateway for the request tenant and served
// to the client on the stream-session create response.
//
// Wave-2 review (orchestrator under owner delegation, 2026-10-31): the resume grace window it is
// served beside is PLATFORM-only (it holds GPU slots shared across tenants), and the three client
// keys are bounded (`STT_RECONNECT_POLICY_BOUNDS`, `@arcaai/types`) at write and at resolution.

import { describe, expect, it } from 'vitest';
import { isTenantVisibleSetting } from '../../../settings-registry/catalog-visibility';
import { HOPE_SETTINGS_REGISTRY } from '../../../settings-registry/registry';
import {
  STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
  STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
  STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_GATEWAY_DEFAULTS,
  STT_RESUME_GRACE_MS_KEY,
} from '../../../settings-registry/descriptors/stt-gateway.descriptors';
import { resolveSttReconnectPolicy } from '../stt-reconnect-policy';

// TASK-1184 W8 E1 (OD-W7-34) — the ack-stall liveness timeout is the fourth client key, governed
// exactly like the three reconnect keys.
const CLIENT_KEYS = [
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
  // TASK-1184 W8 E2 (OD-W7-37) — the connect/handshake timeout is the fifth, governed the same way.
  STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
  // TASK-1184 OD-W7-60 (F-E6-11) — the idle ping interval is the sixth, governed the same way.
  STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
];

/**
 * A `TenantSettingsService.resolve` double with the real cascade semantics: tenant row (only when
 * the key's `maxScope` admits a tenant and a tenant is named) → SYSTEM row → descriptor default.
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
  it.each(CLIENT_KEYS)('%s is a TENANT-cascaded tuning knob (tenant → SYSTEM)', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.dataType).toBe('number');
    expect(descriptor.maxScope).toBe('tenant');
    expect(descriptor.globalOnly).toBeFalsy();
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.consumedBy).toBeUndefined();
  });

  // Stage-③ finding (2026-10-31): `Service Runtime` is a platform-only category in the tenant
  // catalog (`settings-catalog.controller.test.ts`). The tenant-editable client keys live under the
  // existing live-transcription category instead, and a tenant admin can actually see them.
  it.each(CLIENT_KEYS)('%s is in the tenant-visible "STT Streaming" category, not "Service Runtime"', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.category).toBe('STT Streaming');
    expect(isTenantVisibleSetting(descriptor)).toBe(true);
  });

  it('no tenant-visible key sits in the platform-only "Service Runtime" category', () => {
    const leaked = HOPE_SETTINGS_REGISTRY.list().filter((d) => d.category === 'Service Runtime' && isTenantVisibleSetting(d));
    expect(leaked.map((d) => d.key)).toEqual([]);
  });

  it('the resume grace window is PLATFORM-only again (wave-2 review)', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_RESUME_GRACE_MS_KEY);
    expect(descriptor.maxScope).toBe('system');
    expect(descriptor.globalOnly).toBe(true);
  });

  it('SYSTEM defaults are 5 attempts / 1 s / 15 s cap / 60 s grace (grace raised by TASK-1184 W2e, OD-W7-19)', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY).default).toBe(5);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY).default).toBe(1_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY).default).toBe(15_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_RESUME_GRACE_MS_KEY).default).toBe(60_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY).default).toBe(10_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_CONNECT_TIMEOUT_MS_KEY).default).toBe(10_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY).default).toBe(15_000);
    for (const key of [...CLIENT_KEYS, STT_RESUME_GRACE_MS_KEY]) {
      expect(HOPE_SETTINGS_REGISTRY.getOrThrow(key).default).toBe(STT_GATEWAY_DEFAULTS[key as keyof typeof STT_GATEWAY_DEFAULTS]);
    }
  });

  it.each([
    [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY, [0, 11, 2.5, -1], [1, 10]],
    [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY, [249, 10_001, 0], [250, 10_000]],
    [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY, [249, 30_001], [250, 30_000]],
    [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY, [1_999, 60_001, 2_500.5, 0], [2_000, 60_000]],
    [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY, [999, 30_001, 1_500.5, 0], [1_000, 30_000]],
    [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY, [4_999, 60_001, 5_000.5, 0], [5_000, 60_000]],
    [STT_RESUME_GRACE_MS_KEY, [0, -1, 1.5, 2 ** 31], [1, 2 ** 31 - 1]],
  ])('%s refuses out-of-bounds writes and accepts its edges', (key, refused, accepted) => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(key).validate!;
    for (const value of refused) expect(validate(value), `${key}=${value}`).toEqual(expect.any(String));
    for (const value of accepted) expect(validate(value), `${key}=${value}`).toBeUndefined();
  });
});

describe('BUG-066 OD-2 — resolveSttReconnectPolicy', () => {
  it('absent everywhere → the SYSTEM defaults', () => {
    const resolved = resolveSttReconnectPolicy(settingsWith({}), 'tenant-a');
    expect(resolved.policy).toEqual({
      maxAttempts: 5,
      baseDelayMs: 1_000,
      maxDelayMs: 15_000,
      resumeGraceMs: 60_000,
      ackStallTimeoutMs: 10_000,
      connectTimeoutMs: 10_000,
      idlePingIntervalMs: 15_000,
    });
    expect(resolved.sources.resumeGraceMs).toBe('code-default');
    expect(resolved.sources.ackStallTimeoutMs).toBe('code-default');
    expect(resolved.sources.connectTimeoutMs).toBe('code-default');
    expect(resolved.sources.idlePingIntervalMs).toBe('code-default');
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
      system: { [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 8 },
      tenants: { 'tenant-a': { [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 9 } },
    });
    const a = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(a.policy.maxAttempts).toBe(9);
    expect(a.sources.maxAttempts).toBe('tenant');
    // Another tenant still gets the SYSTEM value — a tenant row never leaks across tenants.
    expect(resolveSttReconnectPolicy(settings, 'tenant-b').policy.maxAttempts).toBe(8);
  });

  it('a tenant row for the PLATFORM-only resume grace window is ignored', () => {
    const settings = settingsWith({ system: { [STT_RESUME_GRACE_MS_KEY]: 30_000 }, tenants: { 'tenant-a': { [STT_RESUME_GRACE_MS_KEY]: 600_000 } } });
    const resolved = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(resolved.policy.resumeGraceMs).toBe(30_000);
    expect(resolved.sources.resumeGraceMs).toBe('system');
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

  it('a stored value outside the bounds (written before they existed) is clamped, never served raw', () => {
    const settings = settingsWith({
      tenants: {
        'tenant-a': {
          [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: 500,
          [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 10,
          [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY]: 10 ** 9,
        },
      },
    });
    expect(resolveSttReconnectPolicy(settings, 'tenant-a').policy).toEqual({
      maxAttempts: 10,
      baseDelayMs: 250,
      maxDelayMs: 30_000,
      resumeGraceMs: 60_000,
      ackStallTimeoutMs: 10_000,
      connectTimeoutMs: 10_000,
      idlePingIntervalMs: 15_000,
    });
  });

  it('ackStallTimeoutMs cascades tenant → SYSTEM → code default, per tenant', () => {
    const settings = settingsWith({
      system: { [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: 20_000 },
      tenants: { 'tenant-a': { [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: 5_000 } },
    });
    const a = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(a.policy.ackStallTimeoutMs).toBe(5_000);
    expect(a.sources.ackStallTimeoutMs).toBe('tenant');
    const b = resolveSttReconnectPolicy(settings, 'tenant-b');
    expect(b.policy.ackStallTimeoutMs).toBe(20_000);
    expect(b.sources.ackStallTimeoutMs).toBe('system');
    expect(resolveSttReconnectPolicy(settingsWith({}), 'tenant-a').policy.ackStallTimeoutMs).toBe(10_000);
  });

  it('a stored ackStallTimeoutMs outside 2 s .. 60 s is clamped', () => {
    expect(
      resolveSttReconnectPolicy(settingsWith({ tenants: { 'tenant-a': { [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: 500 } } }), 'tenant-a').policy
        .ackStallTimeoutMs,
    ).toBe(2_000);
    expect(
      resolveSttReconnectPolicy(settingsWith({ system: { [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: 10 ** 9 } }), 'tenant-a').policy.ackStallTimeoutMs,
    ).toBe(60_000);
  });

  it('connectTimeoutMs cascades tenant → SYSTEM → code default, per tenant (TASK-1184 W8 E2)', () => {
    const settings = settingsWith({
      system: { [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: 8_000 },
      tenants: { 'tenant-a': { [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: 3_000 } },
    });
    const a = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(a.policy.connectTimeoutMs).toBe(3_000);
    expect(a.sources.connectTimeoutMs).toBe('tenant');
    const b = resolveSttReconnectPolicy(settings, 'tenant-b');
    expect(b.policy.connectTimeoutMs).toBe(8_000);
    expect(b.sources.connectTimeoutMs).toBe('system');
    expect(resolveSttReconnectPolicy(settingsWith({}), 'tenant-a').policy.connectTimeoutMs).toBe(10_000);
  });

  it('a stored connectTimeoutMs outside 1 s .. 30 s is clamped', () => {
    expect(
      resolveSttReconnectPolicy(settingsWith({ tenants: { 'tenant-a': { [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: 500 } } }), 'tenant-a').policy
        .connectTimeoutMs,
    ).toBe(1_000);
    expect(
      resolveSttReconnectPolicy(settingsWith({ system: { [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: 10 ** 9 } }), 'tenant-a').policy.connectTimeoutMs,
    ).toBe(30_000);
  });

  it('idlePingIntervalMs cascades tenant → SYSTEM → code default, per tenant (TASK-1184 OD-W7-60)', () => {
    const settings = settingsWith({
      system: { [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: 30_000 },
      tenants: { 'tenant-a': { [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: 8_000 } },
    });
    const a = resolveSttReconnectPolicy(settings, 'tenant-a');
    expect(a.policy.idlePingIntervalMs).toBe(8_000);
    expect(a.sources.idlePingIntervalMs).toBe('tenant');
    const b = resolveSttReconnectPolicy(settings, 'tenant-b');
    expect(b.policy.idlePingIntervalMs).toBe(30_000);
    expect(b.sources.idlePingIntervalMs).toBe('system');
    expect(resolveSttReconnectPolicy(settingsWith({}), 'tenant-a').policy.idlePingIntervalMs).toBe(15_000);
  });

  it('a stored idlePingIntervalMs outside 5 s .. 60 s is clamped', () => {
    expect(
      resolveSttReconnectPolicy(settingsWith({ tenants: { 'tenant-a': { [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: 1_000 } } }), 'tenant-a').policy
        .idlePingIntervalMs,
    ).toBe(5_000);
    expect(
      resolveSttReconnectPolicy(settingsWith({ system: { [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: 10 ** 9 } }), 'tenant-a').policy.idlePingIntervalMs,
    ).toBe(60_000);
  });

  it('a cap below the base delay is raised to the base — the backoff never shrinks', () => {
    const settings = settingsWith({
      tenants: { 'tenant-a': { [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: 4_000, [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY]: 2_000 } },
    });
    expect(resolveSttReconnectPolicy(settings, 'tenant-a').policy.maxDelayMs).toBe(4_000);
  });
});
