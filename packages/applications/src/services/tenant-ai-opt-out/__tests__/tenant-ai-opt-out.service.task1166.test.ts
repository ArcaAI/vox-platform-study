/**
 * TASK-1166 AC-C3/C4/C5 — a tenant admin switches a built-in model or a built-in self-hosted
 * provider off (and back on) for their OWN tenant. SYSTEM targets only; anything else is 404. A
 * platform admin acting on another tenant cannot veto on its behalf (no D-2 reason flow for this).
 * Every mutation broadcasts a sys-event.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { TenantAiOptOutService } from '../tenant-ai-opt-out.service';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

let user: Record<string, unknown> = { id: 'admin-a', roles: ['TENANT_ADMIN'], tenantId: TENANT_A };
let clsTenant: string | null = TENANT_A;
const cls = { get: vi.fn((k: string) => (k === 'user' ? user : k === 'tenantId' ? clsTenant : undefined)) };
const emitter = { emit: vi.fn() };

let rows: Array<Record<string, unknown>> = [];
const optOuts = {
  findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) =>
    rows.filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v)),
  ),
  create: vi.fn(async (entity: Record<string, unknown>) => {
    rows.push(entity);
    return entity;
  }),
  update: vi.fn(async (_id: string, entity: unknown) => entity),
};
const models = {
  findById: vi.fn(async (id: string) => {
    if (id === 'sys-model') return { id, tenantId: SYSTEM_TENANT_ID, slug: 'gemma' };
    if (id === 'b-own-model') return { id, tenantId: TENANT_B, slug: 'byo' };
    return null;
  }),
};
const connections = {
  findAll: vi.fn(async ({ filters }: { filters: { id: string; tenantId: string } }) => {
    const all = [
      { id: 'sys-ollama', tenantId: SYSTEM_TENANT_ID, service: 'llm', provider: 'openai-compatible' },
      { id: 'sys-vllm', tenantId: SYSTEM_TENANT_ID, service: 'stt', provider: 'vllm' },
      { id: 'sys-azure', tenantId: SYSTEM_TENANT_ID, service: 'llm', provider: 'azure' },
      { id: 'b-conn', tenantId: TENANT_B, service: 'llm', provider: 'openai-compatible' },
    ];
    return all.filter((c) => c.id === filters.id && c.tenantId === filters.tenantId);
  }),
};

const make = () => new TenantAiOptOutService(optOuts as never, models as never, connections as never, emitter as never, cls as never);

beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  user = { id: 'admin-a', roles: ['TENANT_ADMIN'], tenantId: TENANT_A };
  clsTenant = TENANT_A;
});

describe('TASK-1166 TenantAiOptOutService.set', () => {
  it('switches a built-in model off for the caller tenant and broadcasts ResourceCreated', async () => {
    const res = await make().set({ modelId: 'sys-model', optedOut: true });
    expect(res).toMatchObject({ tenantId: TENANT_A, modelId: 'sys-model', connectionId: null, optedOut: true });
    expect(optOuts.create).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenCalledWith(SysEventType.ResourceCreated, expect.objectContaining({ resourceType: ResourceType.TenantAiOptOut }));
  });

  it('switching it back on updates the same row (ResourceUpdated), never a second row', async () => {
    const svc = make();
    await svc.set({ modelId: 'sys-model', optedOut: true });
    const res = await svc.set({ modelId: 'sys-model', optedOut: false });
    expect(res.optedOut).toBe(false);
    expect(optOuts.create).toHaveBeenCalledTimes(1);
    expect(optOuts.update).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenLastCalledWith(SysEventType.ResourceUpdated, expect.objectContaining({ resourceType: ResourceType.TenantAiOptOut }));
  });

  it('switching on a model that was never off writes nothing', async () => {
    const res = await make().set({ modelId: 'sys-model', optedOut: false });
    expect(res).toMatchObject({ id: null, optedOut: false });
    expect(optOuts.create).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('switches a built-in self-hosted provider off (openai-compatible sibling or engine row)', async () => {
    await expect(make().set({ connectionId: 'sys-ollama', optedOut: true })).resolves.toMatchObject({ connectionId: 'sys-ollama', optedOut: true });
    await expect(make().set({ connectionId: 'sys-vllm', optedOut: true })).resolves.toMatchObject({ connectionId: 'sys-vllm' });
  });

  it('a cloud SYSTEM provider is not a switch-off target (400): the tenant vetoes cloud vendors on its own connection', async () => {
    await expect(make().set({ connectionId: 'sys-azure', optedOut: true })).rejects.toBeInstanceOf(BadRequestException);
  });

  it("another tenant's model or connection, or an unknown id, is 404", async () => {
    await expect(make().set({ modelId: 'b-own-model', optedOut: true })).rejects.toBeInstanceOf(NotFoundException);
    await expect(make().set({ connectionId: 'b-conn', optedOut: true })).rejects.toBeInstanceOf(NotFoundException);
    await expect(make().set({ modelId: 'nope', optedOut: true })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('exactly one target is required (400)', async () => {
    await expect(make().set({ optedOut: true })).rejects.toBeInstanceOf(BadRequestException);
    await expect(make().set({ modelId: 'sys-model', connectionId: 'sys-ollama', optedOut: true })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('AC-C5: a platform admin acting on another tenant cannot switch off on its behalf (403)', async () => {
    user = { id: 'root', roles: ['SUPER_ADMIN'], tenantId: SYSTEM_TENANT_ID };
    clsTenant = TENANT_B;
    await expect(make().set({ modelId: 'sys-model', optedOut: true })).rejects.toBeInstanceOf(ForbiddenException);
    expect(optOuts.create).not.toHaveBeenCalled();
  });

  it('no tenant context (or the SYSTEM tenant) has nothing to switch off (400)', async () => {
    user = { id: 'root', roles: ['SUPER_ADMIN'], tenantId: SYSTEM_TENANT_ID };
    clsTenant = null;
    await expect(make().set({ modelId: 'sys-model', optedOut: true })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('TASK-1166 TenantAiOptOutService.list', () => {
  it("lists the caller tenant's rows only (cross-tenant isolation)", async () => {
    rows = [
      { id: 'o1', tenantId: TENANT_A, modelId: 'sys-model', connectionId: null, optedOut: true },
      { id: 'o2', tenantId: TENANT_B, modelId: 'sys-model', connectionId: null, optedOut: true },
    ];
    const out = await make().list();
    expect(out.map((r) => r.id)).toEqual(['o1']);
    expect(optOuts.findAll).toHaveBeenCalledWith(expect.objectContaining({ filters: expect.objectContaining({ tenantId: TENANT_A }) }));
  });

  it('a platform admin may READ the working tenant’s switch-offs', async () => {
    user = { id: 'root', roles: ['SUPER_ADMIN'], tenantId: SYSTEM_TENANT_ID };
    clsTenant = TENANT_B;
    rows = [{ id: 'o2', tenantId: TENANT_B, modelId: 'sys-model', connectionId: null, optedOut: true }];
    expect((await make().list()).map((r) => r.id)).toEqual(['o2']);
  });
});
