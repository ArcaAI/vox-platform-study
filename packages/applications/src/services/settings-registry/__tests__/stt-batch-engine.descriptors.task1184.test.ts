// TASK-1184 W5 — the governed settings behind batch STT on Temporal.
//
// `stt.batch.engine` is the flag (SYSTEM, default `dramatiq`: nothing changes until a platform
// admin flips it). `stt.batch.perTenantMaxInFlight` is the fairness cap, tenant → SYSTEM.
// `stt.batch.temporal.pool` and `stt.batch.fairness.releaseIntervalSeconds` are platform knobs.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  STT_BATCH_DEFAULTS,
  STT_BATCH_ENGINE_KEY,
  STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY,
  STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY,
  STT_BATCH_TEMPORAL_POOL_KEY,
} from '../descriptors/stt-gateway.descriptors';
import {
  STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS_KEY,
  STT_BATCH_TEMPORAL_TRANSIT_KEY_NAME_KEY,
  STT_BATCH_TEMPORAL_TRANSIT_MOUNT_KEY,
} from '../descriptors/stt-runtime.descriptors';

describe('TASK-1184 — stt.batch.engine', () => {
  const descriptor = () => HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_ENGINE_KEY);

  it('is a SYSTEM-tier enum that defaults to dramatiq', () => {
    expect(descriptor().tier).toBe('global-kv');
    expect(descriptor().dataType).toBe('enum');
    expect(descriptor().maxScope).toBe('system');
    expect(descriptor().globalOnly).toBe(true);
    expect(descriptor().failMode).toBe('open-to-default');
    expect(descriptor().default).toBe('dramatiq');
    expect(STT_BATCH_DEFAULTS[STT_BATCH_ENGINE_KEY]).toBe('dramatiq');
  });

  it('accepts only the two engines', () => {
    expect(descriptor().validate?.('dramatiq')).toBeUndefined();
    expect(descriptor().validate?.('temporal')).toBeUndefined();
    expect(descriptor().validate?.('celery')).toMatch(/dramatiq|temporal/);
  });

  it('is read by the gateway only (no Python consumer)', () => {
    expect(descriptor().consumedBy).toBeUndefined();
  });
});

describe('TASK-1184 — stt.batch.perTenantMaxInFlight', () => {
  const descriptor = () => HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY);

  it('cascades tenant → SYSTEM, written by platform admins only (OD-31)', () => {
    expect(descriptor().tier).toBe('global-kv');
    expect(descriptor().dataType).toBe('number');
    expect(descriptor().maxScope).toBe('tenant');
    // OD-31: the batch pool is shared GPU capacity, so a tenant admin must not raise its own share.
    expect(descriptor().globalOnly).toBe(true);
    expect(descriptor().failMode).toBe('open-to-default');
  });

  it('refuses a cap that would stop a tenant or flood the pool', () => {
    expect(descriptor().validate?.(4)).toBeUndefined();
    expect(descriptor().validate?.(0)).toBeTruthy();
    expect(descriptor().validate?.(1.5)).toBeTruthy();
    expect(descriptor().validate?.(10_000)).toBeTruthy();
  });
});

describe('TASK-1184 — pool and release cadence', () => {
  it('the pool is a SYSTEM string, validated as a task-queue suffix', () => {
    const pool = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_TEMPORAL_POOL_KEY);
    expect(pool.maxScope).toBe('system');
    expect(pool.default).toBe('default');
    expect(pool.validate?.('a6000')).toBeUndefined();
    expect(pool.validate?.('GPU Pool!')).toBeTruthy();
  });

  it('the release interval is a SYSTEM number with a positive floor', () => {
    const interval = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY);
    expect(interval.maxScope).toBe('system');
    expect(interval.validate?.(5)).toBeUndefined();
    expect(interval.validate?.(0)).toBeTruthy();
  });
});

describe('TASK-1184 — the batch worker pull settings (consumedBy stt)', () => {
  // The Python worker reads these exact keys (`stt/transcription/temporal/client.py`).
  const keys = {
    [STT_BATCH_TEMPORAL_TRANSIT_MOUNT_KEY]: 'stt.batch.temporal.transitMount',
    [STT_BATCH_TEMPORAL_TRANSIT_KEY_NAME_KEY]: 'stt.batch.temporal.transitKeyName',
    [STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS_KEY]: 'stt.batch.temporal.gracefulShutdownSeconds',
  };

  it('pins the key names the Python worker reads', () => {
    for (const [key, python] of Object.entries(keys)) expect(key).toBe(python);
  });

  it('are platform-owned SYSTEM settings on the stt pull route', () => {
    for (const key of Object.keys(keys)) {
      const d = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
      expect(d.tier, key).toBe('global-kv');
      expect(d.maxScope, key).toBe('system');
      expect(d.globalOnly, key).toBe(true);
      expect(d.consumedBy, key).toEqual(['stt']);
      expect(d.sensitivity, key).not.toBe('secret');
    }
  });

  it('the Transit mount and key default to the platform key the harness already uses', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_TEMPORAL_TRANSIT_MOUNT_KEY).default).toBe('transit');
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_TEMPORAL_TRANSIT_KEY_NAME_KEY).default).toBe('hope-temporal');
  });

  it('validates the Transit path parts and the shutdown budget', () => {
    const mount = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_TEMPORAL_TRANSIT_MOUNT_KEY);
    expect(mount.validate?.('transit')).toBeUndefined();
    expect(mount.validate?.('../sys')).toBeTruthy();
    expect(mount.validate?.('')).toBeTruthy();
    const shutdown = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS_KEY);
    expect(shutdown.default).toBe(120);
    expect(shutdown.validate?.(-1)).toBeTruthy();
    expect(shutdown.validate?.(120)).toBeUndefined();
  });
});
