/**
 * TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — how long the gateway's stream-ticket store may be down
 * before `/health/ready` fails, so traffic drains off a pod whose ticket client is dead.
 *
 * Pinned, because each fails silently when it drifts:
 *  1. The exact key — the readiness monitor reads it by name.
 *  2. Platform-only `global-kv`, open-to-default, NOT `consumedBy` (the gateway reads it about itself).
 *  3. Default 15 000 ms: above a healthy Sentinel failover (switch 7.5–7.9 s, writes back ≤ 15 s in
 *     E-6), so a normal failover never drains every pod on this check, far below the minutes E-6 lost.
 *  4. Bounds 3 000–120 000 ms, whole numbers, refused rather than clamped.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  GATEWAY_READINESS_SETTINGS,
  GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT,
  GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY,
} from '../descriptors/gateway-readiness.descriptors';

const KEY = 'gatewayReadiness.ticketStoreGraceMs';

describe('TASK-1184 W10b — gatewayReadiness.ticketStoreGraceMs', () => {
  it('is registered under its exact key', () => {
    expect(GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY).toBe(KEY);
    expect(GATEWAY_READINESS_SETTINGS.map((d) => d.key)).toEqual([KEY]);
    expect(HOPE_SETTINGS_REGISTRY.has(KEY)).toBe(true);
  });

  it('defaults to 15 000 ms', () => {
    expect(GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT).toBe(15_000);
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).default).toBe(15_000);
  });

  it('is a platform-only global-kv number that fails open to the default and is not pulled by a service', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d).toMatchObject({ tier: 'global-kv', dataType: 'number', maxScope: 'system', globalOnly: true, failMode: 'open-to-default' });
    expect(d.consumedBy).toBeUndefined();
  });

  it('accepts whole milliseconds from 3 000 to 120 000 and refuses everything else', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate!;
    for (const ok of [3_000, 15_000, 120_000]) expect(validate(ok), String(ok)).toBeUndefined();
    for (const bad of [2_999, 120_001, 0, -1, 15_000.5, Number.NaN, '15000', null]) {
      expect(validate(bad), String(bad)).toEqual(expect.any(String));
    }
  });
});
