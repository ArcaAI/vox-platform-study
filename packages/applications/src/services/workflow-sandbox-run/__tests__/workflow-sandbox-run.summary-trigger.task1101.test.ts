/**
 * TASK-1101 W1 review (finding 2) — a studio/sandbox run must never wait for a manual note request.
 *
 * A sandbox consultation was created with no `metadata.summaryTrigger` stamp, so it resolved LIVE
 * through department → tenant → SYSTEM — `manual` by default (OD-1) — and the live handoff held the
 * studio run up to its 2 h ceiling waiting for a "Generate summary" nobody can send. The sandbox
 * consultation is stamped `auto_on_stop` when it is created (orchestrator decision: stamp at the
 * creation site, no resolver exemption). The stamp's source is `code-default` — the frozen
 * `SummaryTriggerSource` vocabulary — and `metadata.sandbox` already records the provenance.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowSandboxRunService } from '../workflow-sandbox-run.service';
import { readSummaryTriggerStamp } from '../../consultation/summary-trigger/summary-trigger';

const cls = { get: vi.fn(), set: vi.fn() };
const events = { emit: vi.fn() };
const definitions = { getCompiledConfigForSandboxRun: vi.fn() };
const fixtures = { findById: vi.fn() };
const harness = { startWorkflowRun: vi.fn() };
const runs = { recordRunStarted: vi.fn() };
const s3 = { putFile: vi.fn() };
const media = { findByIdOrNull: vi.fn() };
const jobs = { findAll: vi.fn(), update: vi.fn() };
const consultations = { findByIdOrNull: vi.fn(), create: vi.fn() };

function build() {
  return new WorkflowSandboxRunService(
    definitions as never,
    fixtures as never,
    harness as never,
    runs as never,
    events as never,
    cls as never,
    s3 as never,
    media as never,
    jobs as never,
    consultations as never,
  );
}

const startCall = () => harness.startWorkflowRun.mock.calls[0]?.[0] as Record<string, any>;

beforeEach(() => {
  vi.clearAllMocks();
  cls.get.mockImplementation((key: string) =>
    key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'admin-1', roles: ['TENANT_ADMIN'] } : undefined,
  );
  definitions.getCompiledConfigForSandboxRun.mockResolvedValue({
    compiledConfig: { formatVersion: 1, stages: [], gates: [] },
    workflowVersionId: 'def-1',
    workflowSlug: 'scribe',
    workflowVersionNumber: 2,
    definitionName: 'Scribe',
  });
  harness.startWorkflowRun.mockResolvedValue({ status: 'started' });
  s3.putFile.mockResolvedValue(undefined);
  media.findByIdOrNull.mockImplementation(async (id: string) =>
    id === 'm-pdf'
      ? { id, tenantId: 'tenant-1', mimeType: 'application/pdf', name: 'labs.pdf', size: 2048, uri: 's3://secret' }
      : id === 'm-jpg'
        ? { id, tenantId: 'tenant-1', mimeType: 'IMAGE/JPG', name: 'x.jpg', size: 10, uri: 's3://secret' }
        : id === 'm-zip'
          ? { id, tenantId: 'tenant-1', mimeType: 'application/zip', name: 'x.zip', size: 10, uri: 's3://secret' }
          : id === 'm-foreign'
            ? { id, tenantId: 'tenant-2', mimeType: 'application/pdf', name: 'x.pdf', size: 10, uri: 's3://secret' }
            : null,
  );
  jobs.findAll.mockResolvedValue([
    {
      id: 'job-1',
      tenantId: 'tenant-1',
      streamSessionId: 'stt-1',
      jobType: 'STREAMING',
      status: 'PROCESSING',
      createdBy: 'admin-1',
      consultationId: null,
    },
  ]);
  jobs.update.mockImplementation(async (_id: string, e: unknown) => e);
  consultations.create.mockImplementation(async (e: { id: string }) => e);
});


describe('sandbox consultation — summary trigger stamp', () => {
  it('a new sandbox consultation is stamped auto_on_stop at creation (never resolved live to manual)', async () => {
    await build().startRun('def-1', { recording: { sttSessionId: 'stt-1' } });

    expect(consultations.create).toHaveBeenCalledTimes(1);
    const created = consultations.create.mock.calls[0]?.[0] as { metadata: Record<string, unknown> };
    expect(readSummaryTriggerStamp(created.metadata)).toEqual({ mode: 'auto_on_stop', source: 'code-default' });
    expect((created.metadata.summaryTrigger as { resolvedAt?: unknown }).resolvedAt).toEqual(expect.any(String));
    // the sandbox marker is kept
    expect(created.metadata.sandbox).toMatchObject({ workflowDefinitionId: 'def-1', sttSessionId: 'stt-1' });
  });
});
