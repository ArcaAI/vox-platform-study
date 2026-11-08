/**
 * TASK-1166 OD-7 — `AiRoutingPolicy` is the source of the platform default. Electing a model as the
 * platform default for a task writes the SYSTEM routing row (and keeps `isPlatformDefaultFor` in
 * sync until a later ticket drops the column).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    isPlatformDefaultFor: [] as AiTaskKind[],
    setPlatformDefaultFor(kinds: AiTaskKind[]) {
      this.isPlatformDefaultFor = kinds;
    },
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
  findPlatformDefaultsFor: vi.fn(async () => []),
  updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
};
const routing = {
  findCandidates: vi.fn(async (): Promise<unknown[]> => []),
  clearDefaultFor: vi.fn(async () => 1),
  create: vi.fn(async (entity: unknown) => entity),
  update: vi.fn(async (_id: string, entity: unknown) => entity),
};
const emitter = { emit: vi.fn() };
const cls = { get: vi.fn((k: string) => (k === 'user' ? { id: 'admin', roles: ['SUPER_ADMIN'] } : null)), set: vi.fn() };

function build(): AiModelService {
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
    routing,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  modelRow = target();
  routing.findCandidates.mockResolvedValue([]);
});

describe('TASK-1166 OD-7 setPlatformDefaultFor writes the SYSTEM routing row', () => {
  it('no row for the model yet: unseats the incumbent and creates an elected, ACTIVE SYSTEM row', async () => {
    await build().setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.TEXT_GENERATION] });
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
    // The column stays in sync (dropped by a later ticket).
    expect(modelRow.isPlatformDefaultFor).toEqual([AiTaskKind.TEXT_GENERATION]);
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
    modelRow = target({ isPlatformDefaultFor: [AiTaskKind.SPEECH_TO_TEXT] });
    const own = routingRow({ taskKey: 'stt.transcribe', modelId: 'm-target', isDefault: true });
    routing.findCandidates.mockResolvedValue([own]);
    await build().setPlatformDefaultFor('m-target', { tasks: [] });
    expect(routing.findCandidates).toHaveBeenCalledWith([SYSTEM_TENANT_ID], 'stt.transcribe', TX, expect.anything());
    expect(routing.clearDefaultFor).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'stt.transcribe', null, TX, 'admin');
  });

  it('a task kind with no inference task key (e.g. EMBEDDING) writes the column only', async () => {
    await build().setPlatformDefaultFor('m-target', { tasks: [AiTaskKind.EMBEDDING] });
    expect(routing.findCandidates).not.toHaveBeenCalled();
    expect(routing.create).not.toHaveBeenCalled();
    expect(modelRow.isPlatformDefaultFor).toEqual([AiTaskKind.EMBEDDING]);
  });
});
