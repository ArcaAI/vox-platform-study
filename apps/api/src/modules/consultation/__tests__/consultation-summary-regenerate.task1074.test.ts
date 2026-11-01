/**
 * TASK-1074 — `POST :id/summary/async` on a note waiting for review: the regenerate supersedes the
 * parked run, and the job it returns must not read PENDING / 0 for the whole regeneration. When the
 * seam says no run carries the job (`decision.progress`), the route reports that step right after
 * registering the job. A section regenerate forwards its `sectionKeys` to the seam.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationController } from '../consultation.controller';

const TENANT = '50000000-0000-0000-0000-000000000001';
const DOCTOR = '01a14aa4-189e-7c38-a940-b5094f075b17';

function build(decision: Record<string, unknown>) {
  const calls: string[] = [];
  const noteGenerationService = { generate: vi.fn(async () => decision) };
  const consultationJobService = {
    registerHarnessNoteJob: vi.fn(async () => void calls.push('register')),
    notifyProgress: vi.fn(async () => void calls.push('progress')),
    runIdempotent: vi.fn(async (_scope: unknown, _input: unknown, create: () => Promise<unknown>) => ({ value: await create(), replayed: false })),
  };
  const values: Record<string, unknown> = { tenantId: TENANT, user: { id: DOCTOR } };
  const controller = Object.create(ConsultationController.prototype) as ConsultationController;
  Object.assign(controller, {
    noteGenerationService,
    // TASK-1101 OD-4: a started (or non-manual) consultation passes the gate.
    summaryTrigger: { assertRequestable: vi.fn(async () => undefined) },
    consultationJobService,
    cls: { get: vi.fn((key: string) => values[key]) },
    logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
    verifyConsultationOwnership: vi.fn(async () => ({ doctorId: DOCTOR, patientId: 'p' })),
  });
  return { controller, noteGenerationService, consultationJobService, calls };
}

describe('summary/async — a regenerate no run carries reports progress', () => {
  it('registers the job, then reports the seam’s step on it', async () => {
    const w = build({ generator: 'harness', harnessJobId: 'harness-doc-1', progress: { percent: 10, currentStep: 'Regenerating the note' } });

    const response = await w.controller.generateSummaryAsync('c-1', {} as never);

    expect(response).toMatchObject({ jobId: 'harness-doc-1', status: 'pending' });
    expect(w.consultationJobService.notifyProgress).toHaveBeenCalledWith('harness-doc-1', 10, 'Regenerating the note');
    expect(w.calls).toEqual(['register', 'progress']);
  });

  it('a job its run carries is left to that run', async () => {
    const w = build({ generator: 'harness', harnessJobId: 'harness-doc-2' });
    await w.controller.generateSummaryAsync('c-1', {} as never);
    expect(w.consultationJobService.notifyProgress).not.toHaveBeenCalled();
  });

  it('forwards sectionKeys to the seam', async () => {
    const w = build({ generator: 'harness', harnessJobId: 'harness-doc-3' });
    await w.controller.generateSummaryAsync('c-1', { sectionKeys: ['assessment', 'plan'] } as never);
    expect(w.noteGenerationService.generate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sectionKeys: ['assessment', 'plan'] }),
    );
  });
});
