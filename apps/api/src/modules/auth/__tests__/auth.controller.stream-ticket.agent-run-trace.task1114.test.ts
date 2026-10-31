/**
 * TASK-1114 — `workflow_run_trace:<runId>` mints for an AGENT run too.
 *
 * The admin trace (`WorkflowRunTraceController`) admits `kind = AGENT` runs since TASK-1114, but the
 * mint only looked the run up through `IWorkflowRunService.getRun`, whose session keys never match an
 * agent run — so the console's ticketed SSE for an agent run was a 404. The mint now falls back to
 * `AgentRunService.findTraceableRun` on that miss, after the same audience check, in the same tenant.
 */
import 'reflect-metadata';
import { DataNotFoundException } from '@arcaai/exceptions';
import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AgentRunService } from '../../agent/agent-run.service';
import { AuthController } from '../auth.controller';

const TENANT = 'tenant-1';

function build(opts: { findTraceableRun?: ReturnType<typeof vi.fn>; moduleRef?: unknown }) {
  const cls = { get: (key: string) => ({ user: { id: 'admin-1', tenantId: TENANT } } as Record<string, unknown>)[key] ?? null };
  const issueTicket = vi.fn(async (input: { scope: string }) => ({ ticket: 'tkt', expiresAt: 1, scope: input.scope }));
  const getRun = vi.fn().mockRejectedValue(new DataNotFoundException('WorkflowRun', 'agent-run-1'));
  const findTraceableRun = opts.findTraceableRun ?? vi.fn().mockResolvedValue({ runId: 'agent-run-1', slug: 'medical-ner' });
  const get = vi.fn((token: unknown) => {
    if (token !== AgentRunService) throw new Error('unknown provider');
    return { findTraceableRun };
  });
  const moduleRef = opts.moduleRef === undefined ? { get } : opts.moduleRef;
  const controller = new AuthController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    cls as never,
    { issueTicket, consumeTicket: vi.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { findById: vi.fn() } as never,
    { lookupBinding: vi.fn() } as never,
    { getRun } as never,
    { getJob: vi.fn() } as never,
    { buildAbility: vi.fn() } as never,
    { assertCanTrace: vi.fn(async () => undefined) } as never,
    undefined,
    moduleRef as never,
  );
  return { controller, issueTicket, findTraceableRun };
}

describe('POST /auth/stream-ticket — workflow_run_trace:<runId> for an agent run', () => {
  it('mints when the run is an agent run of the working tenant', async () => {
    const { controller, issueTicket, findTraceableRun } = build({});
    const issued = await controller.issueStreamTicket({ scope: 'workflow_run_trace:agent-run-1' });
    expect(findTraceableRun).toHaveBeenCalledWith(TENANT, 'agent-run-1');
    expect(issueTicket).toHaveBeenCalledWith(expect.objectContaining({ scope: 'workflow_run_trace:agent-run-1', tenantId: TENANT }));
    expect(issued.scope).toBe('workflow_run_trace:agent-run-1');
  });

  it('stays 404 when neither a workflow run nor an agent run of this tenant has the id', async () => {
    const { controller, issueTicket } = build({ findTraceableRun: vi.fn().mockResolvedValue(null) });
    await expect(controller.issueStreamTicket({ scope: 'workflow_run_trace:agent-run-1' })).rejects.toBeInstanceOf(NotFoundException);
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('stays 404 when no agent module is wired', async () => {
    const { controller, issueTicket } = build({ moduleRef: null });
    await expect(controller.issueStreamTicket({ scope: 'workflow_run_trace:agent-run-1' })).rejects.toBeInstanceOf(NotFoundException);
    expect(issueTicket).not.toHaveBeenCalled();
  });
});
