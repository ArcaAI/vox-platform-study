/**
 * TASK-1166 AC-B2, B3, B4 (+ OD-3) — `POST admin/ai-models/register-from-provider`: one SYSTEM `AiModel`
 * per selected id on a platform self-hosted provider, in one transaction, with a sys-event each.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  AiDeploymentKind,
  AiModelAvailability,
  AiProviderConnectionFactory,
  ModelTaskType,
  SYSTEM_TENANT_ID,
  SysEventType,
  TenantPlan,
} from '@arcaai/domains';
import { AiModelService } from '../aiModel.service';
import { REGISTER_FROM_PROVIDER_ERROR_CODES } from '../constants';
import { providerLocality } from '../../text-request/provider-locality';

const POOL_ID = '0190f0a0-0000-7000-8000-000000000001';

function connection(over: Record<string, unknown> = {}) {
  const row = AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'openai-compatible',
    slug: 'llama-pool',
    providerType: 'hope-llama-cpp',
    baseUrl: 'http://llama-pool.internal:8080/v1',
    enabled: true,
    defaultForProvider: 'openai-compatible',
    ...over,
  } as any);
  (row as any)._id = (over.id as string) ?? POOL_ID;
  return row;
}

function build(opts: { connections?: any[]; registered?: any[]; slugsTaken?: Record<string, any>; roles?: string[]; tenantId?: string | null; failOn?: number } = {}) {
  const cls = {
    get: vi.fn((key: string) => (key === 'user' ? { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] } : key === 'tenantId' ? (opts.tenantId ?? null) : null)),
    set: vi.fn(),
  };
  const tx = { marker: 'tx' };
  let creates = 0;
  const repo = {
    findBySourceConnection: vi.fn(async () => opts.registered ?? []),
    findBySlugIncludingDeleted: vi.fn(async (_tenant: string, slug: string) => opts.slugsTaken?.[slug] ?? null),
    create: vi.fn(async (entity: any) => {
      creates += 1;
      if (opts.failOn === creates) throw new Error('unique violation');
      return entity;
    }),
  };
  const db = { baseClient: { $transaction: vi.fn(async (fn: any) => fn(tx)) } };
  const emitter = { emit: vi.fn() };
  const connectionRepository = { findByTenantId: vi.fn(async () => opts.connections ?? [connection()]) };
  const svc = new AiModelService(
    repo as any,
    db as any,
    emitter as any,
    cls as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    connectionRepository as any,
  );
  const created = () => repo.create.mock.calls.map(([entity]: any[]) => entity);
  const events = () => emitter.emit.mock.calls.filter(([type]: any[]) => type === SysEventType.ResourceCreated);
  return { svc, repo, db, tx, emitter, connectionRepository, created, events };
}

beforeEach(() => vi.clearAllMocks());

describe('AC-B2 — one SYSTEM model per id, in one transaction, a sys-event each', () => {
  it('creates the rows on the connection, self-hosted, with no weights', async () => {
    const { svc, db, tx, repo, created, events } = build();
    const res = await svc.registerFromProvider({
      connectionId: POOL_ID,
      models: [
        { wireModelId: 'Llama-3.1-8B-Instruct', name: 'Llama 3.1 8B', limitedToPlans: [TenantPlan.PRO, TenantPlan.ENTERPRISE] },
        { wireModelId: 'qwen2.5:7b', contextLength: 32768 },
      ],
    });

    expect(db.baseClient.$transaction).toHaveBeenCalledTimes(1);
    expect(repo.create.mock.calls.every(([, lane]: any[]) => lane === tx)).toBe(true);
    const [llama, qwen] = created();
    expect(llama).toMatchObject({
      tenantId: SYSTEM_TENANT_ID,
      provider: 'openai-compatible',
      sourceConnectionId: POOL_ID,
      wireModelId: 'Llama-3.1-8B-Instruct',
      slug: 'llama-pool-llama-3-1-8b-instruct',
      name: 'Llama 3.1 8B',
      taskType: ModelTaskType.TEXT_GENERATION,
      deploymentKind: AiDeploymentKind.SELF_HOSTED,
      availability: AiModelAvailability.NOT_APPLICABLE,
      limitedToPlans: [TenantPlan.PRO, TenantPlan.ENTERPRISE],
    });
    expect(qwen).toMatchObject({ slug: 'llama-pool-qwen2-5-7b', name: 'qwen2.5:7b', limitedToPlans: [] });
    // W1-P2 contract — the gateway stamps `provider_locality` from the row: SELF_HOSTED → local (raw PHI).
    for (const row of created()) expect(providerLocality(row.provider, row.deploymentKind)).toBe('local');
    expect((qwen.metaData as any).capabilities.contextLength).toBe(32768);
    expect(events()).toHaveLength(2);
    expect(res.connectionId).toBe(POOL_ID);
    expect(res.models.map((m) => m.slug)).toEqual(['llama-pool-llama-3-1-8b-instruct', 'llama-pool-qwen2-5-7b']);
  });

  it('defaults the task type to the connection service', async () => {
    const { svc, created } = build({ connections: [connection({ service: 'stt', providerType: 'custom' })] });
    await svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'whisper-large-v3' }] });
    expect(created()[0].taskType).toBe(ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION);
  });

  it('a create failure rolls the batch back and announces nothing', async () => {
    const { svc, events } = build({ failOn: 2 });
    await expect(svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a' }, { wireModelId: 'b' }] })).rejects.toThrow('unique violation');
    expect(events()).toHaveLength(0);
  });
});

describe('AC-B3 — conflicts per id; hand-typed ids are accepted', () => {
  it('an id already registered on the connection is a 409 naming it, and nothing is written', async () => {
    const { svc, repo } = build({ registered: [{ id: 'm-7', wireModelId: 'qwen2.5:7b', sourceUri: 'qwen2.5:7b' }] });
    const refusal = svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'new-one' }, { wireModelId: 'qwen2.5:7b' }] });
    await expect(refusal).rejects.toBeInstanceOf(ConflictException);
    await expect(refusal).rejects.toMatchObject({
      response: {
        code: REGISTER_FROM_PROVIDER_ERROR_CODES.ALREADY_REGISTERED,
        conflicts: [{ wireModelId: 'qwen2.5:7b', reason: 'already-registered', modelId: 'm-7' }],
      },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('a slug another model holds is a 409 with a suggested slug', async () => {
    const { svc, repo } = build({ slugsTaken: { 'llama-pool-qwen': { id: 'other' } } });
    await expect(svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'qwen' }] })).rejects.toMatchObject({
      response: { conflicts: [{ wireModelId: 'qwen', reason: 'slug-taken', slug: 'llama-pool-qwen', suggestedSlug: 'llama-pool-qwen-2' }] },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('the same id twice in one request is a 400', async () => {
    const { svc } = build();
    await expect(svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'x' }, { wireModelId: 'x' }] })).rejects.toMatchObject({
      response: { code: REGISTER_FROM_PROVIDER_ERROR_CODES.DUPLICATE_ENTRY },
    });
  });
});

describe('AC-B4 — context length is required for Ollama and LM Studio', () => {
  it.each(['ollama', 'lm-studio'])('%s: 400 naming the ids without one', async (providerType) => {
    const { svc, repo } = build({ connections: [connection({ providerType })] });
    const refusal = svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a', contextLength: 8192 }, { wireModelId: 'b' }] });
    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toMatchObject({ response: { code: REGISTER_FROM_PROVIDER_ERROR_CODES.CONTEXT_LENGTH_REQUIRED, wireModelIds: ['b'] } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('accepts a context length given in capabilities', async () => {
    const { svc, created } = build({ connections: [connection({ providerType: 'ollama' })] });
    await svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a', capabilities: { contextLength: 4096 } }] });
    expect((created()[0].metaData as any).capabilities.contextLength).toBe(4096);
  });
});

describe('OD-3 — TRIAL is never offered', () => {
  it('limitedToPlans with TRIAL is a 400', async () => {
    const { svc, repo } = build();
    await expect(
      svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a', limitedToPlans: [TenantPlan.STARTER, 'TRIAL' as unknown as TenantPlan] }] }),
    ).rejects.toMatchObject({ response: { code: REGISTER_FROM_PROVIDER_ERROR_CODES.PLAN_NOT_OFFERED } });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('F-3 — the platform built-in engines are registrable too', () => {
  it.each([
    ['lm-studio', 'lm-studio', 'lmstudio'],
    ['lmstudio', 'lm-studio', 'lmstudio'],
    ['vllm', 'vllm', 'vllm'],
    ['ollama', 'ollama', 'text'],
    ['llama-cpp', 'llama.cpp', 'text'],
  ])('a %s engine row registers models linked to it', async (provider, library, servedBy) => {
    const { svc, created } = build({ connections: [connection({ provider, slug: provider, providerType: null, defaultForProvider: provider })] });
    const res = await svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'm-1', contextLength: 4096 }] });
    expect(created()[0]).toMatchObject({
      provider,
      sourceConnectionId: POOL_ID,
      wireModelId: 'm-1',
      taskType: ModelTaskType.TEXT_GENERATION,
      deploymentKind: AiDeploymentKind.SELF_HOSTED,
      libraryName: library,
      servedBy,
    });
    expect(res.models).toHaveLength(1);
  });
});

describe('which connection, and who', () => {
  it('an unknown or non-SYSTEM connection id is a 404', async () => {
    const { svc } = build({ connections: [] });
    await expect(svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a' }] })).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['a cloud vendor', { provider: 'openai', slug: 'openai', providerType: null, defaultForProvider: 'openai' }],
    ['a tenant-tier row', { tenantId: '0190f0a0-0000-7000-8000-0000000000aa' }],
  ])('%s connection is a 400', async (_label, over) => {
    const { svc } = build({ connections: [connection(over)] });
    await expect(svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a' }] })).rejects.toMatchObject({
      response: { code: REGISTER_FROM_PROVIDER_ERROR_CODES.PROVIDER_NOT_REGISTRABLE },
    });
  });

  it('a task type the connection service does not serve is a 400', async () => {
    const { svc } = build();
    await expect(
      svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a', taskType: ModelTaskType.TEXT_TO_SPEECH }] }),
    ).rejects.toMatchObject({ response: { code: REGISTER_FROM_PROVIDER_ERROR_CODES.TASK_TYPE_MISMATCH } });
  });

  it.each([
    ['a tenant admin', ['TENANT_ADMIN'], '11111111-1111-1111-1111-111111111111'],
    ['a super admin with a working tenant', ['SUPER_ADMIN'], '11111111-1111-1111-1111-111111111111'],
  ])('%s is refused (403) before anything is read', async (_label, roles, tenantId) => {
    const { svc, connectionRepository } = build({ roles, tenantId });
    await expect(svc.registerFromProvider({ connectionId: POOL_ID, models: [{ wireModelId: 'a' }] })).rejects.toBeInstanceOf(ForbiddenException);
    expect(connectionRepository.findByTenantId).not.toHaveBeenCalled();
  });
});
