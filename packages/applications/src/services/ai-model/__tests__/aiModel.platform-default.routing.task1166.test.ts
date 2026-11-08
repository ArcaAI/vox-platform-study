/**
 * TASK-1166 OD-7 / OD-16 — `AiRoutingPolicy` is the ONLY source of the platform default. Electing a
 * model as the platform default for a task writes the SYSTEM routing row and nothing else: the
 * `AiModel.isPlatformDefaultFor` column is gone, and the response field is derived from those rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { AiRoutingPolicyFactory, AiRoutingPolicyStatus, AiTaskKind, ResourceType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiModelService } from '../aiModel.service';

const TX = { __tx: true };
const BASE = { $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(TX)) };

function target(over: Record<string, unknown> = {}) {
  return {
    id: 'm-target',
    slug: 'gemma',
    name: 'Gemma',
    tenantId: SYSTEM_TENANT_ID,
    resourceStatus: 'ENABLED',
    version: 4,
    sourceConnectionId: 'sys-pool',
    ...over,
  };
}

const routingRow = (over: Record<string, unknown>) =>
  AiRoutingPolicyFactory.CreateAiRoutingPolicy({
    tenantId: SYSTEM_TENANT_ID,
    taskKey: 'text.generation',
    modelId: 'other',
    isDefault: false,
    enabled: true,
    priority: 3,
    status: AiRoutingPolicyStatus.ACTIVE,
    policyVersion: 2,
    ...over,
  });

let modelRow = target();
const repo = {
  findById: vi.fn(async () => modelRow),
  updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
};
const routing = {
  // The elections the model holds BEFORE the write (the derived `isPlatformDefaultFor`).
  findAll: vi.fn(async (): Promise<unknown[]> => []),
  findCandidates: vi.fn(async (): Promise<unknown[]> => []),
  clearDefaultFor: vi.fn(async () => 1),
  create: vi.fn(async (entity: unknown) => entity),
  update: vi.fn(async (_id: string, entity: unknown) => entity),
};
const emitter = { emit: vi.fn() };
const cls = { get: vi.fn((k: string) => (k === 'user' ? { id: 'admin', roles: ['SUPER_ADMIN'] } : null)), set: vi.fn() };

function build(withRouting = true): AiModelService {
  return new (AiModelService as unknown as new (...a: unknown[]) => AiModelService)(
    repo,
    { baseClient: BASE },
    emitter,
    cls,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    withRouting ? routing : undefined,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  modelRow = target();
  routing.findCandidates.mockResolvedValue([]);
  routing.findAll.mockResolvedValue([]);
});

describe('TASK-1166 OD-7 setPlatformDefaultFor writes the SYSTEM routing row', () => {
  it('no row for the model yet: unseats the incumbent and creates an elected, ACTIVE SYSTEM row', async () => {
    const response = await build().setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.TEXT_GENERATION] });
    expect(routing.clearDefaultFor).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'text.generation', null, TX, 'admin');
    expect(routing.create).toHaveBeenCalledTimes(1);
    const [created, lane] = routing.create.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(lane).toBe(TX);
    expect(created).toMatchObject({
      tenantId: SYSTEM_TENANT_ID,
      taskKey: 'text.generation',
      taskKind: AiTaskKind.TEXT_GENERATION,
      modelId: 'm-target',
      providerConnectionId: 'sys-pool',
      isDefault: true,
      enabled: true,
      status: AiRoutingPolicyStatus.ACTIVE,
      priority: 0,
    });
    // OD-16 — the model row is not written; the response reports the election from the routing row.
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
    expect(response.isPlatformDefaultFor).toEqual([AiTaskKind.TEXT_GENERATION]);
    expect(emitter.emit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ resourceType: ResourceType.AiRoutingPolicy }));
  });

  it("the model already has a SYSTEM row: that row is elected, nothing is created", async () => {
    const own = routingRow({ modelId: 'm-target', priority: 2, enabled: false });
    routing.findCandidates.mockResolvedValue([routingRow({ modelId: 'other', isDefault: true }), own]);
    await build().setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.TEXT_GENERATION] });
    expect(routing.clearDefaultFor).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'text.generation', own.id, TX, 'admin');
    expect(routing.create).not.toHaveBeenCalled();
    expect(routing.update).toHaveBeenCalledWith(own.id, expect.objectContaining({ isDefault: true, enabled: true, status: AiRoutingPolicyStatus.ACTIVE }), TX);
  });

  it('withdrawing a task the model held clears its SYSTEM election', async () => {
    const own = routingRow({ taskKey: 'stt.transcribe', modelId: 'm-target', isDefault: true });
    // What the model holds today is read from the SYSTEM routing elections, not from a column.
    routing.findAll.mockResolvedValue([own]);
    routing.findCandidates.mockResolvedValue([own]);
    const response = await build().setPlatformDefaultFor('m-target', { tasks: [] });
    expect(routing.findAll).toHaveBeenCalledWith({
      filters: expect.objectContaining({ tenantId: SYSTEM_TENANT_ID, isDefault: true, modelId: { in: ['m-target'] } }),
    });
    expect(routing.findCandidates).toHaveBeenCalledWith([SYSTEM_TENANT_ID], 'stt.transcribe', TX, expect.anything());
    expect(routing.clearDefaultFor).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'stt.transcribe', null, TX, 'admin');
    expect(response.isPlatformDefaultFor).toEqual([]);
  });

  it('a default the model holds on another key (nlp.ner) is kept in the response and never cleared by the election', async () => {
    const ner = routingRow({ taskKey: 'nlp.ner', modelId: 'm-target', isDefault: true });
    routing.findAll.mockResolvedValue([ner]);
    const response = await build().setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.SPEECH_TO_TEXT] });
    expect(response.isPlatformDefaultFor).toEqual([AiTaskKind.SPEECH_TO_TEXT, AiTaskKind.NAMED_ENTITY_RECOGNITION]);
    // Withdrawing every writable task leaves the routing-policy default alone.
    vi.clearAllMocks();
    routing.findAll.mockResolvedValue([ner]);
    const withdrawn = await build().setPlatformDefaultFor('m-target', { tasks: [] });
    expect(routing.clearDefaultFor).not.toHaveBeenCalled();
    expect(withdrawn.isPlatformDefaultFor).toEqual([AiTaskKind.NAMED_ENTITY_RECOGNITION]);
  });

  it('a task kind with no election key (e.g. EMBEDDING) is a 400 — no row could record it', async () => {
    await expect(build().setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.TEXT_GENERATION, AiTaskKind.EMBEDDING] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(routing.findCandidates).not.toHaveBeenCalled();
    expect(routing.clearDefaultFor).not.toHaveBeenCalled();
    expect(routing.create).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('without the routing store the election cannot be recorded: 503, nothing written', async () => {
    await expect(build(false).setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.TEXT_GENERATION] })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });
});
