/**
 * TASK-1184 W5 — the gateway's one Temporal surface: start and cancel `BatchTranscriptionWorkflow`.
 *
 * Idempotent by construction. Workflow id = job id, and:
 * - `workflowIdConflictPolicy: USE_EXISTING`: a start while the job's workflow runs returns that
 *   run (a re-dispatch, two gateway pods releasing the same job) instead of failing or starting a
 *   second transcription.
 * - `workflowIdReusePolicy: ALLOW_DUPLICATE_FAILED_ONLY`: a job may be started again only if its
 *   last run FAILED, was cancelled or timed out, i.e. the retry route (`retryAndDispatch`). A
 *   completed job is never re-run; that start answers `WorkflowExecutionAlreadyStartedError`,
 *   treated here as success.
 *
 * CLAIM-CHECK: the workflow input is identifiers only (`BatchTranscriptionInput` in
 * `apps/stt/src/stt/transcription/temporal/models.py`). The worker pulls everything else from
 * `GET /internal/stt/jobs/:id/dispatch` when it runs.
 *
 * Connection: `TEMPORAL_ADDRESS` / `TEMPORAL_NAMESPACE`, the bootstrap transport address the
 * harness already reads (rule 09: a transport address is the only sanctioned env default). It is
 * opened lazily, on the first start. A failed connect is not cached, so the next release pass
 * retries it.
 *
 * NOT here: a payload codec. The input carries no PHI, and STT's codec passes plaintext through on
 * decode. Encrypting the start input needs the gateway to reach Vault Transit (ticket report).
 */
import { Inject, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import type { BatchWorkflowStarter, StartBatchWorkflowInput } from './stt-batch-admission.service';

export const STT_BATCH_WORKFLOW_TYPE = 'BatchTranscriptionWorkflow';
export const STT_BATCH_TASK_QUEUE_PREFIX = 'stt-batch-';
export const STT_BATCH_TEMPORAL_CONNECT = Symbol('STT_BATCH_TEMPORAL_CONNECT');

/** The slice of `WorkflowClient` this service uses (a test seam). */
export interface BatchWorkflowClient {
  start(workflowType: string, options: Record<string, unknown>): Promise<unknown>;
  getHandle(workflowId: string): { cancel(): Promise<unknown> };
}

export type BatchWorkflowClientFactory = () => Promise<BatchWorkflowClient & { close?: () => Promise<void> }>;

/** The wire shape of the Python dataclass `BatchTranscriptionInput`. */
interface BatchTranscriptionInputWire {
  job_id: string;
  tenant_id: string;
  pool: string;
  request_id?: string;
  traceparent?: string;
  tracestate?: string;
}

export function taskQueueForPool(pool: string): string {
  return `${STT_BATCH_TASK_QUEUE_PREFIX}${pool}`;
}

async function connectFromEnv(): Promise<BatchWorkflowClient & { close: () => Promise<void> }> {
  const connection = await Connection.connect({ address: process.env.TEMPORAL_ADDRESS || 'localhost:7233' });
  const client = new Client({ connection, namespace: process.env.TEMPORAL_NAMESPACE || 'default' });
  return {
    start: (type, options) => client.workflow.start(type, options as never),
    getHandle: (id) => client.workflow.getHandle(id),
    close: () => connection.close(),
  };
}

@Injectable()
export class SttBatchTemporalClient implements BatchWorkflowStarter, OnModuleDestroy {
  private readonly logger = new Logger(SttBatchTemporalClient.name);
  private client: Promise<BatchWorkflowClient & { close?: () => Promise<void> }> | null = null;

  constructor(@Optional() @Inject(STT_BATCH_TEMPORAL_CONNECT) private readonly connect: BatchWorkflowClientFactory = connectFromEnv) {}

  async startBatchWorkflow(input: StartBatchWorkflowInput): Promise<{ alreadyStarted: boolean }> {
    const workflow = await this.workflowClient();
    const payload: BatchTranscriptionInputWire = {
      job_id: input.jobId,
      tenant_id: input.tenantId,
      pool: input.pool,
      ...(input.requestId ? { request_id: input.requestId } : {}),
      ...(input.traceparent ? { traceparent: input.traceparent } : {}),
      ...(input.tracestate ? { tracestate: input.tracestate } : {}),
    };
    try {
      await workflow.start(STT_BATCH_WORKFLOW_TYPE, {
        workflowId: input.jobId,
        taskQueue: taskQueueForPool(input.pool),
        args: [payload],
        workflowIdConflictPolicy: 'USE_EXISTING',
        workflowIdReusePolicy: 'ALLOW_DUPLICATE_FAILED_ONLY',
      });
      return { alreadyStarted: false };
    } catch (error) {
      if (error instanceof WorkflowExecutionAlreadyStartedError) {
        this.logger.log({ message: 'Batch workflow already started for this job (idempotent start)', jobId: input.jobId });
        return { alreadyStarted: true };
      }
      throw error;
    }
  }

  async cancelBatchWorkflow(jobId: string): Promise<void> {
    const workflow = await this.workflowClient();
    await workflow.getHandle(jobId).cancel();
  }

  async onModuleDestroy(): Promise<void> {
    const pending = this.client;
    this.client = null;
    if (!pending) return;
    try {
      await (await pending).close?.();
    } catch {
      // swallow-ok: a connection that never opened has nothing to close.
    }
  }

  private workflowClient(): Promise<BatchWorkflowClient> {
    if (!this.client) {
      this.client = this.connect().catch((error: unknown) => {
        this.client = null;
        throw error;
      });
    }
    return this.client;
  }
}
