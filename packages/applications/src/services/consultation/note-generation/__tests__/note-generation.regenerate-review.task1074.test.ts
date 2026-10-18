/**
 * TASK-1074 — the job `summary/async` hands back for a regenerate that no run carries (a governing
 * run's finalize is jobId-less; a request that joins a note being written) used to sit at PENDING,
 * progress 0, until the note landed — or forever, when nothing landed. The seam now says what such
 * a job is doing (`progress`), the request forwards `sectionKeys`, and the watched job settles
 * on the lifecycle change that returns the regenerated note to review.
 */
import { describe, expect, it, vi } from 'vitest';

import type { LifecycleChangedPayload } from '../../events/consultation.events';
import { ConsultationJobService, IConsultationJobService } from '../../jobs/consultation-job.service';
import { EncounterRefinalizeService } from '../../workflow-dispatch/encounter-refinalize.service';
import { NOTE_JOB_PROGRESS, NoteGenerationService } from '../note-generation.service';
import { GenerationTrigger } from '../types';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CID = '01a14d9e-458a-71ae-9404-d70823dbb96c';

function redisDouble() {
  const store = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    sets,
    eval: vi.fn(async (script: string, _n: number, key: string, member?: string) => {
      if (script.includes('SADD')) {
        const set = sets.get(key) ?? new Set<string>();
        set.add(String(member));
        sets.set(key, set);
        return 1;
      }
      if (script.includes('SMEMBERS')) {
        const members = [...(sets.get(key) ?? [])];
        sets.delete(key);
        return members;
      }
      return null;
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => void store.set(key, value)),
    publish: vi.fn(async () => 1),
  };
}

function world(outcome: Awaited<ReturnType<EncounterRefinalizeService['onExplicitRequest']>>) {
  const redis = redisDouble();
  const jobs = new ConsultationJobService({} as never, redis as never, {} as never);
  const coordinator = { onExplicitRequest: vi.fn().mockResolvedValue(outcome) };
  const moduleRef = {
    get: vi.fn((token: unknown) => {
      if (token === EncounterRefinalizeService) return coordinator;
      if (token === IConsultationJobService) return jobs;
      throw new Error('not wired');
    }),
  };
  const service = new NoteGenerationService(
    { findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, patientId: 'p', metadata: null })) } as never,
    { start: vi.fn().mockResolvedValue({ status: 'started' }) } as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(), set: vi.fn(), run: vi.fn() } as never,
    undefined,
    moduleRef as never,
    undefined,
    redis as never,
  );
  return { service, coordinator, jobs };
}

function lifecycle(processing: string, processingReason?: string): LifecycleChangedPayload {
  return {
    consultationId: CID,
    tenantId: TENANT,
    timestamp: 't',
    event: {
      type: 'processing_changed',
      consultationId: CID,
      status: 'STOPPED',
      processing,
      ...(processingReason ? { processingReason } : {}),
      encounterSeq: 1,
      version: 9,
      at: 't',
      seq: 3,
    } as unknown as LifecycleChangedPayload['event'],
  };
}

const request = { consultationId: CID, tenantId: TENANT, userId: 'doctor-1' };

describe('summary/async regenerate — the job it returns moves and settles', () => {
  it('forwards sectionKeys to the re-finalisation coordinator', async () => {
    const w = world({ kind: 'started', lane: 'governed', jobId: 'run-regen' });
    await w.service.generate(GenerationTrigger.SUMMARY_REGENERATE, { ...request, sectionKeys: ['assessment'] });
    expect(w.coordinator.onExplicitRequest).toHaveBeenCalledWith(expect.objectContaining({ sectionKeys: ['assessment'] }));
  });

  it('a governed supersede says it is regenerating; a joined request says it is waiting on the note in progress', async () => {
    const started = await world({ kind: 'started', lane: 'governed', jobId: 'run-regen' }).service.generate(
      GenerationTrigger.SUMMARY_REGENERATE,
      request,
    );
    expect(started).toMatchObject({
      generator: 'harness',
      progress: { percent: NOTE_JOB_PROGRESS.percent, currentStep: NOTE_JOB_PROGRESS.regenerating },
    });

    const joined = await world({ kind: 'coalesced', lane: 'governed', jobId: null }).service.generate(GenerationTrigger.SUMMARY_REGENERATE, request);
    expect(joined).toMatchObject({ generator: 'harness', progress: { percent: NOTE_JOB_PROGRESS.percent, currentStep: NOTE_JOB_PROGRESS.joined } });
  });

  it('a harness-doc run carries its own job (and reports its own progress): no step from the seam', async () => {
    const decision = await world({ kind: 'started', lane: 'harness-doc', jobId: 'harness-doc-regen' }).service.generate(
      GenerationTrigger.SUMMARY_REGENERATE,
      request,
    );
    expect(decision).toEqual({ generator: 'harness', harnessJobId: 'harness-doc-regen' });
  });

  it('end to end: registered → RUNNING with the step → COMPLETED when the regenerated note is back in review', async () => {
    const w = world({ kind: 'started', lane: 'governed', jobId: 'run-regen' });
    const decision = await w.service.generate(GenerationTrigger.SUMMARY_REGENERATE, request);
    if (decision.generator !== 'harness') throw new Error('expected harness');
    // What `POST :id/summary/async` does with the decision.
    await w.jobs.registerHarnessNoteJob(decision.harnessJobId, CID, TENANT, 'doctor-1');
    await w.jobs.notifyProgress(decision.harnessJobId, decision.progress!.percent, decision.progress!.currentStep);
    expect(await w.jobs.getJobStatus(decision.harnessJobId)).toMatchObject({ status: 'RUNNING', currentStep: NOTE_JOB_PROGRESS.regenerating });

    await w.service.onLifecycleChanged(lifecycle('SUMMARIZING'));
    expect((await w.jobs.getJobStatus(decision.harnessJobId))?.status).toBe('RUNNING');

    await w.service.onLifecycleChanged(lifecycle('AWAITING_REVIEW', 'NOTE_COVERAGE_GAPS:2'));
    expect(await w.jobs.getJobStatus(decision.harnessJobId)).toMatchObject({ status: 'COMPLETED', progress: 100 });
  });
});
