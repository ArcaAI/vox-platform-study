/**
 * TASK-1188 C-1 — InferenceEngine entity / factory / mapper.
 *
 * Locks what is easy to get wrong on this SYSTEM-only configuration row:
 *  - the factory mints a UUIDv7 id and applies the column defaults (REGISTERED, ENABLED);
 *  - setters route through `setProperty`, so only tracked changes persist;
 *  - `validate()` refuses a malformed slug, an empty engine type/mode and a missing connection;
 *  - the mapper strips the OCC `_version` from both write paths (PATCH is If-Match).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { InferenceEngineFactory } from '../../../../factories/generated/core/InferenceEngineFactory';
import { InferenceEngineEntityMapper } from '../../../../mappers/generated/core/InferenceEngineEntityMapper';
import { InferenceEngine } from '../../../../models/generated/core/InferenceEngineModel';
import { AiModelFormat } from '../../../../enums/generated/AiModelFormat';
import { ResourceStatusType } from '../../../../enums/generated/ResourceStatusType';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SYSTEM = '00000000-0000-0000-0000-000000000000';

const create = (overrides: Record<string, unknown> = {}) =>
  InferenceEngineFactory.CreateInferenceEngine({
    tenantId: SYSTEM,
    slug: 'lm-studio',
    engineType: 'lmstudio',
    mode: 'placed',
    servedTasks: ['llm'],
    acceptedFormats: [AiModelFormat.GGUF, AiModelFormat.MLX],
    connectionId: 'conn-1',
    ...overrides,
  } as any);

describe('InferenceEngineEntity (TASK-1188 C-1)', () => {
  it('factory mints a UUIDv7 id, mirrors the column defaults and starts clean', () => {
    const entity = create();
    expect(entity.id).toMatch(UUID_V7);
    expect(entity.status).toBe('REGISTERED');
    expect(entity.resourceStatus).toBe(ResourceStatusType.ENABLED);
    expect(entity.statusChangedAt).toBeNull();
    expect(entity.statusDetail).toBeNull();
    expect(entity.healthProbe).toBeNull();
    expect(entity.name).toBeNull();
    expect(entity.acceptedFormats).toEqual([AiModelFormat.GGUF, AiModelFormat.MLX]);
    expect(entity.hasChanges).toBe(false);
  });

  it('setters are change-tracked', () => {
    const entity = create();
    entity.status = 'DEGRADED';
    entity.servedTasks = ['llm', 'embeddings'];
    expect(entity.hasChanges).toBe(true);
    expect(Object.keys(entity.changes).sort()).toEqual(['servedTasks', 'status']);
  });

  it('validate() accepts a well-formed row', () => {
    expect(() => create().validate()).not.toThrow();
  });

  it.each([
    ['a malformed slug', { slug: 'LM Studio' }],
    ['an empty engine type', { engineType: '' }],
    ['an empty mode', { mode: ' ' }],
    ['no owned connection', { connectionId: '' }],
  ])('validate() refuses %s', (_label, overrides) => {
    expect(() => create(overrides).validate()).toThrow();
  });

  it('mapper round-trips the row and strips `_version` from both write paths', () => {
    const mapper = new InferenceEngineEntityMapper();
    const row = new InferenceEngine({
      id: 'ie-1',
      tenantId: SYSTEM,
      slug: 'vllm-asr',
      name: 'vLLM ASR pool',
      engineType: 'vllm',
      servedTasks: ['stt'],
      acceptedFormats: [AiModelFormat.SAFETENSOR],
      mode: 'placed',
      healthProbe: { path: '/health', expectStatus: 200 },
      status: 'HEALTHY',
      statusChangedAt: null,
      statusDetail: null,
      connectionId: 'conn-2',
      resourceStatus: ResourceStatusType.ENABLED,
      resourceStatusUpdatedAt: null,
      resourceStatusUpdatedBy: null,
      createdBy: null,
      updatedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      version: 3,
      metaData: null,
    } as any);
    const entity = mapper.toDomainEntity(row);
    expect(entity.slug).toBe('vllm-asr');
    expect(entity.version).toBe(3);
    expect(entity.acceptedFormats).toEqual([AiModelFormat.SAFETENSOR]);
    expect('version' in (mapper.toPersistence(entity) as any)).toBe(false);
    entity.name = 'renamed';
    const changes = mapper.toPersistenceChanges(entity) as any;
    expect(changes.name).toBe('renamed');
    expect('version' in changes).toBe(false);
  });
});
