/**
 * TASK-1165 AC-4 — reservation save checks on `PATCH admin/ai-models/:id` `serving`: sane DTO
 * bounds (`vramGiB` ≤ 80, `maxNumSeqs` ≤ 1024), and the merged serving facts of a SYSTEM row are
 * checked against the pools that pin it (`IVllmPoolsService.assertServingFits`) BEFORE the write.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, ConflictException, ValidationPipe } from '@nestjs/common';
import { AiDeploymentKind, AiModelFormat, ModelTaskType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { AiModelService } from '../aiModel.service';
import { UpdateModelRequest } from '../dto';

const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const parse = (body: Record<string, unknown>) => pipe.transform(body, { type: 'body', metatype: UpdateModelRequest }) as Promise<UpdateModelRequest>;

describe('serving bounds (AC-4)', () => {
  it('vramGiB ≤ 80 and maxNumSeqs ≤ 1024', async () => {
    await expect(parse({ serving: { vramGiB: 80, maxNumSeqs: 1024 }, expectedVersion: 1 })).resolves.toBeInstanceOf(UpdateModelRequest);
    for (const serving of [{ vramGiB: 80.5 }, { vramGiB: 5, maxNumSeqs: 1025 }]) {
      const error = await parse({ serving, expectedVersion: 1 }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(JSON.stringify((error as BadRequestException).getResponse())).toMatch(/vramGiB|maxNumSeqs/);
    }
  });
});

function setup(guard: { assertServingFits: ReturnType<typeof vi.fn> }, tenantId = SYSTEM_TENANT_ID) {
  const row = {
    id: '00000000-0000-0000-0001-000000000026',
    tenantId,
    version: 4,
    slug: 'arcaai-whisper-large-ml-en-vllm',
    taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
    format: AiModelFormat.SAFETENSOR,
    libraryName: 'vllm',
    servedBy: 'vllm',
    provider: 'vllm',
    wireModelId: 'arcaai-whisper-large-ml-en-vllm',
    deploymentKind: AiDeploymentKind.SELF_HOSTED,
    sourceUri: 'hf:arcaai/whisper-large-ml-en',
    resourceStatus: 'ENABLED',
    metaData: { serving: { vramGiB: 5, maxNumSeqs: 64 } },
    validate() {},
  };
  const updates: unknown[] = [];
  const repo = {
    findById: async () => row,
    findBySlug: async () => null,
    updateWithVersion: async (_id: string, entity: unknown) => {
      updates.push(entity);
      return entity;
    },
  };
  const cls = { get: (k: string) => (k === 'user' ? { id: 'u1', roles: ['SUPER_ADMIN'], isSuperAdmin: true } : k === 'tenantId' ? null : undefined) };
  const service = new AiModelService(
    repo as never,
    { baseClient: {} } as never,
    { emit: () => undefined } as never,
    cls as never,
    undefined,
    undefined,
    undefined,
    undefined,
    guard as never,
  );
  return { service, row, updates };
}

describe('reservation save checks (AC-4)', () => {
  it('checks the MERGED serving facts of the SYSTEM row before writing', async () => {
    const guard = { assertServingFits: vi.fn(async () => undefined) };
    const { service, row, updates } = setup(guard);
    await service.update(row.id, await parse({ serving: { vramGiB: 6 }, expectedVersion: 4 }));
    expect(guard.assertServingFits).toHaveBeenCalledWith('arcaai-whisper-large-ml-en-vllm', { vramGiB: 6, maxNumSeqs: 64 });
    expect(updates).toHaveLength(1);
  });

  it('a refusal (VRAM_BUDGET_EXCEEDED) writes nothing', async () => {
    const guard = { assertServingFits: vi.fn(async () => Promise.reject(new ConflictException({ code: 'VRAM_BUDGET_EXCEEDED' }))) };
    const { service, row, updates } = setup(guard);
    await expect(service.update(row.id, await parse({ serving: { vramGiB: 7 }, expectedVersion: 4 }))).rejects.toBeInstanceOf(ConflictException);
    expect(updates).toHaveLength(0);
  });

  it('a PATCH without serving is not checked', async () => {
    const guard = { assertServingFits: vi.fn(async () => undefined) };
    const { service, row } = setup(guard);
    await service.update(row.id, await parse({ name: 'renamed', expectedVersion: 4 }));
    expect(guard.assertServingFits).not.toHaveBeenCalled();
  });
});
