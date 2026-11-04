/**
 * The attempt plane's write and read: a batch is bounded and validated before anything is written,
 * a field outside the schema is refused, a re-delivery is not an error, and a list reads one tenant
 * by keyset. AC-29, AC-30, AC-31.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { BadRequestException } from '@nestjs/common';
import { AiDeploymentKind, AiInferenceAttemptFactory } from '@arcaai/domains';

import { AiInferenceAttemptService } from '../ai-inference-attempt.service';
import { INFERENCE_ATTEMPT_MAX_BATCH } from '../inference-attempt.constants';

const TENANT = 'tenant-1';

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return AiInferenceAttemptFactory.CreateAiInferenceAttempt({
    tenantId: TENANT,
    idempotencyKey: 'key-1',
    requestId: 'req-1',
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai-compatible',
    startedAt: new Date('2026-11-04T10:00:00.000Z'),
    status: 'ok',
    ...overrides,
  } as never);
}

describe('AiInferenceAttemptService', () => {
  let repository: { appendMany: ReturnType<typeof vi.fn>; findAll: ReturnType<typeof vi.fn> };
  let service: AiInferenceAttemptService;

  beforeEach(() => {
    repository = {
      appendMany: vi.fn().mockImplementation(async (entities: unknown[]) => ({ inserted: entities.length, duplicates: 0 })),
      findAll: vi.fn().mockResolvedValue([]),
    };
    service = new AiInferenceAttemptService(repository as never);
  });

  describe('recordBatch', () => {
    it('appends one row per item under the named tenant', async () => {
      const result = await service.recordBatch(TENANT, [
        item({
          connectionId: '0190a3f0-0000-7000-8000-000000000001',
          endpointHost: 'llm.tenant.example',
          model: 'qwen/qwen3.6-27b',
          deployment: 'BYOK',
          locality: 'cloud',
          fundingTier: 'tenant',
          totalMs: 1200,
          requestBytes: 3_000_000_000,
          inputTokens: 10,
          traceId: '0af7651916cd43dd8448eb211c80319c',
          spanId: 'b7ad6b7169203331',
        }),
      ]);

      expect(result).toEqual({ received: 1, inserted: 1, duplicates: 0 });
      const [entity] = repository.appendMany.mock.calls[0][0];
      expect(entity.tenantId).toBe(TENANT);
      expect(entity.startedAt).toEqual(new Date('2026-11-04T10:00:00.000Z'));
      expect(entity.requestBytes).toBe(3_000_000_000n);
      expect(entity.deployment).toBe(AiDeploymentKind.BYOK);
    });

    it('reports a re-delivery as duplicates, not an error', async () => {
      repository.appendMany.mockResolvedValue({ inserted: 0, duplicates: 2 });

      await expect(service.recordBatch(TENANT, [item(), item({ idempotencyKey: 'key-2' })])).resolves.toEqual({
        received: 2,
        inserted: 0,
        duplicates: 2,
      });
    });

    it('bounds the batch', async () => {
      const tooMany = Array.from({ length: INFERENCE_ATTEMPT_MAX_BATCH + 1 }, (_, i) => item({ idempotencyKey: `k-${i}` }));

      await expect(service.recordBatch(TENANT, tooMany)).rejects.toThrow(ArgumentInvalidException);
      expect(repository.appendMany).not.toHaveBeenCalled();
    });

    it('needs a tenant', async () => {
      await expect(service.recordBatch(' ', [item()])).rejects.toThrow(ArgumentInvalidException);
    });

    it.each(['prompt', 'completion', 'transcript', 'audio', 'messages', 'tenantId', 'metaData'])('refuses the field %s, which is not on the schema', async (field) => {
      await expect(service.recordBatch(TENANT, [item({ [field]: 'x' })])).rejects.toThrow(ArgumentInvalidException);
      expect(repository.appendMany).not.toHaveBeenCalled();
    });

    it('never echoes a refused value or an unknown field name', async () => {
      const secret = 'patient-name-in-the-wrong-place';
      const error = await service.recordBatch(TENANT, [item({ errorClass: secret, [secret]: 1 })]).catch((e: Error) => e);

      expect(error).toBeInstanceOf(ArgumentInvalidException);
      expect((error as Error).message).not.toContain(secret);
      expect((error as Error).message).toContain('errorClass');
    });

    it.each([
      ['a sentence as errorClass', { errorClass: 'the patient said no' }],
      ['a URL as endpointHost', { endpointHost: 'https://llm.tenant.example/v1' }],
      ['a path on endpointHost', { endpointHost: 'llm.tenant.example/v1' }],
      ['credentials on endpointHost', { endpointHost: 'user:pw@llm.tenant.example' }],
      ['a port on endpointHost', { endpointHost: 'llm.tenant.example:8443' }],
      ['whitespace in model', { model: 'gpt 5' }],
      ['an unknown status', { status: 'done' }],
      ['an unknown candidate kind', { candidateKind: 'whatever' }],
      ['an unknown deployment', { deployment: 'ON_PREM' }],
      ['an unknown locality', { locality: 'mars' }],
      ['an unknown funding tier', { fundingTier: 'free' }],
      ['an unknown compute source', { cpuSource: 'guessed' }],
      ['a negative duration', { totalMs: -1 }],
      ['a fractional token count', { inputTokens: 1.5 }],
      ['a duration past the column', { totalMs: 2_147_483_648 }],
      ['a malformed start time', { startedAt: 'yesterday' }],
      ['a malformed trace id', { traceId: 'not-hex' }],
      ['a missing request id', { requestId: undefined }],
    ])('refuses %s', async (_name, overrides) => {
      await expect(service.recordBatch(TENANT, [item(overrides)])).rejects.toThrow(ArgumentInvalidException);
      expect(repository.appendMany).not.toHaveBeenCalled();
    });

    it('accepts a bracketed IPv6 host and an IPv4 host', async () => {
      await service.recordBatch(TENANT, [item({ endpointHost: '[2001:db8::1]' }), item({ idempotencyKey: 'k2', endpointHost: '203.0.113.7' })]);
      expect(repository.appendMany).toHaveBeenCalled();
    });

    describe('compute source labels (AC-31)', () => {
      it.each([
        ['cpu', 'cpuSeconds', 'cpuSource'],
        ['gpu', 'gpuSeconds', 'gpuSource'],
        ['memory', 'memoryMb', 'memorySource'],
      ])('%s: a figure needs a label', async (_name, figure, source) => {
        await expect(service.recordBatch(TENANT, [item({ [figure]: 1.5 })])).rejects.toThrow(source);
      });

      it.each([
        ['cpu', 'cpuSeconds', 'cpuSource'],
        ['gpu', 'gpuSeconds', 'gpuSource'],
        ['memory', 'memoryMb', 'memorySource'],
      ])('%s: `unavailable` carries no figure', async (_name, figure, source) => {
        await expect(service.recordBatch(TENANT, [item({ [figure]: 1.5, [source]: 'unavailable' })])).rejects.toThrow(source);
      });

      it('a figure that was measured or apportioned is kept with its label', async () => {
        await service.recordBatch(TENANT, [item({ cpuSeconds: 1.5, cpuSource: 'measured', gpuSeconds: 0.5, gpuSource: 'apportioned' })]);
        const [entity] = repository.appendMany.mock.calls[0][0];
        expect(entity.cpuSeconds).toBe(1.5);
        expect(entity.cpuSource).toBe('measured');
        expect(entity.gpuSource).toBe('apportioned');
      });

      it('with no figure, the row says `unavailable`', async () => {
        await service.recordBatch(TENANT, [item()]);
        const [entity] = repository.appendMany.mock.calls[0][0];
        expect(entity.cpuSeconds).toBeNull();
        expect([entity.cpuSource, entity.gpuSource, entity.memorySource]).toEqual(['unavailable', 'unavailable', 'unavailable']);
      });
    });
  });

  describe('list', () => {
    it('reads one tenant newest first, with every filter', async () => {
      await service.list(TENANT, {
        from: '2026-11-01T00:00:00.000Z',
        to: '2026-11-02T00:00:00.000Z',
        service: 'text',
        status: 'error',
        connectionId: 'conn-1',
        requestId: 'req-1',
        limit: 20,
      });

      const props = repository.findAll.mock.calls[0][0];
      expect(props.where).toEqual({
        tenantId: TENANT,
        startedAt: { gte: new Date('2026-11-01T00:00:00.000Z'), lt: new Date('2026-11-02T00:00:00.000Z') },
        service: 'text',
        status: 'error',
        connectionId: 'conn-1',
        requestId: 'req-1',
      });
      expect(props.sort).toEqual([{ startedAt: 'desc' }, { id: 'desc' }]);
      expect(props.limit).toBe(21);
    });

    it('pages by keyset', async () => {
      const rows = [row({ idempotencyKey: 'a' }), row({ idempotencyKey: 'b' }), row({ idempotencyKey: 'c' })];
      repository.findAll.mockResolvedValue(rows);

      const first = await service.list(TENANT, { limit: 2 });

      expect(first.hasMore).toBe(true);
      expect(first.data).toHaveLength(2);
      expect(first.nextCursor).toEqual(expect.any(String));

      await service.list(TENANT, { limit: 2, cursor: first.nextCursor! });
      const keyset = repository.findAll.mock.calls[1][0].where;
      expect(keyset.AND[0]).toEqual({ tenantId: TENANT });
      expect(keyset.AND[1].OR).toBeDefined();
    });

    it('refuses a malformed cursor and an inverted time range', async () => {
      await expect(service.list(TENANT, { cursor: 'not-a-cursor' })).rejects.toThrow(BadRequestException);
      await expect(service.list(TENANT, { from: '2026-11-02T00:00:00.000Z', to: '2026-11-01T00:00:00.000Z' })).rejects.toThrow(BadRequestException);
    });

    it('answers with plain JSON values', async () => {
      repository.findAll.mockResolvedValue([row({ requestBytes: 3_000_000_000n, responseBytes: null })]);

      const page = await service.list(TENANT, {});

      expect(page.data[0]).toMatchObject({ tenantId: TENANT, startedAt: '2026-11-04T10:00:00.000Z', requestBytes: 3_000_000_000, responseBytes: null });
      expect(() => JSON.stringify(page)).not.toThrow();
    });
  });
});
