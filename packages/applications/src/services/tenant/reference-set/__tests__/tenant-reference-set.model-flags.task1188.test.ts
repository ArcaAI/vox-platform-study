/**
 * TASK-1188 J4 — the reference set FLAGS every agent it clones that is bound (primary or fallback) to a
 * model the target tenant may not use (the gate's reason: `NOT_PUBLISHED`, `NOT_IN_PLAN`, …), and
 * notifies that tenant's admins in-app. It still COPIES the agent (content rule, TASK-890 OD-M): it
 * flags, it never skips. The gate still refuses the model at runtime.
 *
 * Boundaries mocked: repositories, the notification inbox, the clone ports (I/O).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCategory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { IAgentService } from '../../../agent/IAgentService';
import { INotificationInboxService } from '../../../notification/INotificationInboxService';
import { ReferenceSetModelCheck, type ReferenceSetModelFlag } from '../reference-set-model-check';
import { TenantReferenceSetService } from '../tenant-reference-set.service';

const T1 = '11111111-1111-1111-1111-111111111111';
const T3 = '33333333-3333-3333-3333-333333333333';

const cls = {
  get: vi.fn(() => undefined),
  set: vi.fn(),
  getId: vi.fn(() => 'cid'),
  run: vi.fn((optionsOrCallback: unknown, maybeCallback?: unknown) =>
    typeof optionsOrCallback === 'function' ? (optionsOrCallback as () => unknown)() : (maybeCallback as () => unknown)(),
  ),
};

// ── the helper ───────────────────────────────────────────────────────────────

const MODELS = [
  {
    id: 'm-t1',
    slug: 't1-only',
    tenantId: SYSTEM_TENANT_ID,
    provider: 'openai-compatible',
    taskType: 'TEXT_GENERATION',
    sourceConnectionId: null,
    limitedToPlans: [],
    limitedToTenants: [T1],
  },
  {
    id: 'm-open',
    slug: 'open',
    tenantId: SYSTEM_TENANT_ID,
    provider: 'openai-compatible',
    taskType: 'TEXT_GENERATION',
    sourceConnectionId: null,
    limitedToPlans: [],
    limitedToTenants: [],
  },
];
const repos = () => ({
  tenants: { findById: vi.fn(async (id: string) => ({ id, plan: 'PRO' })) },
  optOuts: { findAll: vi.fn(async () => []) },
  connections: { findAll: vi.fn(async () => []) },
  models: { findAll: vi.fn(async ({ filters }: { filters: { id: { in: string[] } } }) => MODELS.filter((m) => filters.id.in.includes(m.id))) },
  fallbacks: { findAll: vi.fn(async () => [{ agentId: 'sys-summ', modelId: 'm-t1', priority: 1 }]) },
  assignments: { findAll: vi.fn(async () => [{ userId: 'admin-1' }, { userId: 'admin-2' }, { userId: 'admin-1' }]) },
});
const inbox = { createSystem: vi.fn(async () => ({ id: 'n', created: true })) };
const moduleRef = { get: vi.fn((token: unknown) => (token === INotificationInboxService ? inbox : undefined)) };

function check(r = repos()) {
  return new ReferenceSetModelCheck(
    r.tenants as never,
    r.optOuts as never,
    r.connections as never,
    r.models as never,
    r.fallbacks as never,
    r.assignments as never,
    moduleRef as never,
    cls as never,
  );
}

const SOURCES = [
  { id: 'sys-scribe', slug: 'scribe', modelId: 'm-t1' },
  { id: 'sys-summ', slug: 'summariser', modelId: 'm-open' },
  { id: 'sys-none', slug: 'no-model', modelId: null },
];

beforeEach(() => {
  vi.clearAllMocks();
  moduleRef.get.mockImplementation((token: unknown) => (token === INotificationInboxService ? inbox : undefined));
});

describe('TASK-1188 J4 ReferenceSetModelCheck.flagsFor', () => {
  it('flags, for T3, the agent whose primary and the agent whose fallback is published to T1 only', async () => {
    const flags = await check().flagsFor(T3, SOURCES);
    expect(flags).toEqual([
      { agentSlug: 'scribe', modelSlug: 't1-only', binding: 'primary', reason: 'NOT_PUBLISHED' },
      { agentSlug: 'summariser', modelSlug: 't1-only', binding: 'fallback', reason: 'NOT_PUBLISHED' },
    ]);
  });

  it('flags nothing for T1, which may use every bound model', async () => {
    expect(await check().flagsFor(T1, SOURCES)).toEqual([]);
  });

  it('reads the bindings in a fixed number of queries, whatever the number of agents', async () => {
    const r = repos();
    await check(r).flagsFor(T3, SOURCES);
    expect(r.fallbacks.findAll).toHaveBeenCalledTimes(1);
    expect(r.models.findAll).toHaveBeenCalledTimes(1);
    expect(r.tenants.findById).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-1188 J4 ReferenceSetModelCheck.notify', () => {
  const FLAGS: ReferenceSetModelFlag[] = [{ agentSlug: 'scribe', modelSlug: 't1-only', binding: 'primary', reason: 'NOT_PUBLISHED' }];

  it('notifies every admin of THAT tenant once, on the platform-alert category, with the flags as data', async () => {
    await check().notify(T3, FLAGS);
    expect(inbox.createSystem).toHaveBeenCalledTimes(2);
    for (const [input] of inbox.createSystem.mock.calls as unknown as Array<[Record<string, any>]>) {
      expect(input).toMatchObject({
        tenantId: T3,
        category: NotificationCategory.PLATFORM_ALERT,
        data: { kind: 'reference-set-model-unavailable', agents: FLAGS },
      });
      expect(input.dedupeKey).toMatch(/^reference-set-model-unavailable:/);
    }
    expect((inbox.createSystem.mock.calls as unknown as Array<[{ targetUserId: string }]>).map(([i]) => i.targetUserId).sort()).toEqual([
      'admin-1',
      'admin-2',
    ]);
    expect(cls.set).toHaveBeenCalledWith('tenantId', T3);
  });

  it('is best effort: an inbox that is not wired, or fails, never throws', async () => {
    moduleRef.get.mockImplementation(() => {
      throw new Error('not registered');
    });
    await expect(check().notify(T3, FLAGS)).resolves.toBeUndefined();
    moduleRef.get.mockImplementation((token: unknown) => (token === INotificationInboxService ? inbox : undefined));
    inbox.createSystem.mockRejectedValueOnce(new Error('db down'));
    await expect(check().notify(T3, FLAGS)).resolves.toBeUndefined();
  });

  it('notifies no one when there is nothing to flag', async () => {
    await check().notify(T3, []);
    expect(inbox.createSystem).not.toHaveBeenCalled();
  });
});

// ── the service ──────────────────────────────────────────────────────────────

describe('TASK-1188 J4 TenantReferenceSetService — clone flags, never skips', () => {
  const agentRepository = { findSystemReferences: vi.fn(async () => SOURCES) };
  const empty = { findSystemReferences: vi.fn(async () => []), findSystemTemplates: vi.fn(async () => []), findAll: vi.fn(async () => []) };
  const assignmentRepository = { findAllForScope: vi.fn(async () => []), findAll: vi.fn(async () => []) };
  const agents = { cloneFromSystem: vi.fn(async (slug: string) => ({ agentId: `t-${slug}`, created: slug !== 'summariser', warnings: [] })) };
  const serviceRef = {
    get: vi.fn((token: unknown) =>
      token === IAgentService
        ? agents
        : (() => {
            throw new Error('not registered');
          })(),
    ),
  };
  const FLAG: ReferenceSetModelFlag = { agentSlug: 'scribe', modelSlug: 't1-only', binding: 'primary', reason: 'NOT_PUBLISHED' };
  const modelCheck = { flagsFor: vi.fn(async () => [FLAG]), notify: vi.fn(async () => undefined) };

  const make = (withCheck = true) =>
    new TenantReferenceSetService(
      agentRepository as never,
      empty as never,
      assignmentRepository as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      { baseClient: {} } as never,
      serviceRef as never,
      { emit: vi.fn() } as never,
      cls as never,
      empty as never,
      empty as never,
      (withCheck ? modelCheck : undefined) as never,
    );

  it('copies every agent, checks the ones it cloned in THIS run, reports the flags, and notifies the tenant', async () => {
    const summary = await make().resync(T3, { kinds: ['agents'] });
    expect(agents.cloneFromSystem.mock.calls.map((c) => c[0])).toEqual(['scribe', 'summariser', 'no-model']);
    expect(summary.kinds.agents).toMatchObject({ added: 2, skipped: 1, failed: 0 });
    // `summariser` already existed in the tenant (not cloned now), so it is not checked: its binding is the tenant's.
    expect(modelCheck.flagsFor).toHaveBeenCalledWith(T3, [SOURCES[0], SOURCES[2]]);
    expect(summary.modelFlags).toEqual([FLAG]);
    expect(summary.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/scribe.*t1-only.*NOT_PUBLISHED/)]));
    expect(modelCheck.notify).toHaveBeenCalledWith(T3, [FLAG]);
  });

  it('a run with nothing to flag reports none and notifies no one', async () => {
    modelCheck.flagsFor.mockResolvedValueOnce([]);
    const summary = await make().resync(T3, { kinds: ['agents'] });
    expect(summary.modelFlags).toEqual([]);
    expect(modelCheck.notify).not.toHaveBeenCalled();
  });

  it('a check that fails never fails the run (the gate still refuses at runtime)', async () => {
    modelCheck.flagsFor.mockRejectedValueOnce(new Error('db down'));
    const summary = await make().resync(T3, { kinds: ['agents'] });
    expect(summary.kinds.agents.failed).toBe(0);
    expect(summary.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/model eligibility/i)]));
  });
});
