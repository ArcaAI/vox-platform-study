/**
 * TASK-1188 B1 / B2 — the model registration routes name the ENGINE that serves a model.
 *
 *  - B1: an optional `engineSlug` on `register-from-path`, `register-from-hub` and
 *    `register-from-provider`; when given, the model's `sourceConnectionId` is the engine's own
 *    connection.
 *  - B2: a `format` the engine does not load (GGUF on vLLM, safetensors on LM Studio) is refused
 *    400 `FORMAT_NOT_SERVED_BY_ENGINE` before anything is written; the same check runs when the
 *    target connection is engine-owned without an `engineSlug`.
 *  (`discovery/register` answers 410 Gone for every body since TASK-860 — pinned in apps/api.)
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AiModelFormat, AiProviderConnectionFactory, InferenceEngineFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceEngineRegistrationGuard } from '../../../inference-engine/inference-engine-registration.guard';
import { INFERENCE_ENGINE_ERROR_CODES } from '../../../inference-engine/inference-engine.constants';
import { AiModelService } from '../../aiModel.service';
import { ModelPathRegistrationService } from '../model-path-registration.service';
import { ModelRegistryOperationsService } from '../model-registry-operations.service';

const GiB = 1024 ** 3;
const LM_CONN = '0190f0a0-0000-7000-8000-0000000000a1';
const VLLM_CONN = '0190f0a0-0000-7000-8000-0000000000a2';
const POOL_CONN = '0190f0a0-0000-7000-8000-0000000000a3';

const engine = (slug: string, connectionId: string, acceptedFormats: AiModelFormat[], status = 'HEALTHY') =>
  InferenceEngineFactory.CreateInferenceEngine({
    tenantId: SYSTEM_TENANT_ID,
    slug,
    engineType: slug.startsWith('vllm') ? 'vllm' : 'lmstudio',
    mode: 'placed',
    servedTasks: ['llm'],
    acceptedFormats,
    connectionId,
    status,
  } as any);

function guard(
  engines = [
    engine('lm-studio', LM_CONN, [AiModelFormat.GGUF, AiModelFormat.MLX]),
    engine('vllm-asr', VLLM_CONN, [AiModelFormat.SAFETENSOR]),
    engine('llama-pool', POOL_CONN, [AiModelFormat.GGUF]),
    engine('old-engine', LM_CONN, [AiModelFormat.GGUF], 'RETIRED'),
  ],
) {
  const repo = {
    findBySlug: vi.fn(async (slug: string) => engines.find((e) => e.slug === slug) ?? null),
    findByConnectionId: vi.fn(async (id: string) => engines.find((e) => e.connectionId === id && e.status !== 'RETIRED') ?? null),
  };
  return { guard: new InferenceEngineRegistrationGuard(repo as any, { baseClient: {} } as any), repo };
}

const superAdminCls = (tenantId: string | null = null) => ({
  get: vi.fn((key: string) => (key === 'user' ? { id: 'admin-1', roles: ['SUPER_ADMIN'] } : key === 'tenantId' ? tenantId : null)),
  set: vi.fn(),
});

beforeEach(() => vi.clearAllMocks());

// ─── register-from-path ──────────────────────────────────────────────────────

function pathService(engines = guard().guard) {
  const bucket: Record<string, { size: number; body?: string }> = {
    'qwen3-4b/0123abcd/manifest.json': { size: 400, body: '{"slug":"qwen3-4b"}' },
    'qwen3-4b/0123abcd/Qwen3-4B-Q4_K_M.gguf': { size: 2_500_000_000 },
  };
  const s3 = {
    listFiles: vi.fn(async (_b: string, prefix: string) =>
      Object.entries(bucket)
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.size })),
    ),
    getFile: vi.fn(async (_b: string, key: string) => Buffer.from(bucket[key]?.body ?? '')),
  };
  const row = { id: 'm-1', tenantId: SYSTEM_TENANT_ID, slug: 'qwen3-4b', metaData: undefined, version: 1 };
  const repo = {
    findBySlug: vi.fn(async () => null),
    findAll: vi.fn(async () => []),
    findById: vi.fn(async () => row),
    updateWithVersion: vi.fn(async (_id: string, e: unknown) => e),
  };
  const aiModelService = { create: vi.fn(async (dto: Record<string, unknown>) => ({ id: 'm-1', ...dto })) };
  const svc = new ModelPathRegistrationService(
    aiModelService as never,
    repo as never,
    s3 as never,
    { emit: vi.fn() } as never,
    superAdminCls() as never,
    engines,
  );
  return { svc, aiModelService };
}

describe('register-from-path + engineSlug', () => {
  it('B1 — the model is bound to the engine connection', async () => {
    const { svc, aiModelService } = pathService();
    await svc.registerFromPath({ path: 'qwen3-4b/0123abcd/', engineSlug: 'lm-studio' } as any);
    expect(aiModelService.create).toHaveBeenCalledTimes(1);
    expect(aiModelService.create.mock.calls[0][0]).toMatchObject({ format: AiModelFormat.GGUF });
    expect(aiModelService.create.mock.calls[0][1]).toEqual({ sourceConnectionId: LM_CONN });
  });

  it('B2 — a GGUF on the vLLM engine is refused 400 FORMAT_NOT_SERVED_BY_ENGINE, nothing written', async () => {
    const { svc, aiModelService } = pathService();
    const refusal = svc.registerFromPath({ path: 'qwen3-4b/0123abcd/', engineSlug: 'vllm-asr' } as any);
    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toMatchObject({
      response: { code: INFERENCE_ENGINE_ERROR_CODES.FORMAT_NOT_SERVED_BY_ENGINE, acceptedFormats: [AiModelFormat.SAFETENSOR] },
    });
    expect(aiModelService.create).not.toHaveBeenCalled();
  });

  it('an unregistered engine is 404 and a RETIRED one 409', async () => {
    const { svc } = pathService();
    await expect(svc.registerFromPath({ path: 'qwen3-4b/0123abcd/', engineSlug: 'nope' } as any)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.registerFromPath({ path: 'qwen3-4b/0123abcd/', engineSlug: 'old-engine' } as any)).rejects.toMatchObject({
      response: { code: INFERENCE_ENGINE_ERROR_CODES.RETIRED },
    });
  });

  it('without engineSlug the registration is unchanged (no connection bound)', async () => {
    const { svc, aiModelService } = pathService();
    await svc.registerFromPath({ path: 'qwen3-4b/0123abcd/' } as any);
    expect(aiModelService.create.mock.calls[0][1]).toBeUndefined();
  });
});

// ─── register-from-hub ───────────────────────────────────────────────────────

function hubService(engines = guard().guard) {
  const row = {
    id: 'm-1',
    tenantId: SYSTEM_TENANT_ID,
    slug: 'whisper-large-v3',
    source: 'HUGGINGFACE',
    resourceStatus: 'ENABLED',
    metaData: null,
    version: 1,
    updatedBy: null,
  };
  const repo = {
    findById: vi.fn(async () => row),
    findBySlug: vi.fn(async () => null),
    findAll: vi.fn(async () => []),
    updateWithVersion: vi.fn(async (_i: string, e: unknown) => e),
  };
  const aiModelService = { create: vi.fn(async (dto: { slug: string }) => ({ id: 'm-1', slug: dto.slug })) };
  const hub = {
    getRepoInfo: vi.fn().mockResolvedValue({
      sha: '0123456789abcdef0123456789abcdef01234567',
      gated: false,
      license: 'apache-2.0',
      pipelineTag: 'automatic-speech-recognition',
      libraryName: 'transformers',
      languages: ['en'],
    }),
    listRepoFiles: vi.fn().mockResolvedValue([
      { path: 'config.json', size: 1_000 },
      { path: 'model.safetensors', size: 3 * GiB - 1_000 },
    ]),
  };
  const svc = new ModelRegistryOperationsService(
    aiModelService as never,
    repo as never,
    hub as never,
    { referrersOf: vi.fn().mockResolvedValue([]) } as never,
    { add: vi.fn().mockResolvedValue(undefined) } as never,
    { emit: vi.fn() } as never,
    superAdminCls() as never,
    undefined,
    { findDefaultRow: vi.fn().mockResolvedValue(null) } as never,
    undefined,
    engines,
  );
  return { svc, aiModelService };
}

describe('register-from-hub + engineSlug', () => {
  it('B1 — a safetensors repo on the vLLM engine is bound to its connection', async () => {
    const { svc, aiModelService } = hubService();
    await svc.registerFromHub({ repoId: 'openai/whisper-large-v3', engineSlug: 'vllm-asr' } as any);
    expect(aiModelService.create.mock.calls[0][0]).toMatchObject({ format: AiModelFormat.SAFETENSOR });
    expect(aiModelService.create.mock.calls[0][1]).toEqual({ sourceConnectionId: VLLM_CONN });
  });

  it('B2 — safetensors on LM Studio is refused before anything is created or downloaded', async () => {
    const { svc, aiModelService } = hubService();
    await expect(svc.registerFromHub({ repoId: 'openai/whisper-large-v3', engineSlug: 'lm-studio' } as any)).rejects.toMatchObject({
      response: { code: INFERENCE_ENGINE_ERROR_CODES.FORMAT_NOT_SERVED_BY_ENGINE },
    });
    expect(aiModelService.create).not.toHaveBeenCalled();
  });
});

// ─── register-from-provider ──────────────────────────────────────────────────

function providerConnection(id: string) {
  const row = AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'openai-compatible',
    slug: 'llama-pool',
    providerType: 'hope-llama-cpp',
    baseUrl: 'http://llama-pool.internal:8080/v1',
    enabled: true,
    defaultForProvider: 'openai-compatible',
  } as any);
  (row as any)._id = id;
  return row;
}

function providerService(engines = guard()) {
  const repo = {
    findBySourceConnection: vi.fn(async () => []),
    findBySlugIncludingDeleted: vi.fn(async () => null),
    create: vi.fn(async (entity: any) => entity),
  };
  const db = { baseClient: { $transaction: vi.fn(async (fn: any) => fn({ tx: true })) } };
  const connectionRepository = {
    findByTenantId: vi.fn(async () => [providerConnection(POOL_CONN), providerConnection('0190f0a0-0000-7000-8000-0000000000ff')]),
  };
  const svc = new AiModelService(
    repo as any,
    db as any,
    { emit: vi.fn() } as any,
    superAdminCls() as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    connectionRepository as any,
    undefined,
    undefined,
    engines.guard,
  );
  return { svc, repo, engines };
}

describe('register-from-provider + engineSlug', () => {
  it('B1 — engineSlug alone resolves the connection: every row is bound to the engine connection', async () => {
    const { svc, repo } = providerService();
    const res = await svc.registerFromProvider({ engineSlug: 'llama-pool', models: [{ wireModelId: 'qwen2.5:7b', contextLength: 32768 }] } as any);
    expect(repo.create.mock.calls[0][0]).toMatchObject({ sourceConnectionId: POOL_CONN });
    expect(res.connectionId).toBe(POOL_CONN);
  });

  it('an engineSlug that disagrees with connectionId is 400 ENGINE_CONNECTION_MISMATCH', async () => {
    const { svc, repo } = providerService();
    await expect(
      svc.registerFromProvider({
        engineSlug: 'llama-pool',
        connectionId: '0190f0a0-0000-7000-8000-0000000000ff',
        models: [{ wireModelId: 'x', contextLength: 1 }],
      } as any),
    ).rejects.toMatchObject({ response: { code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_MISMATCH } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('B2 — an engine-owned connection named by id alone is still judged by its engine (connection-served rows carry no artifact)', async () => {
    const { svc, repo, engines } = providerService();
    await svc.registerFromProvider({ connectionId: POOL_CONN, models: [{ wireModelId: 'qwen2.5:7b', contextLength: 32768 }] } as any);
    expect(engines.repo.findByConnectionId).toHaveBeenCalledWith(POOL_CONN, expect.anything());
    expect(repo.create.mock.calls[0][0]).toMatchObject({ sourceConnectionId: POOL_CONN, format: AiModelFormat.CLOUD_API });
  });

  it('neither engineSlug nor connectionId is a 400', async () => {
    const { svc } = providerService();
    await expect(svc.registerFromProvider({ models: [{ wireModelId: 'x', contextLength: 1 }] } as any)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('the guard itself (B2)', () => {
  it('refuses GGUF on vLLM and passes a row with no artifact', () => {
    const { guard: g } = guard();
    const target = { engineId: 'e', engineSlug: 'vllm-asr', connectionId: VLLM_CONN, acceptedFormats: [AiModelFormat.SAFETENSOR] };
    expect(() => g.assertFormatServed(target, AiModelFormat.GGUF)).toThrow(BadRequestException);
    expect(() => g.assertFormatServed(target, AiModelFormat.SAFETENSOR)).not.toThrow();
    expect(() => g.assertFormatServed(target, AiModelFormat.CLOUD_API)).not.toThrow();
    expect(() => g.assertFormatServed(target, null)).not.toThrow();
  });
});
