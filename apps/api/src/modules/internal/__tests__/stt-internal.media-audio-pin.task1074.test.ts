/**
 * `POST internal/stt/media` and `POST internal/stt/audio-records` — tenant pinning (TASK-1074).
 *
 * The STT worker's platform key lives on the SYSTEM tenant, so the request's own CLS tenant is
 * SYSTEM. Both routes do tenant-scoped work, so they require `X-Internal-Tenant-Id` (400 when
 * absent or when it disagrees with the body `tenantId`) and run under the pinned tenant.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SttInternalController } from '../stt-internal.controller';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT = '50000000-0000-0000-0000-000000000001';

describe.each([
  ['createMedia', 'createMedia'],
  ['createAudioRecord', 'createAudioRecord'],
] as const)('SttInternalController.%s — tenant pin', (method, serviceMethod) => {
  let active: Record<string, unknown>;
  let seen: unknown;
  let service: any;
  let controller: SttInternalController;
  const request = (key: string | null = 'gw') => ({ apiKey: { id: 'k' }, headers: key ? { 'x-internal-service-key': key } : {} }) as any;
  const call = (dto: any, header?: string, key?: string | null) => (controller as any)[method](request(key), dto, header);

  beforeEach(() => {
    active = { tenantId: SYSTEM };
    seen = undefined;
    const cls = {
      get: vi.fn((k: string) => active[k]),
      set: vi.fn((k: string, v: unknown) => {
        active[k] = v;
      }),
      run: vi.fn(async (fn: () => unknown) => {
        const parent = active;
        active = { ...parent };
        try {
          return await fn();
        } finally {
          active = parent;
        }
      }),
    };
    service = {
      [serviceMethod]: vi.fn(async () => {
        seen = cls.get('tenantId');
        return { id: 'x' };
      }),
    };
    controller = new SttInternalController(service, undefined, cls as any, { getSecretOptional: vi.fn(async () => 'gw') } as any);
  });

  it('runs under the pinned tenant', async () => {
    await expect(call({ tenantId: TENANT }, TENANT)).resolves.toEqual({ id: 'x' });
    expect(seen).toBe(TENANT);
  });

  it('missing header is 400 and nothing is written', async () => {
    await expect(call({ tenantId: TENANT }, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(call({ tenantId: TENANT }, '  ')).rejects.toBeInstanceOf(BadRequestException);
    expect(service[serviceMethod]).not.toHaveBeenCalled();
  });

  it('header differing from the body tenantId is 400', async () => {
    await expect(call({ tenantId: SYSTEM }, TENANT)).rejects.toBeInstanceOf(BadRequestException);
    expect(service[serviceMethod]).not.toHaveBeenCalled();
  });

  it('without the platform internal credential the pin is 403', async () => {
    await expect(call({ tenantId: TENANT }, TENANT, 'wrong')).rejects.toBeInstanceOf(ForbiddenException);
    expect(service[serviceMethod]).not.toHaveBeenCalled();
  });
});

describe('createAudioRecord — body tenantId is optional (contextItemId path)', () => {
  it('accepts a header with no body tenantId', async () => {
    const service: any = { createAudioRecord: vi.fn(async () => ({ id: 'a' })) };
    const cls = { set: vi.fn(), get: vi.fn(), run: vi.fn(async (fn: () => unknown) => fn()) };
    const c = new SttInternalController(service, undefined, cls as any, { getSecretOptional: vi.fn(async () => 'gw') } as any);
    const req = { apiKey: { id: 'k' }, headers: { 'x-internal-service-key': 'gw' } } as any;
    await expect(c.createAudioRecord(req, { contextItemId: 'c' } as any, TENANT)).resolves.toEqual({ id: 'a' });
  });
});

describe('recordStreamingUsage — tenant pin', () => {
  const make = () => {
    let active: Record<string, unknown> = { tenantId: SYSTEM };
    let seen: unknown;
    const cls = {
      get: vi.fn((k: string) => active[k]),
      set: vi.fn((k: string, v: unknown) => {
        active[k] = v;
      }),
      run: vi.fn(async (fn: () => unknown) => {
        const parent = active;
        active = { ...parent };
        try {
          return await fn();
        } finally {
          active = parent;
        }
      }),
    };
    const streaming: any = {
      recordStreamingUsageFromSummary: vi.fn(async () => {
        seen = cls.get('tenantId');
      }),
    };
    const c = new SttInternalController({} as any, undefined, cls as any, { getSecretOptional: vi.fn(async () => 'gw') } as any, streaming);
    const req = { apiKey: { id: 'k' }, headers: { 'x-internal-service-key': 'gw' } } as any;
    return { c, req, streaming, seen: () => seen };
  };

  it('runs the job-row close and metering under the pinned tenant', async () => {
    const { c, req, seen } = make();
    await expect(c.recordStreamingUsage(req, TENANT, { session_id: 's', tenant_id: TENANT, interrupted: false } as any)).resolves.toEqual({
      recorded: true,
    });
    expect(seen()).toBe(TENANT);
  });

  it('missing or mismatched header is 400 and nothing is recorded', async () => {
    const { c, req, streaming } = make();
    await expect(c.recordStreamingUsage(req, undefined, { session_id: 's', tenant_id: TENANT, interrupted: false } as any)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(c.recordStreamingUsage(req, SYSTEM, { session_id: 's', tenant_id: TENANT, interrupted: false } as any)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(streaming.recordStreamingUsageFromSummary).not.toHaveBeenCalled();
  });
});
