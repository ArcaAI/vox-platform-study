/**
 * TASK-1150 OD-13: `apps/text` does not know the device, so its rows arrive `unavailable`. The gateway
 * does know for a platform engine, and labels that row at ingest. It never labels hardware it does not
 * run, and a label never costs a row. Also: the `usageEstimated` label round-trips through `_metadata`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiInferenceAttemptEntityMapper } from '@arcaai/domains';

import { AiInferenceAttemptDtoMapper } from '../ai-inference-attempt.dto.mapper';
import { AiInferenceAttemptService } from '../ai-inference-attempt.service';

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
    provider: 'lm-studio',
    locality: 'local',
    fundingTier: 'platform',
    deployment: 'SELF_HOSTED',
    startedAt: '2026-11-04T10:00:00.000Z',
    totalMs: 1500,
    status: 'ok',
    cpuSource: 'unavailable',
    gpuSource: 'unavailable',
    memorySource: 'unavailable',
    ...overrides,
  };
}

describe('AiInferenceAttemptService compute labels at ingest', () => {
  let repository: { appendMany: ReturnType<typeof vi.fn>; findAll: ReturnType<typeof vi.fn> };
  let devices: { resolve: ReturnType<typeof vi.fn> };
  let service: AiInferenceAttemptService;

  const stored = () => repository.appendMany.mock.calls[0][0];

  beforeEach(() => {
    repository = {
      appendMany: vi.fn().mockImplementation(async (entities: unknown[]) => ({ inserted: entities.length, duplicates: 0 })),
      findAll: vi.fn().mockResolvedValue([]),
    };
    devices = { resolve: vi.fn().mockResolvedValue('cuda') };
    service = new AiInferenceAttemptService(repository as never, devices as never);
  });

  it('a platform engine on a GPU gets apportioned GPU seconds from its occupancy, and CPU stays unavailable', async () => {
    await service.recordBatch(TENANT, [item()]);

    const [entity] = stored();
    expect(devices.resolve).toHaveBeenCalledWith(TENANT, 'lm-studio');
    expect([entity.gpuSeconds, entity.gpuSource]).toEqual([1.5, 'apportioned']);
    expect([entity.cpuSeconds, entity.cpuSource]).toEqual([null, 'unavailable']);
    expect([entity.memoryMb, entity.memorySource]).toEqual([null, 'unavailable']);
  });

  it('a platform engine on a CPU gets apportioned CPU seconds, and GPU stays unavailable', async () => {
    devices.resolve.mockResolvedValue('cpu');

    await service.recordBatch(TENANT, [item({ provider: 'llama-cpp' })]);

    const [entity] = stored();
    expect([entity.cpuSeconds, entity.cpuSource]).toEqual([1.5, 'apportioned']);
    expect([entity.gpuSeconds, entity.gpuSource]).toEqual([null, 'unavailable']);
  });

  it('a row with no occupancy has nothing to apportion', async () => {
    await service.recordBatch(TENANT, [item({ totalMs: null }), item({ idempotencyKey: 'k2', totalMs: 0 })]);

    for (const entity of stored()) {
      expect([entity.gpuSeconds, entity.gpuSource]).toEqual([null, 'unavailable']);
    }
  });

  it.each([
    ['measured', 'cpu'],
    ['apportioned', 'cpu'],
    ['measured', 'gpu'],
    ['apportioned', 'gpu'],
  ])('never overwrites a row whose %s %s figure the service reported', async (source, device) => {
    devices.resolve.mockResolvedValue(device === 'cpu' ? 'cuda' : 'cpu');

    await service.recordBatch(TENANT, [item({ [`${device}Seconds`]: 9, [`${device}Source`]: source })]);

    const [entity] = stored();
    expect(entity[`${device}Seconds`]).toBe(9);
    expect(entity[`${device}Source`]).toBe(source);
    const other = device === 'cpu' ? 'gpu' : 'cpu';
    expect([entity[`${other}Seconds`], entity[`${other}Source`]]).toEqual([null, 'unavailable']);
  });

  it.each([
    ["a tenant's own endpoint it funds", { provider: 'openai-compatible', fundingTier: 'tenant', deployment: 'BYOK' }],
    ["a tenant's own keyless endpoint, which reaches here with no credential entry and so reads as platform", { provider: 'openai-compatible' }],
    ['a cloud vendor on the platform credential', { provider: 'anthropic', locality: 'cloud', deployment: 'CLOUD' }],
    ['a cloud vendor on the tenant credential', { provider: 'openai', locality: 'cloud', fundingTier: 'tenant', deployment: 'BYOK' }],
    ['an engine name stamped cloud', { locality: 'cloud' }],
    ['an engine name a tenant funds', { fundingTier: 'tenant' }],
    ['a row that names no funding', { fundingTier: undefined }],
    ['a row that names no locality', { locality: undefined }],
  ])('never stamps %s', async (_name, overrides) => {
    await service.recordBatch(TENANT, [item(overrides)]);

    const [entity] = stored();
    expect(devices.resolve).not.toHaveBeenCalled();
    expect([entity.cpuSeconds, entity.cpuSource, entity.gpuSeconds, entity.gpuSource]).toEqual([null, 'unavailable', null, 'unavailable']);
  });

  it('a resolver failure leaves the row unavailable and still stores it', async () => {
    devices.resolve.mockRejectedValue(new Error('settings cache down'));

    await expect(service.recordBatch(TENANT, [item()])).resolves.toEqual({ received: 1, inserted: 1, duplicates: 0 });

    const [entity] = stored();
    expect([entity.cpuSource, entity.gpuSource]).toEqual(['unavailable', 'unavailable']);
  });

  it('a device outside the known set is no device', async () => {
    devices.resolve.mockResolvedValue('gpu');

    await service.recordBatch(TENANT, [item()]);

    const [entity] = stored();
    expect([entity.cpuSource, entity.gpuSource]).toEqual(['unavailable', 'unavailable']);
  });

  it('with no resolver wired the row stays unavailable', async () => {
    await new AiInferenceAttemptService(repository as never).recordBatch(TENANT, [item()]);

    const [entity] = stored();
    expect([entity.cpuSource, entity.gpuSource]).toEqual(['unavailable', 'unavailable']);
  });

  it('asks once per provider, however large the batch', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => item({ idempotencyKey: `k-${i}`, provider: i % 2 ? 'lm-studio' : 'vllm' }));

    await service.recordBatch(TENANT, rows);

    expect(devices.resolve).toHaveBeenCalledTimes(2);
    expect(stored().every((entity: { gpuSource: string }) => entity.gpuSource === 'apportioned')).toBe(true);
  });

  it('refuses an invalid row before asking anything', async () => {
    await expect(service.recordBatch(TENANT, [item(), item({ status: 'done' })])).rejects.toThrow(ArgumentInvalidException);

    expect(devices.resolve).not.toHaveBeenCalled();
    expect(repository.appendMany).not.toHaveBeenCalled();
  });
});

describe('AiInferenceAttemptService usageEstimated', () => {
  let repository: { appendMany: ReturnType<typeof vi.fn>; findAll: ReturnType<typeof vi.fn> };
  let service: AiInferenceAttemptService;

  beforeEach(() => {
    repository = {
      appendMany: vi.fn().mockImplementation(async (entities: unknown[]) => ({ inserted: entities.length, duplicates: 0 })),
      findAll: vi.fn().mockResolvedValue([]),
    };
    service = new AiInferenceAttemptService(repository as never);
  });

  it('keeps the label in the row metadata, reaching the column and the admin read', async () => {
    await service.recordBatch(TENANT, [item({ usageEstimated: true, inputTokens: 12, outputTokens: 3 })]);

    const [entity] = repository.appendMany.mock.calls[0][0];
    expect(entity.metaData).toEqual({ usageEstimated: true });
    expect(AiInferenceAttemptEntityMapper.getInstance().toPersistence(entity).metaData).toEqual({ usageEstimated: true });
    expect(AiInferenceAttemptDtoMapper.toResponse(entity).usageEstimated).toBe(true);

    repository.findAll.mockResolvedValue([entity]);
    const page = await service.list(TENANT, {});
    expect(page.data[0]!.usageEstimated).toBe(true);
  });

  it.each([
    ['absent', {}],
    ['false', { usageEstimated: false }],
  ])('%s: nothing is written, and the admin read says false', async (_name, overrides) => {
    await service.recordBatch(TENANT, [item(overrides)]);

    const [entity] = repository.appendMany.mock.calls[0][0];
    expect(entity.metaData ?? null).toBeNull();
    expect(AiInferenceAttemptDtoMapper.toResponse(entity).usageEstimated).toBe(false);
  });

  it('refuses anything but a boolean, and names the field', async () => {
    await expect(service.recordBatch(TENANT, [item({ usageEstimated: 'yes' })])).rejects.toThrow('usageEstimated');
    expect(repository.appendMany).not.toHaveBeenCalled();
  });

  it('still refuses a free-form metaData on the wire', async () => {
    await expect(service.recordBatch(TENANT, [item({ metaData: { usageEstimated: true } })])).rejects.toThrow(ArgumentInvalidException);
    expect(repository.appendMany).not.toHaveBeenCalled();
  });
});
