/**
 * TASK-1094 R2-D — a Workflow Studio sandbox run attaches the run-completion watcher.
 *
 * Until now only the workflows-plane controller and the consultation dispatcher attached it, so a
 * sandbox run that FAILED (node.failed + run.failed on its stream) kept `status = RUNNING`,
 * `endedAt = null` and `firstErrorCode = null` on the `WorkflowRun` row until somebody polled the
 * sandbox status route — the Studio reads the trace stream, never that route, so the "Recent test
 * runs" list stayed RUNNING for good.
 */
import { describe, it, expect, vi } from 'vitest';
import { WorkflowSandboxRunService } from '../workflow-sandbox-run.service';

const compiled = {
  compiledConfig: { formatVersion: 1, stages: [{ stageIndex: 0, nodes: [{ nodeId: 'n1', type: 'noop', activity: 'interpreter.noop', config: {} }] }], gates: [] },
  workflowVersionId: 'def-1',
  workflowSlug: 'slug',
  workflowVersionNumber: 1,
  definitionName: 'Def',
};

function build(startWorkflowRun: ReturnType<typeof vi.fn>, withWatcher = true) {
  const runs = { recordRunStarted: vi.fn().mockResolvedValue(undefined), recordRunFinished: vi.fn().mockResolvedValue(undefined) };
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? 'tenant-1' : undefined)), set: vi.fn() };
  const watcher = { watch: vi.fn().mockReturnValue(true) };
  const service = new WorkflowSandboxRunService(
    { getCompiledConfigForSandboxRun: vi.fn().mockResolvedValue(compiled) } as never,
    { findById: vi.fn() } as never,
    { startWorkflowRun } as never,
    runs as never,
    { emit: vi.fn() } as never,
    cls as never,
    { putFile: vi.fn().mockResolvedValue(undefined) } as never,
    undefined,
    undefined,
    undefined,
    withWatcher ? (watcher as never) : undefined,
  );
  return { service, watcher, runs };
}

describe('startRun attaches the completion watcher', () => {
  it('watches the new run in the caller tenant once the harness accepted it', async () => {
    const { service, watcher } = build(vi.fn().mockResolvedValue({ status: 'RUNNING' }));
    const res = await service.startRun('def-1', {});
    expect(watcher.watch).toHaveBeenCalledTimes(1);
    expect(watcher.watch).toHaveBeenCalledWith('tenant-1', res.runId);
  });

  it('does not watch a run the harness refused to start', async () => {
    const { service, watcher } = build(vi.fn().mockRejectedValue(new Error('down')));
    await expect(service.startRun('def-1', {})).rejects.toThrow('down');
    expect(watcher.watch).not.toHaveBeenCalled();
  });

  it('still starts when no watcher is wired (unit fixtures, no Redis)', async () => {
    const { service } = build(vi.fn().mockResolvedValue({ status: 'RUNNING' }), false);
    await expect(service.startRun('def-1', {})).resolves.toBeDefined();
  });
});
