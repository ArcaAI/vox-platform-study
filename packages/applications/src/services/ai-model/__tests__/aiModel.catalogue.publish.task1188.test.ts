/**
 * TASK-1188 C-3 / J3 — the tenant catalogue OMITS a built-in model that is not published to the
 * tenant (the model's own `limitedToTenants`, or that of the SYSTEM connection it is declared on),
 * while a model outside the tenant's plan stays listed and greyed (`notInPlan`). A tenant named on
 * the list, and the platform (SYSTEM) view, list everything.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiModelService } from '../aiModel.service';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const T1 = 'tenant-1';
const T3 = 'tenant-3';

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  name: id,
  description: null,
  tenantId: SYSTEM,
  provider: 'lm-studio',
  taskType: 'TEXT_GENERATION',
  deploymentKind: 'SELF_HOSTED',
  availability: 'NOT_APPLICABLE',
  resourceStatus: 'ENABLED',
  tags: [],
  metaData: null,
  limitedToPlans: [],
  sourceConnectionId: null,
  wireModelId: id,
  format: 'GGUF',
  libraryName: 'llama.cpp',
  updatedAt: new Date('2026-11-23T00:00:00Z'),
  ...over,
});

const ROWS = [
  row('open-model'),
  row('t1-t2-only', { limitedToTenants: [T1, 'tenant-2'] }),
  row('on-t1-connection', { provider: 'openai-compatible', sourceConnectionId: 'sys-t1' }),
  row('enterprise-only', { limitedToPlans: ['ENTERPRISE'] }),
];

let clsTenant: string | undefined = T3;
let roles = ['TENANT_ADMIN'];
const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? clsTenant : k === 'user' ? { id: 'u', roles } : null)), set: vi.fn() };
const modelRepo = {
  findAll: vi.fn(async () => ROWS),
  findByTaskTypeSharedRead: vi.fn(async () => ROWS),
  findByTaskType: vi.fn(async () => ROWS),
  findById: vi.fn(async (id: string) => ROWS.find((r) => r.id === id) ?? null),
};
const tenantRepo = { findById: vi.fn(async (id: string) => ({ id, plan: 'STARTER' })) };
const connections = {
  list: vi.fn(async () => []),
  findDefaultRow: vi.fn(async (service: string, provider: string, tenantId: string) =>
    tenantId === SYSTEM ? { id: `sys-${provider}`, tenantId, service, provider, enabled: true, encryptedApiKey: null } : null,
  ),
  resolveConnection: vi.fn(async (service: string, provider: string) =>
    provider === 'lm-studio' ? { service, provider, source: 'system', encryptedApiKey: null } : null,
  ),
};
const SYS_T1 = {
  id: 'sys-t1',
  tenantId: SYSTEM,
  service: 'llm',
  provider: 'openai-compatible',
  defaultForProvider: null,
  enabled: true,
  resourceStatus: 'ENABLED',
  limitedToTenants: [T1],
};
const connectionRepo = {
  findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => {
    if (filters.resourceStatus === 'SUSPENDED') return [];
    return [SYS_T1];
  }),
};
const optOutRepo = { findAll: vi.fn(async () => []) };

function build(): AiModelService {
  return new (AiModelService as unknown as new (...args: unknown[]) => AiModelService)(
    modelRepo,
    { baseClient: {} },
    { emit: vi.fn() },
    cls,
    connections,
    tenantRepo,
    undefined,
    undefined,
    undefined,
    connectionRepo,
    optOutRepo,
  );
}

const catalogue = async () => build().getCatalogue();
const ids = async () => (await catalogue()).models.map((m) => m.id).sort();

beforeEach(() => {
  vi.clearAllMocks();
  clsTenant = T3;
  roles = ['TENANT_ADMIN'];
});

describe('TASK-1188 J3 AiModelService.getCatalogue — NOT_PUBLISHED is hidden, NOT_IN_PLAN is greyed', () => {
  it('T3 sees neither the T1/T2-only model nor the model on the T1-only connection', async () => {
    expect(await ids()).toEqual(['enterprise-only', 'open-model']);
  });

  it('a model outside the plan stays listed and greyed for T3', async () => {
    const m = (await catalogue()).models.find((row) => row.id === 'enterprise-only');
    expect(m).toMatchObject({ notInPlan: true, usable: false, unusableReason: 'not-in-plan' });
  });

  it("the Hope group's count does not include the hidden models", async () => {
    const { providers } = await catalogue();
    expect(providers.find((p) => p.group === 'hope')?.modelCount).toBe(2);
  });

  it('T1 (on both lists) sees every model', async () => {
    clsTenant = T1;
    expect(await ids()).toEqual(['enterprise-only', 'on-t1-connection', 'open-model', 't1-t2-only']);
  });

  it('the platform (SYSTEM) view lists everything', async () => {
    clsTenant = SYSTEM;
    roles = ['SUPER_ADMIN'];
    expect(await ids()).toEqual(['enterprise-only', 'on-t1-connection', 'open-model', 't1-t2-only']);
  });
});

describe('TASK-1188 J3 AiModelService.getByTaskTypeSharedRead — the providers picker omits NOT_PUBLISHED', () => {
  const slugs = async () => (await build().getByTaskTypeSharedRead('TEXT_GENERATION' as never)).map((m) => m.slug).sort();

  it('T3 never sees a model (or a connection) published to T1 only', async () => {
    expect(await slugs()).toEqual(['enterprise-only', 'open-model']);
  });

  it('T1 sees every model', async () => {
    clsTenant = T1;
    expect(await slugs()).toEqual(['enterprise-only', 'on-t1-connection', 'open-model', 't1-t2-only']);
  });
});

describe('TASK-1188 C-3 the publish list is a platform-admin field only', () => {
  it('the admin registry read carries limitedToTenants', async () => {
    clsTenant = undefined;
    roles = ['SUPER_ADMIN'];
    expect((await build().getById('t1-t2-only'))?.limitedToTenants).toEqual([T1, 'tenant-2']);
  });

  it("a tenant-reachable read never carries it (it names OTHER tenants' ids)", async () => {
    clsTenant = T1;
    const rows = await build().getByTaskTypeSharedRead('TEXT_GENERATION' as never);
    expect(rows.find((m) => m.slug === 't1-t2-only')).toBeDefined();
    for (const row of rows) expect(row).not.toHaveProperty('limitedToTenants');
  });
});

/** The few Prisma `where` operators the registry view's publish clause uses, evaluated over a row. */
function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Record<string, unknown>[]).every((c) => matchesWhere(row, c));
    if (key === 'OR') return (cond as Record<string, unknown>[]).some((c) => matchesWhere(row, c));
    if (key === 'NOT') return !matchesWhere(row, cond as Record<string, unknown>);
    const value = row[key];
    if (cond === null) return value === null || value === undefined;
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      return Object.entries(cond).every(([op, arg]) => {
        const list = (value ?? []) as unknown[];
        if (op === 'isEmpty') return (list.length === 0) === arg;
        if (op === 'has') return list.includes(arg);
        if (op === 'in') return (arg as unknown[]).includes(value);
        if (op === 'notIn') return !(arg as unknown[]).includes(value);
        throw new Error(`operator ${op} not modelled`);
      });
    }
    return value === cond;
  });
}

describe('TASK-1188 J3 AiModelService.listRegistry — the registry view omits NOT_PUBLISHED for a tenant', () => {
  const registry = async () => {
    const repo = {
      findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => ROWS.filter((row) => matchesWhere(row, filters))),
      count: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => ROWS.filter((row) => matchesWhere(row, filters)).length),
    };
    const service = new (AiModelService as unknown as new (...args: unknown[]) => AiModelService)(
      repo,
      { baseClient: {} },
      { emit: vi.fn() },
      cls,
      connections,
      tenantRepo,
      undefined,
      undefined,
      undefined,
      connectionRepo,
      optOutRepo,
    );
    const page = await service.listRegistry({});
    return { slugs: page.data.map((m) => m.slug).sort(), total: page.total };
  };

  it('T3 neither lists nor counts the T1/T2-only model or the model on the T1-only connection', async () => {
    expect(await registry()).toEqual({ slugs: ['enterprise-only', 'open-model'], total: 2 });
  });

  it('T1 and the platform list every row', async () => {
    clsTenant = T1;
    expect((await registry()).total).toBe(4);
    clsTenant = undefined;
    roles = ['SUPER_ADMIN'];
    expect((await registry()).total).toBe(4);
  });
});
