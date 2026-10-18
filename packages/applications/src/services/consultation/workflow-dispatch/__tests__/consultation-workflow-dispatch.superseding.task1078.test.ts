/**
 * TASK-1078 (owner-approved) — a governed regenerate must be able to produce a different note.
 * `supersedeGoverningRun` (regenerate / re-finalise of a governed consultation) starts its fresh
 * interpreter run with `superseding: true`, which the harness turns into a temperature floor on the
 * note-plan calls. A first run (`startWorkflowRun` without it) sends no such key.
 */
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { describe, expect, it, vi } from 'vitest';
import { HarnessGatewayService } from '../../harness/harness-gateway.service';
import { ConsultationWorkflowDispatchService } from '../consultation-workflow-dispatch.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CONSULTATION = 'c-1';
const configRef = { store: 's3', bucket: 'harness-claim-check', key: 'k', size: 1, sha256: 'a'.repeat(64), content_type: 'application/json' };

const definition = {
  id: 'wd-1',
  slug: 'arcaai-consultation-v1',
  versionNumber: 3,
  name: 'ArcaAI Consultation',
  paletteKey: 'core',
  compiledConfig: { formatVersion: 1, stages: [], checksum: 'abc' },
};

const GOVERNED = {
  id: CONSULTATION,
  tenantId: TENANT,
  doctorId: 'doc-1',
  version: 4,
  metadata: {
    governingEngine: {
      engine: 'tenant-workflow',
      workflowRunId: 'run-old',
      workflowDefinitionSlug: definition.slug,
      decidedAt: '2026-10-01T00:00:00.000Z',
    },
  },
};

function dispatchService() {
  let row: Record<string, unknown> = structuredClone(GOVERNED);
  const harnessGateway = { startWorkflowRun: vi.fn().mockResolvedValue({ status: 'RUNNING' }), terminateWorkflowRun: vi.fn().mockResolvedValue({}) };
  const svc = new ConsultationWorkflowDispatchService(
    { resolve: vi.fn() } as never,
    { findPublishedBySlug: vi.fn().mockResolvedValue(definition), findById: vi.fn().mockResolvedValue(definition) } as never,
    {
      findById: vi.fn(async () => structuredClone(row)),
      update: vi.fn().mockResolvedValue({}),
      updateWithVersion: vi.fn(async (_id: string, entity: Record<string, unknown>, expected: number) => {
        if (expected !== row.version)
          throw new OptimisticConcurrencyException('Consultation', CONSULTATION, {
            expectedVersion: expected,
            currentVersion: row.version as number,
          });
        row = { ...structuredClone(entity), version: (row.version as number) + 1 };
        return row;
      }),
    } as never,
    {
      recordRunStarted: vi.fn().mockResolvedValue({}),
      getRun: vi.fn().mockResolvedValue({ runId: 'run-old', workflowVersionId: definition.id }),
      recordRunFinished: vi.fn().mockResolvedValue({}),
      recordRunSuperseded: vi.fn().mockResolvedValue({}),
    } as never,
    harnessGateway as never,
    { putFile: vi.fn().mockResolvedValue(undefined) } as never,
  );
  return { svc, harnessGateway };
}

function gateway() {
  const http = { axiosRef: { post: vi.fn().mockResolvedValue({ data: { runId: 'run-1', status: 'started' } }), get: vi.fn() } };
  const config = { get: vi.fn().mockReturnValue('http://harness:8866') };
  const secrets = { getSecretOptional: vi.fn().mockResolvedValue('tok') };
  return { http, service: new HarnessGatewayService(http as never, config as never, secrets as never) };
}

const base = { runId: 'run-1', sessionId: 'workflow-interpreter-run-1', workflowVersionId: 'def-1', tenantId: 't-1', configRef };

describe('TASK-1078 — a superseding governed run varies its sampling', () => {
  it('supersedeGoverningRun starts the fresh run with superseding: true (regenerate trigger)', async () => {
    const { svc, harnessGateway } = dispatchService();
    const result = await svc.supersedeGoverningRun({ consultationId: CONSULTATION, tenantId: TENANT, triggerId: 'refinalize:item-1:v2:job-1' });
    expect(result.superseded).toBe(true);
    expect(harnessGateway.startWorkflowRun.mock.calls[0][0].superseding).toBe(true);
  });

  it('the gateway sends superseding on the start body only when set', async () => {
    const { http, service } = gateway();
    await service.startWorkflowRun({ ...base, superseding: true });
    await service.startWorkflowRun(base);
    expect(http.axiosRef.post.mock.calls[0][1].superseding).toBe(true);
    expect(http.axiosRef.post.mock.calls[1][1]).not.toHaveProperty('superseding');
  });
});
