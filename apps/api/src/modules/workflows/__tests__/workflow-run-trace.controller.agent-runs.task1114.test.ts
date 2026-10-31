/**
 * TASK-1114 OD-6 — the ADMIN TRACE stream admits AGENT runs (`WorkflowRun` kind = AGENT, anchored at
 * `agent-run-<runId>`), so the Studio's Run Inspector can follow an agent run's admin events.
 *
 * Verified first: `IWorkflowRunService.getRun` looks a run up by the interpreter / consultation
 * session keys only, so an agent run was a 404 here. Now a miss there falls back to the agent run
 * read model — in the SAME working tenant, behind the SAME audience check (SUPER_ADMIN or
 * TENANT_ADMIN of that tenant, row-independent and first) and with the SAME one audited open.
 */
import 'reflect-metadata';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ResourceType, SysEventType, WorkflowRunFactory, WorkflowRunStatus } from '@arcaai/domains';
import { AgentRunService } from '../../agent/agent-run.service';
import { FakeWorkflowRunRepository } from '../../agent/__tests__/fake-workflow-run-repository';
import { WorkflowRunTraceController } from '../workflow-run-trace.controller';

const TENANT = '10000000-0000-0000-0000-000000000001';
const OTHER_TENANT = '20000000-0000-0000-0000-000000000002';
const RUN_ID = '01922f6e-7a00-7c3e-9f00-0000000000aa';

let repository: FakeWorkflowRunRepository;

async function seedAgentRun(tenantId = TENANT, over: { isSandbox?: boolean } = {}) {
  const entity = WorkflowRunFactory.CreateAgentRun({
    tenantId,
    runId: RUN_ID,
    agentSlug: 'scribe',
    agentVersionId: 'agent-v3',
    agentVersionNumber: 3,
    startedAt: new Date('2026-10-31T10:00:00.000Z'),
    metaData: { agentTask: 'TEXT_GENERATION' },
  });
  if (over.isSandbox) entity.isSandbox = true;
  await repository.create(entity);
}

function build(overrides: { access?: () => Promise<void>; readTimes?: number } = {}) {
  const agentRuns = new AgentRunService(repository as never);
  const access = { assertCanTrace: vi.fn(overrides.access ?? (async () => undefined)) };
  // Workflow runs only: an agent run is not under the interpreter / consultation session keys.
  const runs = { getRun: vi.fn(async () => Promise.reject(new NotFoundException('WorkflowRun not found'))) };
  const reads: unknown[] = [];
  const stream = {
    streamRun: vi.fn(async (input: { readStatus: () => Promise<unknown> }) => {
      for (let i = 0; i < (overrides.readTimes ?? 1); i++) reads.push(await input.readStatus());
    }),
  };
  const cls = {
    get: vi.fn((key: string) => {
      if (key === 'tenantId') return TENANT;
      if (key === 'user') return { id: 'admin-1' };
      if (key === 'correlationId') return 'corr-1';
      return undefined;
    }),
  };
  const events = { emit: vi.fn() };
  const moduleRef = { get: vi.fn(() => agentRuns) };
  const controller = new WorkflowRunTraceController(runs as never, access as never, stream as never, cls as never, events as never, moduleRef as never);
  return { controller, events, stream, access, moduleRef, reads };
}

const viewed = (events: { emit: ReturnType<typeof vi.fn> }) => events.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceViewed);

beforeEach(() => {
  repository = new FakeWorkflowRunRepository();
});

describe('admin trace of an AGENT run', () => {
  it('streams it on the ADMIN plane and reads its status from the agent run row', async () => {
    await seedAgentRun();
    const { controller, stream, reads } = build();
    await controller.streamTrace(RUN_ID, {} as never);
    expect(stream.streamRun).toHaveBeenCalledWith(expect.objectContaining({ runId: RUN_ID, plane: 'admin', protocol: '2' }));
    expect(reads[0]).toMatchObject({ runId: RUN_ID, status: WorkflowRunStatus.RUNNING, startedAt: '2026-10-31T10:00:00.000Z', endedAt: null });
  });

  it('audits the open ONCE, identifiers only, naming it an agent run', async () => {
    await seedAgentRun(TENANT, { isSandbox: true });
    const { controller, events } = build({ readTimes: 3 });
    await controller.streamTrace(RUN_ID, {} as never);
    const calls = viewed(events);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toMatchObject({
      resourceType: ResourceType.WorkflowRun,
      resourceId: RUN_ID,
      tenantId: TENANT,
      responsibleEntityId: 'admin-1',
      forceAuditLog: true,
      data: { action: 'workflowRunTraceOpened', runId: RUN_ID, kind: 'AGENT', agentSlug: 'scribe', agentVersionNumber: 3, isSandbox: true },
    });
    expect(Object.keys((calls[0][1] as { data: object }).data).sort()).toEqual(['action', 'agentSlug', 'agentVersionNumber', 'isSandbox', 'kind', 'runId']);
  });

  it('the same audience: a refused caller (403) is refused before any run is looked up, and nothing is audited', async () => {
    await seedAgentRun();
    const { controller, events, moduleRef, stream } = build({ access: async () => Promise.reject(new ForbiddenException()) });
    await expect(controller.streamTrace(RUN_ID, {} as never)).rejects.toBeInstanceOf(ForbiddenException);
    expect(stream.streamRun).not.toHaveBeenCalled();
    expect(moduleRef.get).not.toHaveBeenCalled();
    expect(viewed(events)).toHaveLength(0);
  });

  it('another tenant`s agent run is the house 404, unaudited', async () => {
    await seedAgentRun(OTHER_TENANT);
    const { controller, events } = build();
    await expect(controller.streamTrace(RUN_ID, {} as never)).rejects.toBeInstanceOf(NotFoundException);
    expect(viewed(events)).toHaveLength(0);
  });

  it('an unknown run is still the 404 the workflow lookup raised', async () => {
    const { controller, events } = build();
    await expect(controller.streamTrace(RUN_ID, {} as never)).rejects.toThrow('WorkflowRun not found');
    expect(viewed(events)).toHaveLength(0);
  });
});
