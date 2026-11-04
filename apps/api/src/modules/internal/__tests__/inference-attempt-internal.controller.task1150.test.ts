/**
 * `POST internal/inference-attempts` — service-token guarded, `X-Tenant-Id` mandatory, and the row
 * is written inside that tenant's context, because the tenant-scope extension refuses it otherwise.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { RecordInferenceAttemptsRequest, SKIP_AUTH_KEY } from '@arcaai/applications';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { BadRequestException, ValidationPipe } from '@nestjs/common';

import { InternalTenantLockGuard } from '../../../guards/internal-tenant-lock.guard';
import { InferenceAttemptInternalController } from '../inference-attempt-internal.controller';
import { InternalServiceTokenGuard } from '../internal-service-token.guard';

function makeCls() {
  const store = new Map<string, unknown>();
  return {
    store,
    run: vi.fn(async (fn: () => unknown) => fn()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
  };
}

const ITEM = {
  idempotencyKey: 'key-1',
  requestId: 'req-1',
  tier: 1,
  candidateKind: 'primary',
  attempt: 0,
  service: 'text',
  operation: 'generate',
  provider: 'openai-compatible',
  startedAt: '2026-11-04T10:00:00.000Z',
  status: 'ok',
};

const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: RecordInferenceAttemptsRequest });

describe('InferenceAttemptInternalController', () => {
  it('is public to the user plane and held by the service token and the tenant lock', () => {
    expect(Reflect.getMetadata(SKIP_AUTH_KEY, InferenceAttemptInternalController)).toBe(true);
    expect(Reflect.getMetadata(GUARDS_METADATA, InferenceAttemptInternalController)).toEqual([InternalServiceTokenGuard, InternalTenantLockGuard]);
  });

  it('records under the header tenant, inside that tenant context', async () => {
    const cls = makeCls();
    const service = {
      recordBatch: vi.fn(async () => {
        expect(cls.store.get('tenantId')).toBe('tenant-a');
        return { received: 1, inserted: 1, duplicates: 0 };
      }),
      list: vi.fn(),
    };
    const controller = new InferenceAttemptInternalController(service as never, cls as never);

    await expect(controller.record({ items: [ITEM] } as never, ' tenant-a ')).resolves.toEqual({ received: 1, inserted: 1, duplicates: 0 });
    expect(service.recordBatch).toHaveBeenCalledWith('tenant-a', [ITEM]);
  });

  it.each([[undefined], ['  '], ['tenantless:job-queue']])('refuses the tenant header %s', async (header) => {
    const service = { recordBatch: vi.fn(), list: vi.fn() };
    const controller = new InferenceAttemptInternalController(service as never, makeCls() as never);

    await expect(controller.record({ items: [ITEM] } as never, header as never)).rejects.toThrow(ArgumentInvalidException);
    expect(service.recordBatch).not.toHaveBeenCalled();
  });

  describe('the body, through the gateway pipe', () => {
    it('accepts a well-formed batch', async () => {
      await expect(validate({ items: [ITEM] })).resolves.toMatchObject({ items: [{ requestId: 'req-1' }] });
    });

    it('refuses a field off the schema, on the row and on the envelope', async () => {
      await expect(validate({ items: [{ ...ITEM, prompt: 'x' }] })).rejects.toBeInstanceOf(BadRequestException);
      await expect(validate({ items: [ITEM], tenantId: 'tenant-b' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses an oversized batch', async () => {
      await expect(validate({ items: Array.from({ length: 101 }, () => ITEM) })).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
