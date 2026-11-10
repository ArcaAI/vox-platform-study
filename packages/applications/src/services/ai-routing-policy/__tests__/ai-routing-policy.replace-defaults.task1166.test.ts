/**
 * TASK-1166 (Round 3 follow-ups) — the atomic "replace ordered defaults" write, the tenant-readable
 * projection of the platform defaults, and the per-task override count.
 *
 * The routing rows live in an in-memory store behind a transactional fake: `runInTransaction`
 * stages every write on a copy and commits it only when the work resolves, which is what Prisma's
 * `$transaction(callback)` guarantees. That lets the tests prove a failure mid-replace leaves the
 * old rows exactly as they were.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { AiRoutingPolicyEntityMapper, AiRoutingPolicyFactory, AiRoutingPolicyStatus, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiRoutingPolicyService } from '../ai-routing-policy.service';

const TENANT = 'tenant-a';
const OTHER = 'tenant-b';
const KEY = 'text.generation';
const SUPER = ['SUPER_ADMIN'];
const ADMIN = ['ADMIN'];
const mapper = AiRoutingPolicyEntityMapper.getInstance();

let seq = 0;
function policy(over: Record<string, any> = {}) {
  const entity = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
    tenantId: over.tenantId ?? SYSTEM_TENANT_ID,
    taskKey: over.taskKey ?? KEY,
    displayName: over.displayName ?? null,
    providerConnectionId: over.providerConnectionId ?? null,
    modelId: over.modelId ?? 'm-old',
    isDefault: over.isDefault ?? false,
    enabled: over.enabled ?? true,
    priority: over.priority ?? 0,
    policyVersion: over.policyVersion ?? ++seq,
    status: over.status ?? AiRoutingPolicyStatus.ACTIVE,
  });
  (entity as any)._id = over.id ?? `row-${seq}`;
  (entity as any)._version = over.version ?? 2;
  if (over.resourceStatus) (entity as any)._resourceStatus = over.resourceStatus;
  return entity;
}

type Row = Record<string, any>;
const NOW = new Date("2026-11-08T00:00:00Z");
const toRow = (entity: any): Row => ({ ...mapper.toPersistence(entity), id: entity.id, version: entity.version, createdAt: NOW, updatedAt: NOW, activatedAt: entity.activatedAt ?? null, resourceStatusUpdatedAt: null });

function matches(where: Record<string, any>, row: Row): boolean {
  return Object.entries(where).every(([field, cond]) => {
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('in' in cond) return (cond.in as unknown[]).includes(row[field]);
      if ('not' in cond) return row[field] !== cond.not;
    }
    return row[field] === cond;
  });
}

function client(rows: Row[]) {
  return {
    __rows: rows,
    aiRoutingPolicy: {
      findMany: vi.fn(async ({ where }: { where: Record<string, any> }) => rows.filter((row) => matches(where, row)).map((row) => ({ ...row }))),
      groupBy: vi.fn(async ({ by, where }: { by: string[]; where: Record<string, any> }) => {
        const seen = new Map<string, Row>();
        for (const row of rows.filter((r) => matches(where, r))) {
          const key = by.map((field) => row[field]).join('|');
          if (!seen.has(key)) seen.set(key, Object.fromEntries(by.map((field) => [field, row[field]])));
        }
        return [...seen.values()];
      }),
    },
  };
}

interface MakeOptions {
  roles?: string[];
  rows?: any[];
  failCreateAt?: number;
  models?: Record<string, { tenantId: string; taskType: string; slug?: string; name?: string; provider?: string | null }>;
  connections?: Record<string, { tenantId: string; provider: string; name?: string | null; endpoint?: string }>;
}

function make(opts: MakeOptions = {}) {
  let committed: Row[] = (opts.rows ?? []).map(toRow);
  let creates = 0;
  const baseClients: ReturnType<typeof client>[] = [];
  const repo = {
    create: vi.fn(async (entity: any, tx: any) => {
      creates += 1;
      if (opts.failCreateAt !== undefined && creates === opts.failCreateAt) throw new Error('database went away');
      const row = { ...toRow(entity), version: 1 };
      tx.__rows.push(row);
      return mapper.toDomainEntity({ ...row } as any);
    }),
    updateWithVersion: vi.fn(async (id: string, entity: any, expected: number, tx: any) => {
      const row = tx.__rows.find((r: Row) => r.id === id);
      if (!row || row.version !== expected) throw new OptimisticConcurrencyException('AiRoutingPolicy', id, { expectedVersion: expected, currentVersion: row?.version });
      Object.assign(row, mapper.toPersistenceChanges(entity));
      row.version += 1;
      return mapper.toDomainEntity({ ...row } as any);
    }),
    clearDefaultFor: vi.fn(async (tenantId: string, taskKey: string, exceptId: string | null, tx: any) => {
      let count = 0;
      for (const row of tx.__rows as Row[]) {
        if (row.tenantId === tenantId && row.taskKey === taskKey && row.isDefault && row.resourceStatus !== 'DELETED' && row.id !== exceptId) {
          row.isDefault = false;
          row.version += 1;
          count += 1;
        }
      }
      return count;
    }),
    findCandidates: vi.fn(async (tenantIds: string[], taskKey: string) =>
      committed
        .filter((row) => tenantIds.includes(row.tenantId) && row.taskKey === taskKey && row.status === 'ACTIVE' && row.resourceStatus === 'ENABLED' && row.enabled)
        .sort((a, b) => a.priority - b.priority)
        .map((row) => mapper.toDomainEntity({ ...row } as any)),
    ),
    findAll: vi.fn(async () => []),
  };
  const models = opts.models ?? {
    'm-1': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION' },
    'm-2': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION' },
    'm-3': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION' },
    'm-4': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION' },
  };
  const modelOf = (id: string) => (models[id] ? { id, slug: models[id].slug ?? id, name: models[id].name ?? id.toUpperCase(), provider: models[id].provider ?? null, resourceStatus: 'ENABLED', ...models[id] } : null);
  const modelRepo = {
    findByIdOrNull: vi.fn(async (id: string) => modelOf(id)),
    findAll: vi.fn(async ({ filters }: { filters: { id: { in: string[] } } }) => filters.id.in.map(modelOf).filter(Boolean)),
  };
  const connections = opts.connections ?? {};
  const connectionOf = (id: string) => (connections[id] ? { id, service: 'llm', ...connections[id] } : null);
  const connectionRepo = {
    findById: vi.fn(async (id: string) => connectionOf(id)),
    findAll: vi.fn(async ({ filters }: { filters: { id?: { in: string[] }; tenantId?: string; provider?: { in: string[] } } }) =>
      filters.id
        ? filters.id.in.map(connectionOf).filter(Boolean)
        : Object.keys(connections)
            .map(connectionOf)
            .filter((c) => c && c.tenantId === filters.tenantId && filters.provider?.in.includes(c.provider)),
    ),
  };
  const unitOfWork = {
    runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
      const staged = committed.map((row) => ({ ...row }));
      const result = await work(client(staged));
      committed = staged;
      return result;
    }),
  };
  const databaseService = {
    get baseClient() {
      const c = client(committed);
      baseClients.push(c);
      return c;
    },
  };
  const events = { emit: vi.fn() };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'u1', roles: opts.roles ?? SUPER } : key === 'tenantId' ? TENANT : undefined)) };
  const svc = new AiRoutingPolicyService(
    repo as any,
    connectionRepo as any,
    modelRepo as any,
    {} as any,
    databaseService as any,
    unitOfWork as any,
    events as any,
    cls as any,
  );
  return { svc, repo, unitOfWork, events, baseClients, rows: () => committed };
}

const sysChain = () => [
  policy({ id: 'old-1', modelId: 'm-old', isDefault: true, priority: 0, policyVersion: 1, version: 3 }),
  policy({ id: 'old-2', modelId: 'm-old2', priority: 1, policyVersion: 2, version: 2 }),
  policy({ id: 'gone', modelId: 'm-x', priority: 2, policyVersion: 3, version: 4, resourceStatus: ResourceStatusType.DELETED }),
];
// 1 + 3 + 2 + 4 — the deleted row counts, so a delete can never bring the token back to an old value.
const SYS_VERSION = 10;

describe('TASK-1166 replaceTaskDefaults — atomic replace of one tier', () => {
  it('reports the tier version over every row, deleted ones included, and the live rows in serving order', async () => {
    const { svc } = make({ rows: sysChain() });
    const result = await svc.getTaskDefaults(TENANT, KEY, 'system');
    expect(result).toMatchObject({ tenantId: SYSTEM_TENANT_ID, taskKey: KEY, tier: 'system', version: SYS_VERSION });
    expect(result.candidates.map((c) => c.id)).toEqual(['old-1', 'old-2']);
  });

  it('archives the old chain and writes the new one in ONE transaction, the first elected, priority = position', async () => {
    const { svc, rows, unitOfWork, events, repo } = make({ rows: sysChain() });
    const result = await svc.replaceTaskDefaults(TENANT, KEY, {
      tier: 'system',
      candidates: [{ modelId: 'm-1' }, { modelId: 'm-2', displayName: 'm-2 · azure' }, { modelId: 'm-3' }],
      expectedVersion: SYS_VERSION,
    });

    expect(unitOfWork.runInTransaction).toHaveBeenCalledTimes(1);
    for (const call of [...repo.create.mock.calls, ...repo.updateWithVersion.mock.calls]) expect(call[call.length - 1]).toHaveProperty('__rows');

    const live = rows().filter((r) => r.status === 'ACTIVE' && r.resourceStatus === 'ENABLED');
    expect(live.map((r) => [r.modelId, r.priority, r.isDefault])).toEqual([
      ['m-1', 0, true],
      ['m-2', 1, false],
      ['m-3', 2, false],
    ]);
    expect(live.every((r) => r.tenantId === SYSTEM_TENANT_ID && r.enabled && r.activatedAt)).toBe(true);
    expect(live.map((r) => r.policyVersion)).toEqual([4, 5, 6]);
    expect(rows().filter((r) => r.isDefault && r.resourceStatus !== 'DELETED')).toHaveLength(1);

    const archived = rows().filter((r) => r.id === 'old-1' || r.id === 'old-2');
    expect(archived.map((r) => [r.status, r.isDefault])).toEqual([
      ['ARCHIVED', false],
      ['ARCHIVED', false],
    ]);

    expect(result.candidates.map((c) => c.modelId)).toEqual(['m-1', 'm-2', 'm-3']);
    expect(result.candidates[1]?.displayName).toBe('m-2 · azure');
    expect(result.version).toBeGreaterThan(SYS_VERSION);
    expect((await svc.getTaskDefaults(TENANT, KEY, 'system')).version).toBe(result.version);

    const kinds = events.emit.mock.calls.map((call) => call[1]?.data?.reason ?? call[0]);
    expect(kinds.filter((k) => k === 'replaced')).toHaveLength(2);
    expect(events.emit.mock.calls.filter((call) => call[1]?.data?.reason === 'replacement')).toHaveLength(3);
  });

  it('a failure mid-transaction leaves the old rows exactly as they were and emits nothing', async () => {
    const { svc, rows, events } = make({ rows: sysChain(), failCreateAt: 2 });
    const before = JSON.stringify(rows());
    await expect(
      svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'm-1' }, { modelId: 'm-2' }], expectedVersion: SYS_VERSION }),
    ).rejects.toThrow('database went away');
    expect(JSON.stringify(rows())).toBe(before);
    expect(rows().find((r) => r.id === 'old-1')).toMatchObject({ status: 'ACTIVE', isDefault: true, version: 3 });
    expect(events.emit).not.toHaveBeenCalled();
  });

  it('a stale tier version is a concurrency error and writes nothing', async () => {
    const { svc, rows, repo } = make({ rows: sysChain() });
    await expect(svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'm-1' }], expectedVersion: SYS_VERSION - 1 })).rejects.toBeInstanceOf(
      OptimisticConcurrencyException,
    );
    expect(repo.create).not.toHaveBeenCalled();
    expect(rows().find((r) => r.id === 'old-1')?.status).toBe('ACTIVE');
  });

  it('a replace with no version token is refused, never written unguarded', async () => {
    const { svc, repo } = make({ rows: sysChain() });
    await expect(svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'm-1' }] })).rejects.toBeInstanceOf(OptimisticConcurrencyException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('replacing an identical chain writes nothing and returns the same version', async () => {
    const rows = [policy({ id: 'a', modelId: 'm-1', isDefault: true, version: 3 }), policy({ id: 'b', modelId: 'm-2', priority: 1, version: 2 }), sysChain()[2]];
    const { svc, repo } = make({ rows });
    const result = await svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'm-1' }, { modelId: 'm-2' }], expectedVersion: SYS_VERSION });
    expect(result.version).toBe(SYS_VERSION);
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('refuses more than three candidates, or the same model twice', async () => {
    const { svc } = make();
    const four = ['m-1', 'm-2', 'm-3', 'm-4'].map((modelId) => ({ modelId }));
    await expect(svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: four, expectedVersion: 1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [], expectedVersion: 1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'm-1' }, { modelId: 'm-1' }], expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a model that cannot serve the task before opening the transaction', async () => {
    const { svc, unitOfWork } = make({ models: { asr: { tenantId: SYSTEM_TENANT_ID, taskType: 'AUTOMATIC_SPEECH_RECOGNITION' } } });
    await expect(svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'asr' }], expectedVersion: 1 })).rejects.toMatchObject({
      response: { code: 'ROUTING_MODEL_TASK_MISMATCH' },
    });
    expect(unitOfWork.runInTransaction).not.toHaveBeenCalled();
  });

  it('the SYSTEM tier is platform admins only: a tenant admin gets 403 on read and write', async () => {
    const { svc, unitOfWork } = make({ roles: ADMIN, rows: sysChain() });
    await expect(svc.getTaskDefaults(TENANT, KEY, 'system')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.replaceTaskDefaults(TENANT, KEY, { tier: 'system', candidates: [{ modelId: 'm-1' }], expectedVersion: SYS_VERSION })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(unitOfWork.runInTransaction).not.toHaveBeenCalled();
  });

  it('a tenant admin replaces its OWN tier for an electable key; another key or tenant is refused', async () => {
    const own = [policy({ id: 't-1', tenantId: TENANT, modelId: 'm-old', isDefault: true, version: 2 })];
    const { svc, rows } = make({ roles: ADMIN, rows: own });
    const result = await svc.replaceTaskDefaults(TENANT, KEY, { tier: 'tenant', candidates: [{ modelId: 'm-1' }, { modelId: 'm-2' }], expectedVersion: 3 });
    expect(result.tenantId).toBe(TENANT);
    expect(rows().filter((r) => r.tenantId === TENANT && r.status === 'ACTIVE').map((r) => r.modelId)).toEqual(['m-1', 'm-2']);

    await expect(svc.replaceTaskDefaults(TENANT, 'harness.judge', { tier: 'tenant', candidates: [{ modelId: 'm-1' }], expectedVersion: 1 })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(svc.replaceTaskDefaults(OTHER, KEY, { tier: 'tenant', candidates: [{ modelId: 'm-1' }], expectedVersion: 1 })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a tenant admin may not name a SYSTEM connection on its own tier', async () => {
    const { svc } = make({ roles: ADMIN, connections: { 'sys-conn': { tenantId: SYSTEM_TENANT_ID, provider: 'azure' } } });
    await expect(
      svc.replaceTaskDefaults(TENANT, KEY, { tier: 'tenant', candidates: [{ modelId: 'm-1', providerConnectionId: 'sys-conn' }], expectedVersion: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("the tenant tier cannot address the SYSTEM tenant (that is the 'system' tier)", async () => {
    const { svc } = make();
    await expect(svc.replaceTaskDefaults(SYSTEM_TENANT_ID, KEY, { tier: 'tenant', candidates: [{ modelId: 'm-1' }], expectedVersion: 1 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('TASK-1166 getPlatformTaskDefaults — tenant-readable projection', () => {
  it('names the platform models and providers in order for the three electable keys, without connection ids', async () => {
    const rows = [
      policy({ id: 's-2', modelId: 'm-2', priority: 1, providerConnectionId: 'sys-azure' }),
      policy({ id: 's-1', modelId: 'm-1', priority: 5, isDefault: true }),
      policy({ id: 's-dup', modelId: 'm-1', priority: 2 }),
      policy({ id: 'tenant-own', tenantId: TENANT, modelId: 'm-3', isDefault: true }),
    ];
    const { svc } = make({
      roles: ADMIN,
      rows,
      models: {
        'm-1': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION', slug: 'gpt-x', name: 'GPT X', provider: 'lm-studio' },
        'm-2': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION', slug: 'claude-y', name: 'Claude Y' },
      },
      connections: {
        'sys-azure': { tenantId: SYSTEM_TENANT_ID, provider: 'azure', name: 'HOPE Azure', endpoint: 'https://secret.example' },
        'sys-lms': { tenantId: SYSTEM_TENANT_ID, provider: 'lm-studio', slug: 'lm-studio', name: 'LM Studio', endpoint: 'http://secret-lms.example' },
      },
    });
    const result = await svc.getPlatformTaskDefaults();
    expect(result.map((r) => r.taskKey)).toEqual(['text.generation', 'stt.transcribe', 'tts.synthesize']);
    expect(result[0]?.models).toEqual([
      // A row that names no connection is named after the provider's SYSTEM connection, never the raw id (TASK-1168 follow-up).
      { position: 0, modelId: 'm-1', modelSlug: 'gpt-x', modelName: 'GPT X', provider: 'lm-studio', providerName: 'LM Studio' },
      { position: 1, modelId: 'm-2', modelSlug: 'claude-y', modelName: 'Claude Y', provider: 'azure', providerName: 'HOPE Azure' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/sys-azure|sys-lms|secret\.example|secret-lms|providerConnectionId/);
  });

  it("names an in-process model 'HOPE' and a model with its own connection after that connection (TASK-1168 follow-up)", async () => {
    const rows = [
      policy({ id: 's-1', modelId: 'm-1', priority: 1, isDefault: true }),
      policy({ id: 's-2', modelId: 'm-2', priority: 2 }),
    ];
    const { svc } = make({
      roles: ADMIN,
      rows,
      models: {
        'm-1': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION', slug: 'whisper-ct2', provider: 'built-in' },
        'm-2': { tenantId: SYSTEM_TENANT_ID, taskType: 'TEXT_GENERATION', slug: 'qwen', provider: 'openai-compatible', sourceConnectionId: 'sys-gpu' },
      },
      connections: { 'sys-gpu': { tenantId: SYSTEM_TENANT_ID, provider: 'openai-compatible', slug: 'gpu-pool', name: 'GPU pool' } },
    });
    const names = (await svc.getPlatformTaskDefaults())[0]?.models.map((m) => m.providerName);
    expect(names).toEqual(['HOPE', 'GPU pool']);
  });
});

describe('TASK-1166 countTenantOverrides', () => {
  it('counts customer tenants with a live default of their own per task, in ONE grouped query', async () => {
    const rows = [
      policy({ tenantId: TENANT, modelId: 'm-1', isDefault: true }),
      policy({ tenantId: TENANT, modelId: 'm-2', priority: 1 }),
      policy({ tenantId: OTHER, modelId: 'm-1', isDefault: true }),
      policy({ tenantId: OTHER, taskKey: 'stt.transcribe', modelId: 'm-1', isDefault: true }),
      policy({ tenantId: 'tenant-c', modelId: 'm-1', status: AiRoutingPolicyStatus.DRAFT }),
      policy({ tenantId: 'tenant-d', modelId: 'm-1', enabled: false }),
      policy({ tenantId: 'tenant-e', modelId: 'm-1', resourceStatus: ResourceStatusType.DELETED }),
      policy({ tenantId: SYSTEM_TENANT_ID, modelId: 'm-1', isDefault: true }),
    ];
    const { svc, baseClients } = make({ rows });
    const result = await svc.countTenantOverrides();
    const byKey = Object.fromEntries(result.map((r) => [r.taskKey, r]));
    expect(byKey['text.generation']).toMatchObject({ tenantCount: 2 });
    expect([...(byKey['text.generation']?.tenantIds ?? [])].sort()).toEqual([TENANT, OTHER].sort());
    expect(byKey['stt.transcribe']).toMatchObject({ tenantCount: 1, tenantIds: [OTHER] });
    expect(baseClients.reduce((n, c) => n + c.aiRoutingPolicy.groupBy.mock.calls.length, 0)).toBe(1);
  });

  it('is platform-admin only', async () => {
    const { svc } = make({ roles: ADMIN });
    await expect(svc.countTenantOverrides()).rejects.toBeInstanceOf(ForbiddenException);
  });
});
