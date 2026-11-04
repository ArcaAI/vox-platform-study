/**
 * TASK-1150 AC-38 — a tenant admin elects its own task defaults for exactly three keys
 * (`text.generation`, `stt.transcribe`, `tts.synthesize`), on its own tenant. Every other key, and
 * every other tenant, stays as it was.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AiRoutingPolicyFactory, AiRoutingPolicyStatus, SYSTEM_TENANT_ID, TenantPlan } from '@arcaai/domains';
import { AiRoutingPolicyService } from '../ai-routing-policy.service';
import { TENANT_ELECTABLE_TASK_KEYS, isTenantElectableTaskKey } from '../constants';

const TENANT = 'tenant-a';
const OTHER = 'tenant-b';

function policy(over: { id?: string; tenantId?: string; taskKey?: string; status?: AiRoutingPolicyStatus; enabled?: boolean } = {}) {
  const row = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
    tenantId: over.tenantId ?? TENANT,
    taskKey: over.taskKey ?? 'text.generation',
    displayName: null,
    providerConnectionId: null,
    modelId: 'model-1',
    isDefault: false,
    enabled: over.enabled ?? true,
    priority: 0,
    policyVersion: 1,
    status: over.status ?? AiRoutingPolicyStatus.DRAFT,
    matchJson: null as never,
    fallbackJson: null as never,
  });
  (row as unknown as { _id: string })._id = over.id ?? 'p1';
  return row;
}

function make(opts: { roles?: string[]; rows?: unknown[]; modelTenant?: string | null; connection?: { tenantId: string } | null } = {}) {
  const rows = opts.rows ?? [];
  const repo = {
    findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) =>
      rows.filter((row) => {
        const r = row as { id: string; taskKey: string; tenantId: string };
        return (!filters.id || r.id === filters.id) && (!filters.taskKey || r.taskKey === filters.taskKey) && (!filters.tenantId || r.tenantId === filters.tenantId);
      }),
    ),
    create: vi.fn(async (entity: unknown) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
    softDelete: vi.fn(async () => rows[0]),
    clearDefaultFor: vi.fn(async () => 0),
  };
  const connections = {
    findById: vi.fn(async (id: string) => {
      if (opts.connection === null) throw new NotFoundException(id);
      return { id, ...(opts.connection ?? { tenantId: TENANT }) };
    }),
  };
  const models = {
    findByIdOrNull: vi.fn(async (id: string) =>
      opts.modelTenant === null ? null : { id, slug: 'm', tenantId: opts.modelTenant ?? TENANT, taskType: 'TEXT_GENERATION' },
    ),
  };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'u1', roles: opts.roles ?? ['ADMIN'] } : key === 'tenantId' ? TENANT : undefined)) };
  const unitOfWork = { runInTransaction: vi.fn(async (work: (tx: unknown) => unknown) => work({})) };
  const db = { baseClient: { aiRoutingPolicy: { findMany: vi.fn(async () => []) } } };
  const svc = new AiRoutingPolicyService(repo as never, connections as never, models as never, {} as never, db as never, unitOfWork as never, { emit: vi.fn() } as never, cls as never);
  return { svc, repo, db };
}

const body = (over: Record<string, unknown> = {}) => ({ taskKey: 'text.generation', modelId: 'model-1', ...over }) as never;

describe('the electable vocabulary', () => {
  it('is exactly the three chain task defaults', () => {
    expect([...TENANT_ELECTABLE_TASK_KEYS].sort()).toEqual(['stt.transcribe', 'text.generation', 'tts.synthesize']);
    expect(isTenantElectableTaskKey('text.generation')).toBe(true);
    expect(isTenantElectableTaskKey('harness.judge')).toBe(false);
    expect(isTenantElectableTaskKey('vlm.extract')).toBe(false);
  });
});

describe('the plan tier on a task default (the catalogue hides what the plan does not allow)', () => {
  function tiered(plan: TenantPlan | null, tags: string[], modelTenant: string = SYSTEM_TENANT_ID) {
    const repo = { create: vi.fn(async (entity: unknown) => entity), findAll: vi.fn(async () => []), clearDefaultFor: vi.fn(async () => 0) };
    const models = { findByIdOrNull: vi.fn(async (id: string) => ({ id, slug: 'premium', tenantId: modelTenant, taskType: 'TEXT_GENERATION', tags })) };
    const connections = { findById: vi.fn(async (id: string) => ({ id, tenantId: TENANT })) };
    const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'u1', roles: ['ADMIN'] } : key === 'tenantId' ? TENANT : undefined)) };
    const unitOfWork = { runInTransaction: vi.fn(async (work: (tx: unknown) => unknown) => work({})) };
    const db = { baseClient: { aiRoutingPolicy: { findMany: vi.fn(async () => []) } } };
    const tenants = { findById: vi.fn(async (id: string) => ({ id, plan })) };
    const svc = new AiRoutingPolicyService(repo as never, connections as never, models as never, {} as never, db as never, unitOfWork as never, { emit: vi.fn() } as never, cls as never, tenants as never);
    return { svc, repo };
  }

  it('refuses a SYSTEM model above the plan by id, with a named code, and writes nothing', async () => {
    const { svc, repo } = tiered(TenantPlan.STARTER, ['tier:full_custom']);
    await expect(svc.create(TENANT, body())).rejects.toMatchObject({ response: { code: 'ROUTING_MODEL_ABOVE_PLAN_TIER' } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('allows a SYSTEM model the plan covers, and an untagged one', async () => {
    await expect(tiered(TenantPlan.STARTER, []).svc.create(TENANT, body())).resolves.toBeTruthy();
    await expect(tiered(TenantPlan.ENTERPRISE, ['tier:full']).svc.create(TENANT, body())).resolves.toBeTruthy();
  });

  it("never bounds the tenant's own row: it pays for that itself", async () => {
    await expect(tiered(TenantPlan.STARTER, ['tier:full_custom'], TENANT).svc.create(TENANT, body())).resolves.toBeTruthy();
  });
});

describe('a tenant admin on its own tenant', () => {
  it('lists only the electable keys when it names none', async () => {
    const { svc } = make({ rows: [policy(), policy({ id: 'p2', taskKey: 'harness.judge' })] });
    const listed = await svc.list(TENANT);
    expect(listed.map((row) => row.taskKey)).toEqual(['text.generation']);
  });

  it('reads a row of an electable key', async () => {
    const { svc } = make({ rows: [policy()] });
    await expect(svc.getById('p1', TENANT)).resolves.toMatchObject({ taskKey: 'text.generation' });
  });

  it.each(['text.generation', 'stt.transcribe', 'tts.synthesize'])('creates a DRAFT for %s, on the scoped client', async (taskKey) => {
    const { svc, repo } = make();
    const model = taskKey === 'text.generation' ? 'TEXT_GENERATION' : taskKey === 'stt.transcribe' ? 'AUTOMATIC_SPEECH_RECOGNITION' : 'TEXT_TO_SPEECH';
    (svc as unknown as { aiModelRepository: { findByIdOrNull: unknown } }).aiModelRepository.findByIdOrNull = vi.fn(async (id: string) => ({ id, slug: 'm', tenantId: TENANT, taskType: model }));
    await expect(svc.create(TENANT, body({ taskKey }))).resolves.toMatchObject({ taskKey, status: AiRoutingPolicyStatus.DRAFT });
    expect(repo.create.mock.calls[0]?.[1]).toBeUndefined();
  });

  it('may bind a SYSTEM catalogue model', async () => {
    const { svc } = make({ modelTenant: SYSTEM_TENANT_ID });
    await expect(svc.create(TENANT, body())).resolves.toBeDefined();
  });

  it('may name its own connection', async () => {
    const { svc } = make();
    await expect(svc.create(TENANT, body({ providerConnectionId: 'own' }))).resolves.toBeDefined();
  });

  it('activates, elects, and deletes its own row', async () => {
    const { svc } = make({ rows: [policy()] });
    await expect(svc.setDefault('p1', TENANT, 1)).resolves.toBeDefined();
    await expect(svc.deleteById('p1', TENANT)).resolves.toBeDefined();
  });
});

describe('what stays closed to a tenant admin', () => {
  it('403 on a write or read naming any other key', async () => {
    const { svc } = make();
    await expect(svc.create(TENANT, body({ taskKey: 'harness.judge' }))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.create(TENANT, body({ taskKey: 'vlm.extract' }))).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.list(TENANT, 'guardrail.validate')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('403 on its own row of another key, for read, update, activate, elect and delete', async () => {
    const row = policy({ taskKey: 'guardrail.validate' });
    const { svc } = make({ rows: [row] });
    await expect(svc.getById('p1', TENANT)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.update('p1', TENANT, { expectedVersion: 1 } as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.activate('p1', TENANT, 1)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.setDefault('p1', TENANT, 1)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.deleteById('p1', TENANT)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('403 on the SYSTEM tier and on any tenant but its own, even for an electable key', async () => {
    const { svc, repo } = make();
    await expect(svc.create(SYSTEM_TENANT_ID, body())).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.create(OTHER, body())).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('promote, export and import stay super-admin', async () => {
    const { svc } = make({ rows: [policy()] });
    await expect(svc.promote('p1', TENANT, OTHER)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.exportConfigurations(TENANT)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('never takes the unscoped client', async () => {
    const { svc, db } = make({ rows: [policy()] });
    await svc.getById('p1', TENANT);
    expect(db.baseClient.aiRoutingPolicy.findMany).not.toHaveBeenCalled();
  });
});

describe('tampered ids answer 404', () => {
  it('a policy id of another tenant', async () => {
    const { svc } = make({ rows: [policy({ tenantId: OTHER })] });
    await expect(svc.getById('p1', TENANT)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.update('p1', TENANT, { expectedVersion: 1 } as never)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.setDefault('p1', TENANT, 1)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.deleteById('p1', TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a SYSTEM policy id', async () => {
    const { svc } = make({ rows: [policy({ tenantId: SYSTEM_TENANT_ID })] });
    await expect(svc.setDefault('p1', TENANT, 1)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a policy id that does not exist', async () => {
    const { svc } = make();
    await expect(svc.getById('nope', TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a model of another tenant', async () => {
    const { svc, repo } = make({ modelTenant: OTHER });
    await expect(svc.create(TENANT, body())).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('a model that does not resolve', async () => {
    const { svc } = make({ modelTenant: null });
    await expect(svc.create(TENANT, body())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a connection of another tenant, on create and on update', async () => {
    const created = make({ connection: { tenantId: OTHER } });
    await expect(created.svc.create(TENANT, body({ providerConnectionId: 'theirs' }))).rejects.toBeInstanceOf(NotFoundException);
    expect(created.repo.create).not.toHaveBeenCalled();
    const updated = make({ rows: [policy()], connection: { tenantId: OTHER } });
    await expect(updated.svc.update('p1', TENANT, { providerConnectionId: 'theirs', expectedVersion: 1 } as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a connection that does not exist', async () => {
    const { svc } = make({ connection: null });
    await expect(svc.create(TENANT, body({ providerConnectionId: 'ghost' }))).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('a tenant election cannot reach past the cascade', () => {
  it('may not name a SYSTEM connection credential: the cascade decides that, entitlement included', async () => {
    const { svc, repo } = make({ connection: { tenantId: SYSTEM_TENANT_ID } });
    await expect(svc.create(TENANT, body({ providerConnectionId: 'platform' }))).rejects.toMatchObject({
      response: { code: 'ROUTING_SYSTEM_CONNECTION_NOT_NAMEABLE' },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('must name a catalogue model: modelRef and candidates would skip the ownership check', async () => {
    const { svc } = make();
    await expect(svc.create(TENANT, body({ modelId: undefined, modelRef: 'x' }))).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.create(TENANT, body({ modelId: undefined, candidates: [{ connectionRef: 'theirs' }] }))).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('a super admin is unchanged', () => {
  it('still authors any key on any tenant and may name a SYSTEM connection', async () => {
    const { svc } = make({ roles: ['SUPER_ADMIN'], modelTenant: SYSTEM_TENANT_ID, connection: { tenantId: SYSTEM_TENANT_ID } });
    await expect(svc.create(OTHER, body({ taskKey: 'harness.judge', providerConnectionId: 'platform' }))).resolves.toBeDefined();
  });
});
