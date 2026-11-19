/**
 * TASK-1182 Phase C (C6) — the version cascade EXECUTOR.
 *
 * Reads the trigger tenant's ACTIVE versions, asks the pure planner who moves, and moves each lineage
 * through the ordinary services (`advancePromptPins` / `advanceAgentPins`). Asserted here:
 *  - AC-4 / AC-7: a prompt approval moves agents, then the workflows that follow the moved agents,
 *    in ONE workflow step (AC-C4 coalescing, P-16);
 *  - AC-6 (OD-8): a failed `warn` verdict holds every agent move, and nothing follows a held agent;
 *  - AC-10 / OD-10 / P-19: one tenant only, SYSTEM never, rows of another tenant refused;
 *  - AC-C7 / P-20: one lineage's failure never stops the others, and is reported;
 *  - P-13c: a base that moved is rebuilt ONCE from the new active version;
 *  - P-18: one summary sys-event per job; OD-11: one notification for held / failed moves.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCategory, ResourceType, SysEventType, WorkflowDefinitionStatus } from '@arcaai/domains';
import { VersionCascadeService } from '../version-cascade.service';
import type { VersionCascadeTrigger } from '../IVersionCascadeQueue';

const TENANT = 'tenant-a';
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const T = 'tpl-1';

const cls: Record<string, unknown> = {};
const mockCls = { get: vi.fn((key: string) => cls[key]) };
const mockEvents = { emit: vi.fn() };
const mockAgentRepository = { findAllForTenant: vi.fn(), findOwnActiveBySlug: vi.fn() };
const mockWorkflowRepository = { findActivePublishedByTenant: vi.fn() };
const mockAgents = { advancePromptPins: vi.fn() };
const mockWorkflows = { advanceAgentPins: vi.fn() };
const mockInbox = { createSystem: vi.fn() };
const mockAuthorizer = { canManage: vi.fn() };
const mockAssignments = { findAll: vi.fn() };

function agentRow(slug: string, versionNumber: number, binding: Record<string, unknown> | null, over: Record<string, unknown> = {}) {
  return {
    id: `${slug}-v${versionNumber}`,
    tenantId: TENANT,
    slug,
    versionNumber,
    status: WorkflowDefinitionStatus.PUBLISHED,
    isActive: true,
    instruction: binding ? { promptTemplateId: T, ...binding } : { systemPrompt: 'x' },
    ...over,
  };
}

function workflowRow(
  slug: string,
  refs: Array<{ nodeId: string; slug: string; versionNumber: number; policy: string }>,
  over: Record<string, unknown> = {},
) {
  return {
    id: `${slug}-v2`,
    tenantId: TENANT,
    slug,
    versionNumber: 2,
    status: WorkflowDefinitionStatus.PUBLISHED,
    isActive: true,
    graph: { nodes: [] },
    compiledConfig: {
      stages: [
        {
          nodes: refs.map((ref) => ({
            nodeId: ref.nodeId,
            type: 'core.agent',
            config: { agentRef: { slug: ref.slug, versionNumber: ref.versionNumber, versionPolicy: ref.policy } },
          })),
        },
      ],
    },
    ...over,
  };
}

const prompt = (over: Partial<Extract<VersionCascadeTrigger, { kind: 'prompt-approved' }>> = {}): VersionCascadeTrigger => ({
  kind: 'prompt-approved',
  tenantId: TENANT,
  templateId: T,
  versionNumber: 7,
  triggeredBy: 'approver-1',
  actor: { type: 'user', id: 'approver-1' },
  verdict: null,
  ...over,
});

const activation = (over: Partial<Extract<VersionCascadeTrigger, { kind: 'agent-activated' }>> = {}): VersionCascadeTrigger => ({
  kind: 'agent-activated',
  tenantId: TENANT,
  slug: 'scribe',
  versionNumber: 5,
  activationRevision: 3,
  triggeredBy: 'admin-1',
  actor: { type: 'user', id: 'admin-1' },
  ...over,
});

function makeService(inbox: unknown = mockInbox) {
  return new VersionCascadeService(
    mockAgentRepository as never,
    mockWorkflowRepository as never,
    mockAgents as never,
    mockWorkflows as never,
    mockAuthorizer as never,
    mockEvents as never,
    mockCls as never,
    inbox as never,
    mockAssignments as never,
  );
}

function summaryEvent() {
  const call = mockEvents.emit.mock.calls.find(([, event]) => (event as { data?: { action?: string } }).data?.action === 'versionCascade');
  return call?.[1] as { resourceType: string; resourceId: string; data: Record<string, unknown> } | undefined;
}

beforeEach(() => {
  vi.clearAllMocks();
  cls.tenantId = TENANT;
  cls.user = { id: 'approver-1', roles: [] };
  mockAgentRepository.findAllForTenant.mockResolvedValue([]);
  mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(null);
  mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([]);
  mockAgents.advancePromptPins.mockImplementation(async (id: string) => ({ outcome: 'moved', id: `${id}-next`, versionNumber: 4 }));
  mockWorkflows.advanceAgentPins.mockImplementation(async (id: string) => ({ outcome: 'moved', id: `${id}-next`, versionNumber: 3 }));
  mockInbox.createSystem.mockResolvedValue({ id: 'n-1', created: true });
  mockAuthorizer.canManage.mockResolvedValue(true);
  mockAssignments.findAll.mockResolvedValue([]);
});

describe('prompt approval (AC-4, AC-5, AC-7, P-16)', () => {
  it('moves the latest-approved agents, skips pinned ones, then moves the workflows that follow the moved agents in ONE step', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
      agentRow('b', 8, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
      agentRow('p', 1, { promptVersionNumber: 6 }), // legacy = pinned (OD-6)
      agentRow('a', 2, { promptVersionNumber: 5, promptVersionPolicy: 'latest-approved' }, { isActive: false }), // not active: ignored
    ]);
    mockAgents.advancePromptPins.mockImplementation(async (id: string) =>
      id === 'a-v3' ? { outcome: 'moved', id: 'a-v4', versionNumber: 4 } : { outcome: 'moved', id: 'b-v9', versionNumber: 9 },
    );
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([
      workflowRow('both', [
        { nodeId: 'na', slug: 'a', versionNumber: 3, policy: 'follow-active' },
        { nodeId: 'nb', slug: 'b', versionNumber: 8, policy: 'follow-active' },
      ]),
      workflowRow('pinned', [{ nodeId: 'n', slug: 'a', versionNumber: 3, policy: 'pinned' }]),
    ]);

    const summary = await makeService().run(prompt(), 'job-1');

    expect(mockAgents.advancePromptPins).toHaveBeenCalledTimes(2);
    expect(mockAgents.advancePromptPins).toHaveBeenCalledWith('a-v3', {
      activate: true,
      provenance: {
        key: 'prompt__tenant-a__tpl-1__v7',
        cause: 'prompt-approved',
        templateId: T,
        versionNumber: 7,
        triggeredBy: 'approver-1',
        jobId: 'job-1',
      },
    });
    // AC-C4 — one workflow move covering both agents.
    expect(mockWorkflows.advanceAgentPins).toHaveBeenCalledTimes(1);
    expect(mockWorkflows.advanceAgentPins).toHaveBeenCalledWith('both-v2', {
      provenance: expect.objectContaining({ key: 'prompt__tenant-a__tpl-1__v7', cause: 'prompt-approved' }),
    });
    expect(summary).toMatchObject({ moved: 3, held: 0, failed: [], skippedPinned: 2 });
  });

  it('AC-6 (OD-8): a failed warn verdict HOLDS every agent move, and no workflow follows a held agent', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockResolvedValue({ outcome: 'held', id: 'a-v4', versionNumber: 4 });
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([
      workflowRow('w', [{ nodeId: 'n', slug: 'a', versionNumber: 3, policy: 'follow-active' }]),
    ]);

    const summary = await makeService().run(prompt({ verdict: { mode: 'warn', evaluated: true, passed: false } }), 'job-1');

    expect(mockAgents.advancePromptPins).toHaveBeenCalledWith('a-v3', expect.objectContaining({ activate: false }));
    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ moved: 0, held: 1 });
    // OD-11 — the approver is told, once, with fixed catalogue copy and ids only.
    expect(mockInbox.createSystem).toHaveBeenCalledTimes(1);
    expect(mockInbox.createSystem).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        targetUserId: 'approver-1',
        category: NotificationCategory.VERSION_CASCADE_HELD,
        dedupeKey: 'version-cascade:prompt__tenant-a__tpl-1__v7',
        data: expect.objectContaining({ held: [{ kind: 'agent', slug: 'a', versionNumber: 4 }] }),
      }),
    );
  });

  it('a passing (or absent) verdict activates', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    await makeService().run(prompt({ verdict: { mode: 'warn', evaluated: true, passed: true } }), 'job-1');
    expect(mockAgents.advancePromptPins).toHaveBeenCalledWith('a-v3', expect.objectContaining({ activate: true }));
  });

  it('AC-C7 (P-20): one lineage failing keeps the others moving; the failure is summarised and notified', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow('bad', 1, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
      agentRow('good', 2, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
    ]);
    mockAgents.advancePromptPins.mockImplementation(async (id: string) => {
      // A real refusal: a publish gate finding (review C3: an UNAVAILABLE dependency is transient instead).
      if (id === 'bad-v1') throw Object.assign(new Error('blocked'), { response: { code: 'PROMPT_VERSION_UNPINNED' } });
      return { outcome: 'moved', id: 'good-v3', versionNumber: 3 };
    });

    const summary = await makeService().run(prompt(), 'job-1');

    expect(summary.moved).toBe(1);
    expect(summary.failed).toEqual([{ kind: 'agent', slug: 'bad', codes: ['PROMPT_VERSION_UNPINNED'] }]);
    expect(summaryEvent()).toMatchObject({
      resourceType: ResourceType.PromptTemplate,
      resourceId: T,
      data: { action: 'versionCascade', key: 'prompt__tenant-a__tpl-1__v7', moved: 1, held: 0, failed: 1, skippedPinned: 0 },
    });
    expect(mockInbox.createSystem).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ failed: summary.failed }) }));
  });

  it('P-20: a TRANSIENT error (no refusal payload, e.g. the database) fails the job so the queue retries it', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockRejectedValue(new Error('connection terminated'));
    await expect(makeService().run(prompt(), 'job-1')).rejects.toThrow('connection terminated');
    expect(mockInbox.createSystem).not.toHaveBeenCalled();
  });

  it('a fully successful job notifies nobody', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    await makeService().run(prompt(), 'job-1');
    expect(mockInbox.createSystem).not.toHaveBeenCalled();
    expect(summaryEvent()).toBeDefined();
  });

  it('AC-C3 (P-13c): a base that moved is rebuilt ONCE from the new active version', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins
      .mockResolvedValueOnce({ outcome: 'base-moved' })
      .mockResolvedValueOnce({ outcome: 'moved', id: 'a-v6', versionNumber: 6 });
    mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(agentRow('a', 5, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }));

    const summary = await makeService().run(prompt(), 'job-1');

    expect(mockAgents.advancePromptPins.mock.calls.map((call) => call[0])).toEqual(['a-v3', 'a-v5']);
    expect(summary.moved).toBe(1);
  });

  it('AC-C3: the new active version already names the approved prompt → nothing more to do', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockResolvedValueOnce({ outcome: 'base-moved' });
    mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(agentRow('a', 5, { promptVersionNumber: 7, promptVersionPolicy: 'latest-approved' }));

    const summary = await makeService().run(prompt(), 'job-1');

    expect(mockAgents.advancePromptPins).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ moved: 0, failed: [] });
  });
});

describe('agent activation (AC-7, OD-9)', () => {
  it('moves the workflows that follow the activated version; pinned refs stay', async () => {
    mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(agentRow('scribe', 5, null));
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([
      workflowRow('f', [{ nodeId: 'n', slug: 'scribe', versionNumber: 7, policy: 'follow-active' }]),
      workflowRow('p', [{ nodeId: 'n', slug: 'scribe', versionNumber: 7, policy: 'pinned' }]),
    ]);

    const summary = await makeService().run(activation(), 'job-2');

    expect(mockWorkflows.advanceAgentPins).toHaveBeenCalledTimes(1);
    expect(mockWorkflows.advanceAgentPins).toHaveBeenCalledWith('f-v2', {
      provenance: {
        key: 'agent__tenant-a__scribe__v5__r3',
        cause: 'agent-activated',
        slug: 'scribe',
        versionNumber: 5,
        triggeredBy: 'admin-1',
        jobId: 'job-2',
      },
    });
    expect(summary).toMatchObject({ moved: 1, skippedPinned: 1 });
    expect(summaryEvent()).toMatchObject({ resourceType: ResourceType.Agent, resourceId: 'scribe' });
  });

  it('a stale activation (another version is active by now) moves nothing; the later activation has its own job', async () => {
    mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(agentRow('scribe', 6, null));
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([
      workflowRow('f', [{ nodeId: 'n', slug: 'scribe', versionNumber: 4, policy: 'follow-active' }]),
    ]);

    const summary = await makeService().run(activation(), 'job-2');

    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ moved: 0, stale: true });
  });
});

describe('tenancy (AC-10, OD-10, P-19)', () => {
  it('OD-10: a SYSTEM trigger is a no-op: nothing is read or written', async () => {
    cls.tenantId = SYSTEM;
    const summary = await makeService().run(prompt({ tenantId: SYSTEM }), 'job-3');
    expect(summary).toMatchObject({ moved: 0, skipped: 'system-tenant' });
    expect(mockAgentRepository.findAllForTenant).not.toHaveBeenCalled();
  });

  it('refuses to run when the CLS tenant is not the trigger tenant', async () => {
    cls.tenantId = 'tenant-b';
    await expect(makeService().run(prompt(), 'job-3')).rejects.toThrow(/tenant/i);
    expect(mockAgentRepository.findAllForTenant).not.toHaveBeenCalled();
  });

  it('a row of another tenant in the facts is refused, never moved', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }, { tenantId: 'tenant-b' }),
    ]);
    await expect(makeService().run(prompt(), 'job-3')).rejects.toThrow(/tenant/i);
    expect(mockAgents.advancePromptPins).not.toHaveBeenCalled();
  });

  it('reads only the trigger tenant', async () => {
    await makeService().run(prompt(), 'job-3');
    expect(mockAgentRepository.findAllForTenant).toHaveBeenCalledWith(TENANT);
  });
});

describe('P-17 — loops', () => {
  it('a lineage listed twice by the facts is refused as VERSION_CASCADE_CYCLE and nothing moves', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
      agentRow('a', 4, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
    ]);
    await expect(makeService().run(prompt(), 'job-4')).rejects.toThrow(/VERSION_CASCADE_CYCLE/);
    expect(mockAgents.advancePromptPins).not.toHaveBeenCalled();
  });
});

// ============================================================================================
// Review fixes (2026-11-18): C1, C3, S1 (OD-12), S2, S3, and pinned references
// ============================================================================================

const following = (slug: string, versionNumber: number) => workflowRow(`wf-${slug}`, [{ nodeId: 'n', slug, versionNumber, policy: 'follow-active' }]);

describe('review C1 — a retried prompt job still moves the workflows', () => {
  it('the agent moved on attempt 1 and the workflow step failed; on the retry the active version carries the key → the workflow moves', async () => {
    // Attempt 2: the active version is the one attempt 1 made (binding already at v7, provenance key on it).
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow(
        'a',
        4,
        { promptVersionNumber: 7, promptVersionPolicy: 'latest-approved' },
        { metaData: { versionCascade: { key: 'prompt__tenant-a__tpl-1__v7' } } },
      ),
    ]);
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([following('a', 3)]);

    const summary = await makeService().run(prompt(), 'job-1');

    expect(mockAgents.advancePromptPins).not.toHaveBeenCalled();
    expect(mockWorkflows.advanceAgentPins).toHaveBeenCalledWith('wf-a-v2', expect.anything());
    expect(summary.moved).toBe(1);
  });

  it('an advancePromptPins noop for an ACTIVE version made by this trigger feeds the workflow step', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockResolvedValue({ outcome: 'noop', id: 'a-v4', versionNumber: 4, active: true });
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([following('a', 3)]);

    await makeService().run(prompt(), 'job-1');

    expect(mockWorkflows.advanceAgentPins).toHaveBeenCalledTimes(1);
  });

  it('a noop for a HELD version does not move the workflows; an unrelated version at target without the key does not either', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }),
      agentRow('b', 9, { promptVersionNumber: 7, promptVersionPolicy: 'latest-approved' }),
    ]);
    mockAgents.advancePromptPins.mockResolvedValue({ outcome: 'noop', id: 'a-v4', versionNumber: 4, active: false });
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([following('a', 3), following('b', 8)]);

    await makeService().run(prompt(), 'job-1');

    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
  });
});

describe('review C3 — an UNAVAILABLE dependency is transient (P-20)', () => {
  const unavailable = () =>
    Object.assign(new Error('screen down'), {
      response: { code: 'PROMPT_SCREENING_UNAVAILABLE', findings: [{ code: 'PROMPT_SCREENING_UNAVAILABLE' }] },
      status: 400,
    });

  it('rethrows so the queue retries the job', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockRejectedValue(unavailable());
    await expect(makeService().run(prompt(), 'job-1')).rejects.toThrow('screen down');
  });

  it('a 5xx-class refusal is transient too', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockRejectedValue(Object.assign(new Error('upstream'), { response: { code: 'X' }, status: 503 }));
    await expect(makeService().run(prompt(), 'job-1')).rejects.toThrow('upstream');
  });

  it('on the FINAL attempt it is recorded as failed and notified, so it never vanishes', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockRejectedValue(unavailable());
    const summary = await makeService().run(prompt(), 'job-1', { finalAttempt: true });
    expect(summary.failed).toEqual([{ kind: 'agent', slug: 'a', codes: ['PROMPT_SCREENING_UNAVAILABLE'] }]);
    expect(mockInbox.createSystem).toHaveBeenCalled();
  });
});

describe('review S1 (OD-12) — the cascade moves only what its actor may manage', () => {
  it('re-resolves the actor in the worker, per subject, in the trigger tenant', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([following('a', 3)]);
    await makeService().run(prompt(), 'job-1');
    expect(mockAuthorizer.canManage).toHaveBeenCalledWith({ type: 'user', id: 'approver-1' }, TENANT, 'Agent');
    expect(mockAuthorizer.canManage).toHaveBeenCalledWith({ type: 'user', id: 'approver-1' }, TENANT, 'WorkflowDefinition');
  });

  it('without manage:Agent no agent moves: each is HELD, audited on the summary event and notified', async () => {
    mockAuthorizer.canManage.mockImplementation(async (_actor: unknown, _tenant: string, subject: string) => subject !== 'Agent');
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([following('a', 3)]);

    const summary = await makeService().run(prompt(), 'job-1');

    expect(mockAgents.advancePromptPins).not.toHaveBeenCalled();
    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ moved: 0, held: 1 });
    expect(summaryEvent()?.data).toMatchObject({ held: 1, heldForPermission: [{ kind: 'agent', slug: 'a' }] });
    expect(mockInbox.createSystem).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ held: [{ kind: 'agent', slug: 'a', versionNumber: 3, reason: 'permission' }] }) }),
    );
  });

  it('without manage:WorkflowDefinition the agents move but every following workflow is held', async () => {
    mockAuthorizer.canManage.mockImplementation(async (_actor: unknown, _tenant: string, subject: string) => subject === 'Agent');
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([following('a', 3)]);

    const summary = await makeService().run(prompt(), 'job-1');

    expect(mockAgents.advancePromptPins).toHaveBeenCalledTimes(1);
    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ moved: 1, held: 1 });
    expect(summaryEvent()?.data).toMatchObject({ heldForPermission: [{ kind: 'workflow', slug: 'wf-a' }] });
  });

  it('a trigger with no actor moves nothing (fail closed)', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    const summary = await makeService().run(prompt({ actor: null }), 'job-1');
    expect(mockAgents.advancePromptPins).not.toHaveBeenCalled();
    expect(mockAuthorizer.canManage).not.toHaveBeenCalled();
    expect(summary.held).toBe(1);
  });
});

describe('review S2 — a move that loses the race twice is reported, never silently dropped', () => {
  it('base moved on the first try AND on the rebuild → failed with VERSION_CASCADE_BASE_MOVED', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(agentRow('a', 5, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' }));
    mockAgents.advancePromptPins.mockResolvedValue({ outcome: 'base-moved' });

    const summary = await makeService().run(prompt(), 'job-1');

    expect(summary.failed).toEqual([{ kind: 'agent', slug: 'a', codes: ['VERSION_CASCADE_BASE_MOVED'] }]);
  });
});

describe('review S3 — the notification reaches someone who belongs to the tenant', () => {
  const held = () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([agentRow('a', 3, { promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })]);
    mockAgents.advancePromptPins.mockResolvedValue({ outcome: 'held', id: 'a-v4', versionNumber: 4 });
  };

  it('an actor who is not a member of the tenant (e.g. a super admin) → every TENANT_ADMIN of the tenant is notified instead', async () => {
    held();
    mockInbox.createSystem.mockImplementation(async (input: { targetUserId: string }) => {
      if (input.targetUserId === 'approver-1') throw Object.assign(new Error('not a member'), { status: 404 });
      return { id: `n-${input.targetUserId}`, created: true };
    });
    mockAssignments.findAll.mockResolvedValue([{ userId: 'ta-1' }, { userId: 'ta-2' }, { userId: 'ta-1' }]);

    await makeService().run(prompt({ verdict: { mode: 'warn', evaluated: true, passed: false } }), 'job-1');

    const targets = mockInbox.createSystem.mock.calls.map(([input]) => (input as { targetUserId: string }).targetUserId);
    expect(targets).toEqual(['approver-1', 'ta-1', 'ta-2']);
  });

  it('a service-account trigger (no human) notifies the tenant admins', async () => {
    held();
    mockAssignments.findAll.mockResolvedValue([{ userId: 'ta-1' }]);
    await makeService().run(
      prompt({ triggeredBy: null, actor: { type: 'serviceAccount', id: 'sa-1' }, verdict: { mode: 'warn', evaluated: true, passed: false } }),
      'job-1',
    );
    expect(mockInbox.createSystem.mock.calls.map(([input]) => (input as { targetUserId: string }).targetUserId)).toEqual(['ta-1']);
  });
});

describe('pinned references still never move (after the review fixes)', () => {
  it('prompt trigger: pinned bindings and pinned workflow nodes stay put, on a first run and on a retry', async () => {
    mockAgentRepository.findAllForTenant.mockResolvedValue([
      agentRow('p', 3, { promptVersionNumber: 6, promptVersionPolicy: 'pinned' }),
      agentRow('legacy', 2, { promptVersionNumber: 6 }),
    ]);
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([
      workflowRow('w', [{ nodeId: 'n', slug: 'p', versionNumber: 1, policy: 'pinned' }]),
    ]);

    for (const options of [undefined, { finalAttempt: true }]) {
      const summary = await makeService().run(prompt(), 'job-1', options);
      expect(summary).toMatchObject({ moved: 0, held: 0, failed: [] });
    }
    expect(mockAgents.advancePromptPins).not.toHaveBeenCalled();
    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
  });

  it('activation trigger: a pinned node behind the active version only counts as skipped', async () => {
    mockAgentRepository.findOwnActiveBySlug.mockResolvedValue(agentRow('scribe', 5, null));
    mockWorkflowRepository.findActivePublishedByTenant.mockResolvedValue([
      workflowRow('w', [{ nodeId: 'n', slug: 'scribe', versionNumber: 2, policy: 'pinned' }]),
    ]);
    const summary = await makeService().run(activation(), 'job-2');
    expect(mockWorkflows.advanceAgentPins).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ moved: 0, skippedPinned: 1 });
  });
});
