// TASK-1184 W4 (AC-5, OD-4/OD-5/OD-16/OD-19) — STT capacity: the governed settings, the per-tenant
// cascade the gateway resolves for `apps/stt`, and the typed 429 the gateway answers over capacity.

import { HttpStatus } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../../../settings-registry/registry';
import {
  STT_CAPACITY_MAX_STREAMS_KEY,
  STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY,
} from '../../../settings-registry/descriptors/stt-runtime.descriptors';
import {
  isSttCapacityExceeded,
  resolveSttTenantMaxStreams,
  STT_CAPACITY_EXCEEDED_CODE,
  SttCapacityExceededException,
  sttCapacityRetryAfterSeconds,
} from '../stt-capacity';

/** `TenantSettingsService.resolve` with the real cascade: tenant row → SYSTEM row → descriptor default. */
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

describe('TASK-1184 W4 — capacity descriptors', () => {
  it('stt.capacity.maxStreams is a SYSTEM-tier knob on the stt pull route', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_MAX_STREAMS_KEY);
    expect(STT_CAPACITY_MAX_STREAMS_KEY).toBe('stt.capacity.maxStreams');
    expect(d).toMatchObject({ tier: 'global-kv', dataType: 'number', maxScope: 'system', globalOnly: true, failMode: 'open-to-default' });
    expect(d.consumedBy).toEqual(['stt']);
    // 0 = no fixed limit: the fleet admits up to what its live workers declare (no guessed number).
    expect(d.default).toBe(0);
  });

  it('stt.capacity.perTenantMaxStreams cascades tenant → SYSTEM and never rides the pull route', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY);
    expect(STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY).toBe('stt.capacity.perTenantMaxStreams');
    expect(d).toMatchObject({ tier: 'global-kv', dataType: 'number', maxScope: 'tenant', failMode: 'open-to-default' });
    // A tenant's share of the shared GPU fleet is the platform admin's to set.
    expect(d.globalOnly).toBe(true);
    expect(d.consumedBy).toBeUndefined();
    expect(d.default).toBe(0);
  });

  it.each([-1, 1.5, '3', null])('perTenantMaxStreams refuses %p', (value) => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY);
    expect(d.validate?.(value)).toEqual(expect.any(String));
  });

  it.each([0, 1, 40])('perTenantMaxStreams accepts %p', (value) => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY);
    expect(d.validate?.(value)).toBeUndefined();
  });
});

describe('TASK-1184 W4 — resolveSttTenantMaxStreams (tenant → SYSTEM)', () => {
  const key = STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY;

  it("the tenant's own row wins over the platform row", () => {
    const settings = settingsWith({ system: { [key]: 10 }, tenants: { 't-a': { [key]: 3 } } });
    expect(resolveSttTenantMaxStreams(settings, 't-a')).toBe(3);
  });

  it('a tenant with no opinion gets the platform row', () => {
    const settings = settingsWith({ system: { [key]: 10 }, tenants: { 't-a': { [key]: 3 } } });
    expect(resolveSttTenantMaxStreams(settings, 't-b')).toBe(10);
  });

  it('no row anywhere (or 0) means no per-tenant cap', () => {
    expect(resolveSttTenantMaxStreams(settingsWith({}), 't-a')).toBeNull();
    expect(resolveSttTenantMaxStreams(settingsWith({ system: { [key]: 0 } }), 't-a')).toBeNull();
  });

  it('an unusable stored value falls open to no cap rather than refusing everyone', () => {
    expect(resolveSttTenantMaxStreams(settingsWith({ system: { [key]: -2 } }), 't-a')).toBeNull();
    expect(resolveSttTenantMaxStreams(settingsWith({ system: { [key]: 'x' } }), 't-a')).toBeNull();
  });

  it('a resolver failure falls open (open-to-default) instead of failing the session', () => {
    const throwing = {
      resolve: () => {
        throw new Error('settings cache down');
      },
    };
    expect(resolveSttTenantMaxStreams(throwing, 't-a')).toBeNull();
  });
});

describe('TASK-1184 W4 — the typed over-capacity error (contract for the WS path, OD-16)', () => {
  const detail = { code: 'STT_CAPACITY_EXCEEDED', scope: 'tenant', used: 2, limit: 2, retryAfterSeconds: 10, message: 'x' };

  it('recognises the STT 429 detail by its code, never its message', () => {
    expect(isSttCapacityExceeded(detail)).toBe(true);
    expect(isSttCapacityExceeded({ ...detail, code: 'OTHER' })).toBe(false);
    expect(isSttCapacityExceeded('At capacity')).toBe(false);
  });

  it('is a 429 carrying code, scope and retryAfterSeconds', () => {
    const exc = SttCapacityExceededException.fromSttDetail(detail);
    expect(exc.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(exc.getResponse()).toMatchObject({
      statusCode: 429,
      code: STT_CAPACITY_EXCEEDED_CODE,
      scope: 'tenant',
      retryAfterSeconds: 10,
    });
    expect(exc.retryAfterSeconds).toBe(10);
    expect(exc.scope).toBe('tenant');
  });

  it('keeps a usable Retry-After when STT sent none or a bad one', () => {
    expect(SttCapacityExceededException.fromSttDetail({ ...detail, retryAfterSeconds: undefined }).retryAfterSeconds).toBeGreaterThan(0);
    expect(SttCapacityExceededException.fromSttDetail({ ...detail, retryAfterSeconds: -4 }).retryAfterSeconds).toBeGreaterThan(0);
  });

  it('sttCapacityRetryAfterSeconds reads the seconds off any error that carries them', () => {
    expect(sttCapacityRetryAfterSeconds(SttCapacityExceededException.fromSttDetail(detail))).toBe(10);
    expect(sttCapacityRetryAfterSeconds(new Error('x'))).toBeNull();
  });
});
