/**
 * TASK-1184 W5 — the gateway starts `BatchTranscriptionWorkflow` idempotently: workflow id = job
 * id, and a second start of the same job is a no-op, never a second transcription.
 *
 * The server half (that these id policies make a repeated start return the SAME run) is proven
 * against a real Temporal test server in
 * `apps/stt/tests/unit/transcription/temporal/test_task1184_batch_workflow.py::TestIdempotentStart`.
 */
import { WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { describe, expect, it, vi } from 'vitest';
import { STT_BATCH_WORKFLOW_TYPE, SttBatchTemporalClient, type BatchWorkflowClient } from '../stt-batch-temporal.client';

function fakeWorkflowClient() {
  const running = new Set<string>();
  const starts: Array<{ type: string; options: Record<string, unknown> }> = [];
  const cancels: string[] = [];
  const client: BatchWorkflowClient = {
    start: vi.fn(async (type: string, options: Record<string, unknown>) => {
      starts.push({ type, options });
      const id = options.workflowId as string;
      // The server's answer to a duplicate id when the conflict policy is not USE_EXISTING.
      if (running.has(id) && options.workflowIdConflictPolicy !== 'USE_EXISTING') {
        throw new WorkflowExecutionAlreadyStartedError('already started', id, type);
      }
      running.add(id);
      return {};
    }),
    getHandle: vi.fn((id: string) => ({ cancel: vi.fn(async () => void cancels.push(id)) })),
  };
  return { client, starts, cancels };
}

const job = { jobId: '0199-job', tenantId: 't-1', pool: 'a6000', requestId: 'req-1', traceparent: '00-abc-def-01' };

describe('SttBatchTemporalClient', () => {
  it('starts the workflow by name on the pool queue, with workflow id = job id', async () => {
    const { client, starts } = fakeWorkflowClient();
    const temporal = new SttBatchTemporalClient(async () => client);

    await temporal.startBatchWorkflow(job);

    expect(starts).toHaveLength(1);
    expect(starts[0].type).toBe(STT_BATCH_WORKFLOW_TYPE);
    expect(starts[0].options).toMatchObject({
      workflowId: '0199-job',
      taskQueue: 'stt-batch-a6000',
      workflowIdConflictPolicy: 'USE_EXISTING',
      workflowIdReusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY',
    });
  });

  it('sends a claim-check payload: identifiers only, snake_case for the Python dataclass', async () => {
    const { client, starts } = fakeWorkflowClient();
    await new SttBatchTemporalClient(async () => client).startBatchWorkflow(job);

    expect(starts[0].options.args).toEqual([{ job_id: '0199-job', tenant_id: 't-1', pool: 'a6000', request_id: 'req-1', traceparent: '00-abc-def-01' }]);
  });

  it('a second start of the same job is idempotent', async () => {
    const { client, starts } = fakeWorkflowClient();
    const temporal = new SttBatchTemporalClient(async () => client);

    await temporal.startBatchWorkflow(job);
    await expect(temporal.startBatchWorkflow(job)).resolves.toBeDefined();

    expect(starts).toHaveLength(2);
    expect(new Set(starts.map((s) => s.options.workflowId))).toEqual(new Set(['0199-job']));
  });

  it('an already-started error (a closed run the reuse policy refuses) is success, not a failure', async () => {
    const client: BatchWorkflowClient = {
      start: vi.fn(async () => {
        throw new WorkflowExecutionAlreadyStartedError('already started', '0199-job', STT_BATCH_WORKFLOW_TYPE);
      }),
      getHandle: vi.fn(),
    };
    await expect(new SttBatchTemporalClient(async () => client).startBatchWorkflow(job)).resolves.toEqual({ alreadyStarted: true });
  });

  it('a transport error propagates, so the admission pass keeps the job held', async () => {
    const client: BatchWorkflowClient = { start: vi.fn(async () => Promise.reject(new Error('UNAVAILABLE'))), getHandle: vi.fn() };
    await expect(new SttBatchTemporalClient(async () => client).startBatchWorkflow(job)).rejects.toThrow('UNAVAILABLE');
  });

  it('connects once and reuses the connection', async () => {
    const { client } = fakeWorkflowClient();
    const connect = vi.fn(async () => client);
    const temporal = new SttBatchTemporalClient(connect);

    await temporal.startBatchWorkflow(job);
    await temporal.startBatchWorkflow({ ...job, jobId: 'other' });

    expect(connect).toHaveBeenCalledTimes(1);
  });

  it('a failed connect is retried on the next call, not cached', async () => {
    const { client } = fakeWorkflowClient();
    const connect = vi.fn().mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue(client);
    const temporal = new SttBatchTemporalClient(connect);

    await expect(temporal.startBatchWorkflow(job)).rejects.toThrow('ECONNREFUSED');
    await expect(temporal.startBatchWorkflow(job)).resolves.toBeDefined();
  });

  it('cancels a job by its workflow id', async () => {
    const { client, cancels } = fakeWorkflowClient();
    await new SttBatchTemporalClient(async () => client).cancelBatchWorkflow('0199-job');
    expect(cancels).toEqual(['0199-job']);
  });
});
