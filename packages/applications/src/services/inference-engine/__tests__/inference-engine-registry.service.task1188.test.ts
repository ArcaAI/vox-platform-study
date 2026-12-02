/**
 * TASK-1188 C-1 / D3 / G5 / OD-7 — the engine registry service.
 *
 * - `listRegistered` never returns a RETIRED engine (OD-7: consoles list registered rows only).
 * - `servingStateFor` answers the four frozen states for every connection class.
 * - `register` creates the engine AND its SYSTEM self-hosted connection on ONE transaction lane
 *   (the connection plane's own create path, handed the lane), or links an existing SYSTEM
 *   self-hosted connection; `retire` sets RETIRED and disables the owned connection on one lane.
 * - Every mutation broadcasts a sys-event (G5); a non-platform-admin gets 404 on every admin call.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AiModelFormat, AiProviderConnectionFactory, InferenceEngineFactory, ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceEngineRegistryService } from '../inference-engine-registry.service';
import { INFERENCE_ENGINE_ERROR_CODES } from '../inference-engine.constants';

const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001';
const LANE = { lane: 'tx' };

function connection(over: Record<string, unknown> = {}) {
  const row = AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'lm-studio',
    slug: 'lm-studio',
    baseUrl: 'http://hope-lmstudio:1234/v1',
    enabled: true,
    defaultForProvider: 'lm-studio',
    ...over,
  } as any);
  // The factory mints its own id; a fixture that names one pins it.
  if (over.id) (row as any)._id = over.id;
  return row;
}

function engine(over: Record<string, unknown> = {}) {
  const e = InferenceEngineFactory.CreateInferenceEngine({
    tenantId: SYSTEM_TENANT_ID,
    slug: 'lm-studio',
    engineType: 'lmstudio',
    mode: 'placed',
    servedTasks: ['llm'],
    acceptedFormats: [AiModelFormat.GGUF, AiModelFormat.MLX],
    connectionId: 'conn-lm',
    ...over,
  } as any);
  (e as any)._version = (over.version as number) ?? 1;
  return e;
}

function harness(opts: { roles?: string[]; engines?: any[]; connections?: any[] } = {}) {
  const engines: any[] = opts.engines ?? [];
  const connections: any[] = opts.connections ?? [];
  const engineRepository = {
    findBySlug: vi.fn(async (slug: string) => engines.find((e) => e.slug === slug) ?? null),
    findLiveById: vi.fn(async (id: string) => engines.find((e) => e.id === id) ?? null),
    findByConnectionId: vi.fn(async (id: string) => engines.find((e) => e.connectionId === id) ?? null),
    findAllEngines: vi.fn(async (o: { excludeStatuses?: string[] } = {}) => engines.filter((e) => !(o.excludeStatuses ?? []).includes(e.status))),
    create: vi.fn(async (entity: any) => {
      engines.push(entity);
      return entity;
    }),
    updateWithVersion: vi.fn(async (_id: string, entity: any, expected: number) => {
      if (entity.version !== expected)
        throw new OptimisticConcurrencyException('inferenceEngine', entity.id, { expectedVersion: expected, currentVersion: entity.version });
      (entity as any)._version = expected + 1;
      return entity;
    }),
  };
  const connectionRepository = {
    findLiveById: vi.fn(async (id: string) => connections.find((c) => c.id === id) ?? null),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
  };
  const emitter = { emit: vi.fn() };
  const providerConnections = {
    // Mirrors the real contract: the connection's sys-event goes to the caller's after-commit queue
    // when one is handed in, and is emitted at once otherwise.
    upsertRow: vi.fn(async (service: string, slug: string, dto: any, tenantId: string, _ev?: number, _lane?: unknown, afterCommit?: Array<() => void>) => {
      const announce = () => emitter.emit(SysEventType.ResourceCreated, { resourceType: ResourceType.AiProviderConnection, data: { action: 'connection-created', slug } });
      if (afterCommit) afterCommit.push(announce);
      else announce();
      const row = connection({
        service,
        slug,
        provider: dto.provider,
        providerType: dto.providerType,
        baseUrl: dto.baseUrl,
        tenantId,
        defaultForProvider: null,
      });
      connections.push(row);
      return { id: row.id, slug, service, provider: dto.provider };
    }),
  };
  const $transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(LANE));
  const databaseService = { baseClient: { $transaction } };
  const roles = opts.roles ?? ['SUPER_ADMIN'];
  const cls = {
    get: vi.fn((k: string) =>
      k === 'user' ? { id: 'admin-1', roles } : k === 'tenantId' ? (roles.includes('SUPER_ADMIN') ? '' : TENANT) : undefined,
    ),
  };
  const service = new InferenceEngineRegistryService(
    engineRepository as any,
    connectionRepository as any,
    providerConnections as any,
    databaseService as any,
    emitter as any,
    cls as any,
  );
  const events = () => emitter.emit.mock.calls.map(([type, body]) => ({ type, ...body }));
  return { service, engines, connections, engineRepository, connectionRepository, providerConnections, $transaction, emitter, events };
}

beforeEach(() => vi.clearAllMocks());

describe('listRegistered (OD-7)', () => {
  it('returns REGISTERED, HEALTHY and DEGRADED engines and never a RETIRED one', async () => {
    const { service } = harness({
      engines: [
        engine({ slug: 'a-reg', status: 'REGISTERED', connectionId: 'c1' }),
        engine({ slug: 'b-ok', status: 'HEALTHY', connectionId: 'c2' }),
        engine({ slug: 'c-deg', status: 'DEGRADED', connectionId: 'c3' }),
        engine({ slug: 'd-gone', status: 'RETIRED', connectionId: 'c4' }),
      ],
    });
    const listed = await service.listRegistered();
    expect(listed.map((e) => e.slug)).toEqual(['a-reg', 'b-ok', 'c-deg']);
  });
});

describe('servingStateFor (the frozen four states)', () => {
  const lm = connection({ id: 'conn-lm' });
  it.each([
    ['a missing connection', [], [], 'nope', 'NOT_AN_ENGINE'],
    ['a SYSTEM cloud vendor', [connection({ provider: 'openai', slug: 'openai', baseUrl: null })], [], null, 'NOT_AN_ENGINE'],
    ['a tenant BYO self-hosted row', [connection({ tenantId: TENANT, provider: 'openai-compatible', slug: 'mine' })], [], null, 'NOT_AN_ENGINE'],
    [
      'a SYSTEM model-registry row',
      [connection({ service: 'model-registry', provider: 'huggingface', slug: 'huggingface' })],
      [],
      null,
      'NOT_AN_ENGINE',
    ],
    ['a SYSTEM self-hosted row no engine owns', [lm], [], 'conn-lm', 'NOT_REGISTERED'],
    ['a RETIRED engine', [lm], [engine({ status: 'RETIRED' })], 'conn-lm', 'NOT_REGISTERED'],
    ['a DEGRADED engine', [lm], [engine({ status: 'DEGRADED' })], 'conn-lm', 'UNHEALTHY'],
    ['a REGISTERED engine', [lm], [engine({ status: 'REGISTERED' })], 'conn-lm', 'SERVING'],
    ['a HEALTHY engine', [lm], [engine({ status: 'HEALTHY' })], 'conn-lm', 'SERVING'],
  ])('%s → %s', async (_label, connections, engines, id, expected) => {
    const { service } = harness({ connections: connections as any[], engines: engines as any[] });
    const connectionId = id ?? (connections as any[])[0].id;
    await expect(service.servingStateFor(connectionId as string)).resolves.toBe(expected);
  });

  it('answers for an in-process TTS engine row and a TASK-1166 openai-compatible SYSTEM row', async () => {
    const kokoro = connection({ id: 'conn-k', service: 'tts', provider: 'kokoro', slug: 'kokoro', baseUrl: null });
    const sibling = connection({ id: 'conn-s', provider: 'openai-compatible', slug: 'gpu-pool', providerType: 'custom' });
    const { service } = harness({ connections: [kokoro, sibling], engines: [engine({ slug: 'tts-kokoro', connectionId: 'conn-k' })] });
    await expect(service.servingStateFor('conn-k')).resolves.toBe('SERVING');
    await expect(service.servingStateFor('conn-s')).resolves.toBe('NOT_REGISTERED');
  });
});

describe('register (D3, G5)', () => {
  const body = {
    slug: 'lmstudio-gpu-2',
    name: 'LM Studio on gpu-2',
    engineType: 'lmstudio',
    servedTasks: ['llm'],
    acceptedFormats: [AiModelFormat.GGUF, AiModelFormat.MLX],
    mode: 'placed',
    healthProbe: { path: '/v1/models', expectStatus: 200 },
    connection: { service: 'llm', baseUrl: 'http://hope-lmstudio-2:1234/v1', extraJson: { authMode: 'none' } },
  } as any;

  it('creates the SYSTEM self-hosted connection through the connection create path and the engine, on ONE lane', async () => {
    const { service, providerConnections, engineRepository, $transaction, events, connections } = harness();
    const res = await service.register(body);

    expect($transaction).toHaveBeenCalledTimes(1);
    expect(providerConnections.upsertRow).toHaveBeenCalledWith(
      'llm',
      'lmstudio-gpu-2',
      expect.objectContaining({
        provider: 'openai-compatible',
        providerType: 'lm-studio',
        baseUrl: 'http://hope-lmstudio-2:1234/v1',
        enabled: true,
        name: 'LM Studio on gpu-2',
      }),
      SYSTEM_TENANT_ID,
      0,
      LANE,
      expect.any(Array),
    );
    expect(engineRepository.create).toHaveBeenCalledWith(expect.anything(), LANE);
    expect(res).toMatchObject({ slug: 'lmstudio-gpu-2', tenantId: SYSTEM_TENANT_ID, status: 'REGISTERED', connectionId: connections[0].id });
    expect(events()).toContainEqual(
      expect.objectContaining({ type: SysEventType.ResourceCreated, resourceType: ResourceType.InferenceEngine, resourceId: res.id }),
    );
  });

  // TASK-1188 Phase 2 follow-up — the connection's sys-event waits for the engine transaction.
  it('the connection sys-event is emitted only AFTER the transaction commits', async () => {
    const h = harness();
    let emittedInsideTransaction = false;
    h.$transaction.mockImplementationOnce(async (work: (tx: unknown) => Promise<unknown>) => {
      const result = await work(LANE);
      emittedInsideTransaction = h.emitter.emit.mock.calls.length > 0;
      return result;
    });
    await h.service.register(body);
    expect(emittedInsideTransaction).toBe(false);
    expect(h.events()).toContainEqual(
      expect.objectContaining({ type: SysEventType.ResourceCreated, resourceType: ResourceType.AiProviderConnection, data: expect.objectContaining({ action: 'connection-created' }) }),
    );
  });

  it('a rolled-back registration emits NO connection event (engine insert fails after the connection write)', async () => {
    const h = harness();
    h.engineRepository.create.mockRejectedValueOnce(new Error('unique violation'));
    await expect(h.service.register(body)).rejects.toThrow('unique violation');
    expect(h.providerConnections.upsertRow).toHaveBeenCalledTimes(1);
    expect(h.emitter.emit).not.toHaveBeenCalled();
  });

  it('does not create the engine when the connection create path refuses (nothing to roll back outside the lane)', async () => {
    const h = harness();
    h.providerConnections.upsertRow.mockRejectedValueOnce(new BadRequestException({ code: 'CONNECTION_ENDPOINT_REQUIRED' }));
    await expect(h.service.register(body)).rejects.toBeInstanceOf(BadRequestException);
    expect(h.engineRepository.create).not.toHaveBeenCalled();
    expect(h.emitter.emit).not.toHaveBeenCalled();
  });

  it('a failed engine insert fails the whole transaction (the connection write was on the same lane)', async () => {
    const h = harness();
    h.engineRepository.create.mockRejectedValueOnce(new Error('unique violation'));
    await expect(h.service.register(body)).rejects.toThrow('unique violation');
    expect(h.providerConnections.upsertRow.mock.calls[0][5]).toBe(LANE);
    expect(h.emitter.emit).not.toHaveBeenCalled();
  });

  it('links an existing SYSTEM self-hosted connection given by id, without creating one', async () => {
    const lm = connection({ id: '0198a1b2-0000-7000-8000-000000000001' });
    const { service, providerConnections } = harness({ connections: [lm] });
    const res = await service.register({ ...body, slug: 'lm-studio', connection: undefined, connectionId: lm.id });
    expect(providerConnections.upsertRow).not.toHaveBeenCalled();
    expect(res.connectionId).toBe(lm.id);
  });

  it.each([
    ['a cloud vendor', connection({ id: 'x1', provider: 'openai', slug: 'openai', baseUrl: null })],
    ['a tenant row', connection({ id: 'x2', tenantId: TENANT, provider: 'openai-compatible', slug: 'mine' })],
  ])('refuses to link %s (400 ENGINE_CONNECTION_NOT_SELF_HOSTED)', async (_l, row) => {
    const { service, engineRepository } = harness({ connections: [row] });
    await expect(service.register({ ...body, connection: undefined, connectionId: row.id })).rejects.toMatchObject({
      response: { code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_NOT_SELF_HOSTED },
    });
    expect(engineRepository.create).not.toHaveBeenCalled();
  });

  it('refuses a connection another engine already owns (409)', async () => {
    const lm = connection({ id: 'conn-lm' });
    const { service } = harness({ connections: [lm], engines: [engine()] });
    await expect(service.register({ ...body, connection: undefined, connectionId: 'conn-lm' })).rejects.toMatchObject({
      response: { code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_TAKEN },
    });
  });

  it.each([
    ['neither', { connection: undefined }],
    ['both', { connectionId: 'conn-lm' }],
  ])('refuses %s connectionId and connection (400)', async (_l, over) => {
    const { service } = harness({ connections: [connection({ id: 'conn-lm' })] });
    await expect(service.register({ ...body, ...over })).rejects.toMatchObject({
      response: { code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_REQUIRED },
    });
  });

  it('refuses a slug already registered (409)', async () => {
    const { service, providerConnections } = harness({ engines: [engine({ slug: 'lmstudio-gpu-2' })] });
    await expect(service.register(body)).rejects.toMatchObject({ response: { code: INFERENCE_ENGINE_ERROR_CODES.SLUG_TAKEN } });
    expect(providerConnections.upsertRow).not.toHaveBeenCalled();
  });
});

describe('update (OCC) and retire', () => {
  it('updates name, servedTasks, acceptedFormats and healthProbe under the expected version, with a sys-event', async () => {
    const e = engine({ version: 4 });
    const { service, engineRepository, events } = harness({ engines: [e] });
    const res = await service.update(
      e.id,
      { name: 'renamed', acceptedFormats: [AiModelFormat.GGUF], healthProbe: { path: '/health', expectStatus: 200 } } as any,
      4,
    );
    expect(engineRepository.updateWithVersion).toHaveBeenCalledWith(e.id, e, 4, expect.anything());
    expect(res).toMatchObject({ name: 'renamed', acceptedFormats: [AiModelFormat.GGUF], version: 5 });
    expect(events()).toContainEqual(
      expect.objectContaining({
        type: SysEventType.ResourceUpdated,
        resourceId: e.id,
        data: expect.objectContaining({ previousVersion: 4, newVersion: 5 }),
      }),
    );
  });

  it('a stale version is a 412-class OptimisticConcurrencyException; no event', async () => {
    const e = engine({ version: 4 });
    const { service, emitter } = harness({ engines: [e] });
    await expect(service.update(e.id, { name: 'x' } as any, 3)).rejects.toBeInstanceOf(OptimisticConcurrencyException);
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('an update without a version cannot be verified', async () => {
    const e = engine();
    const { service } = harness({ engines: [e] });
    await expect(service.update(e.id, { name: 'x' } as any)).rejects.toBeInstanceOf(OptimisticConcurrencyException);
  });

  it('an empty update is a 400', async () => {
    const e = engine();
    const { service } = harness({ engines: [e] });
    await expect(service.update(e.id, {} as any, 1)).rejects.toMatchObject({ response: { code: INFERENCE_ENGINE_ERROR_CODES.NO_CHANGES } });
  });

  it('a RETIRED engine is not edited (409)', async () => {
    const e = engine({ status: 'RETIRED' });
    const { service } = harness({ engines: [e] });
    await expect(service.update(e.id, { name: 'x' } as any, 1)).rejects.toBeInstanceOf(ConflictException);
  });

  it('retire sets RETIRED and disables the owned connection on ONE lane, with an event for each', async () => {
    const lm = connection({ id: 'conn-lm' });
    const e = engine();
    const { service, engineRepository, connectionRepository, $transaction, events } = harness({ engines: [e], connections: [lm] });
    const res = await service.retire(e.id);
    expect($transaction).toHaveBeenCalledTimes(1);
    expect(engineRepository.updateWithVersion).toHaveBeenCalledWith(e.id, e, 1, LANE);
    expect(connectionRepository.updateWithVersion).toHaveBeenCalledWith(lm.id, lm, lm.version, LANE);
    expect(lm.enabled).toBe(false);
    expect(res.status).toBe('RETIRED');
    expect(res.statusChangedAt).not.toBeNull();
    const kinds = events().map((ev) => [ev.type, ev.resourceType, ev.resourceId]);
    expect(kinds).toContainEqual([SysEventType.ResourceUpdated, ResourceType.InferenceEngine, e.id]);
    expect(kinds).toContainEqual([SysEventType.ResourceUpdated, ResourceType.AiProviderConnection, lm.id]);
  });

  it('retiring a RETIRED engine writes nothing', async () => {
    const e = engine({ status: 'RETIRED' });
    const { service, engineRepository, emitter } = harness({ engines: [e] });
    await expect(service.retire(e.id)).resolves.toMatchObject({ status: 'RETIRED' });
    expect(engineRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('an unknown id is 404', async () => {
    const { service } = harness();
    await expect(service.get('missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('platform-admin only: a tenant caller gets 404 everywhere and nothing is written', () => {
  it.each([
    ['list', (s: InferenceEngineRegistryService) => s.list()],
    ['get', (s: InferenceEngineRegistryService, id: string) => s.get(id)],
    [
      'register',
      (s: InferenceEngineRegistryService) =>
        s.register({
          slug: 'x-engine',
          engineType: 'vllm',
          servedTasks: ['llm'],
          acceptedFormats: [],
          mode: 'external',
          connectionId: 'conn-lm',
        } as any),
    ],
    ['update', (s: InferenceEngineRegistryService, id: string) => s.update(id, { name: 'x' } as any, 1)],
    ['retire', (s: InferenceEngineRegistryService, id: string) => s.retire(id)],
  ])('%s → 404', async (_name, call) => {
    const e = engine();
    const h = harness({ roles: ['TENANT_ADMIN'], engines: [e], connections: [connection({ id: 'conn-lm' })] });
    await expect(call(h.service, e.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(h.engineRepository.create).not.toHaveBeenCalled();
    expect(h.engineRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(h.providerConnections.upsertRow).not.toHaveBeenCalled();
    expect(h.emitter.emit).not.toHaveBeenCalled();
  });
});
