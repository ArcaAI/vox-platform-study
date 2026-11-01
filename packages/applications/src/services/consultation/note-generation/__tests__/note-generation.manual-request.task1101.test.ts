/**
 * TASK-1101 T11a (AC-11) — a note requested explicitly in MANUAL mode is recorded as such:
 * `metadata.summaryRequest = { trigger: 'MANUAL_REQUEST', jobId, requestedAt }` on the consultation,
 * with the job id the caller is handed. The seam trigger stays `SUMMARY_REGENERATE`, and neither an
 * auto-mode request nor a stop-driven generation records anything.
 */
import { describe, expect, it, vi } from 'vitest';

import { EncounterRefinalizeService } from '../../workflow-dispatch/encounter-refinalize.service';
import { NoteGenerationService } from '../note-generation.service';
import { GenerationTrigger } from '../types';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';

const TENANT = 'tenant-1101';
const CID = 'c-manual-request';

function world(mode: 'manual' | 'auto_on_stop', outcome: Awaited<ReturnType<EncounterRefinalizeService['onExplicitRequest']>>) {
  const coordinator = { onExplicitRequest: vi.fn().mockResolvedValue(outcome) };
  const moduleRef = {
    get: vi.fn((token: unknown) => {
      if (token === EncounterRefinalizeService) return coordinator;
      throw new Error('not wired');
    }),
  };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const summaryTrigger = summaryTriggerStub(mode);
  const service = new NoteGenerationService(
    { findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, patientId: 'p', departmentId: null, metadata: null })) } as never,
    harnessGateway as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(), set: vi.fn(), run: vi.fn() } as never,
    undefined, // configResolver
    moduleRef as never,
    undefined, // lifecycleGate
    { eval: vi.fn(async () => 1) } as never,
    undefined, // contextItemRepository
    undefined, // guardrailNotices
    undefined, // secretsService
    summaryTrigger,
  );
  return { service, coordinator, harnessGateway, summaryTrigger };
}

const request = { consultationId: CID, tenantId: TENANT, userId: 'doctor-1' };

describe('TASK-1101 T11a — MANUAL_REQUEST is recorded on an explicit request in manual mode', () => {
  it('a fresh harness-doc start: records MANUAL_REQUEST with the returned job id; the seam trigger is SUMMARY_REGENERATE', async () => {
    const { service, summaryTrigger, coordinator } = world('manual', { kind: 'not-refinalize', reason: 'first' });
    const decision = await service.generate(GenerationTrigger.SUMMARY_REGENERATE, request);

    expect(decision.generator).toBe('harness');
    const jobId = (decision as { harnessJobId: string }).harnessJobId;
    expect(summaryTrigger.recordManualRequest).toHaveBeenCalledWith(CID, { jobId });
    expect(coordinator.onExplicitRequest).toHaveBeenCalled();
  });

  it('a released governed run (jobId-less): records the caller’s watched job id', async () => {
    const { service, summaryTrigger } = world('manual', { kind: 'coalesced', lane: 'governed', jobId: null });
    const decision = await service.generate(GenerationTrigger.SUMMARY_REGENERATE, request);
    expect(summaryTrigger.recordManualRequest).toHaveBeenCalledWith(CID, { jobId: (decision as { harnessJobId: string }).harnessJobId });
  });

  it('auto_on_stop: nothing is recorded', async () => {
    const { service, summaryTrigger } = world('auto_on_stop', { kind: 'not-refinalize', reason: 'first' });
    await service.generate(GenerationTrigger.SUMMARY_REGENERATE, request);
    expect(summaryTrigger.recordManualRequest).not.toHaveBeenCalled();
  });

  it('a stop-driven generation (TRANSCRIPTION_CREATED) records nothing', async () => {
    const { service, summaryTrigger } = world('manual', { kind: 'not-refinalize', reason: 'first' });
    await service.generate(GenerationTrigger.TRANSCRIPTION_CREATED, request);
    expect(summaryTrigger.recordManualRequest).not.toHaveBeenCalled();
  });
});
