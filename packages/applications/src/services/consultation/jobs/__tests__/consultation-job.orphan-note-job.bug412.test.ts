/**
 * BUG-412 — the job registry must never report a note job RUNNING that nothing will finish.
 *
 * Reproduced: `GET consultations/jobs/:jobId` answered `RUNNING`, progress 10, for good, while the
 * consultation's processing said FAILED — the note path had failed after the job was registered,
 * and no lifecycle change was left to settle the job. A SUMMARY job read in that state is settled
 * FAILED with the consultation's reason. A failure that predates the job, or a request still
 * waiting for its session final (BUG-412 OD-1), is not that: the job is left alone.
 */
import { describe, expect, it, vi } from 'vitest';

import { ConsultationJobService } from '../consultation-job.service';
import { pendingNoteRequestKey } from '../../workflow-dispatch/encounter-refinalize';

const CID = '01a18ffb-bc2c-788b-b6a6-9576126e5173';
const JOB = 'harness-doc-fc941fc5';
const CREATED = new Date('2026-10-31T10:00:00.000Z');

function build(opts: { job: Record<string, unknown>; consultation: Record<string, unknown> | null; pending?: boolean; watched?: boolean }) {
  const store = new Map<string, string>([[`consultation_job:${JOB}`, JSON.stringify(opts.job)]]);
  if (opts.pending) store.set(pendingNoteRequestKey(CID), JSON.stringify({ jobId: 'other' }));
  const cache = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => void store.set(key, value)),
    publish: vi.fn().mockResolvedValue(undefined),
    // SISMEMBER on the note-job watch: 1 when watched (the default — a job no run carries).
    eval: vi.fn(async (script: string) => (script.includes('SISMEMBER') ? (opts.watched === false ? 0 : 1) : null)),
    del: vi.fn().mockResolvedValue(undefined),
  };
  const consultations = { findByIdOrNull: vi.fn(async () => opts.consultation) };
  const service = new ConsultationJobService(
    { add: vi.fn(), getJob: vi.fn() } as never,
    cache as never,
    { subscribeToChannel: vi.fn() } as never,
    undefined,
    consultations as never,
  );
  return { service, cache, consultations };
}

const runningJob = {
  jobId: JOB,
  type: 'SUMMARY',
  status: 'RUNNING',
  progress: 10,
  consultationId: CID,
  tenantId: 't-1',
  userId: 'u-1',
  createdAt: CREATED.toISOString(),
};

describe('BUG-412 — a note job nothing will finish', () => {
  it('RUNNING job, consultation FAILED after the job was registered ⇒ the read settles it FAILED with that reason', async () => {
    const h = build({
      job: runningJob,
      consultation: { id: CID, processing: 'FAILED', processingReason: 'NOTE_REFINALIZE_FAILED', processingUpdatedAt: new Date(CREATED.getTime() + 5_000) },
    });

    const status = await h.service.getJobStatus(JOB);

    expect(status).toMatchObject({ status: 'FAILED', error: 'NOTE_REFINALIZE_FAILED' });
    expect(h.cache.publish).toHaveBeenCalledWith(`consultation_job_updates:${JOB}`, expect.stringContaining('"FAILED"'));
    expect(JSON.parse((await h.cache.get(`consultation_job:${JOB}`))!).status).toBe('FAILED');
  });

  it('a job a harness run carries (not in the note-job watch) completes itself ⇒ never settled here', async () => {
    const h = build({
      job: runningJob,
      consultation: { id: CID, processing: 'FAILED', processingReason: 'ATTACHMENT_FAILED', processingUpdatedAt: new Date(CREATED.getTime() + 5_000) },
      watched: false,
    });

    expect(await h.service.getJobStatus(JOB)).toMatchObject({ status: 'RUNNING' });
  });

  it('a FAILED that predates the job is an earlier note path, not this one ⇒ left RUNNING', async () => {
    const h = build({
      job: runningJob,
      consultation: { id: CID, processing: 'FAILED', processingReason: 'SAFETY_CHECK_UNAVAILABLE', processingUpdatedAt: new Date(CREATED.getTime() - 60_000) },
    });

    expect(await h.service.getJobStatus(JOB)).toMatchObject({ status: 'RUNNING' });
  });

  it('a request still waiting for its session final is not orphaned ⇒ left RUNNING', async () => {
    const h = build({
      job: runningJob,
      consultation: { id: CID, processing: 'FAILED', processingReason: 'X', processingUpdatedAt: new Date(CREATED.getTime() + 5_000) },
      pending: true,
    });

    expect(await h.service.getJobStatus(JOB)).toMatchObject({ status: 'RUNNING' });
  });

  it('consultation still working, a terminal job, or a non-note job ⇒ untouched (and no consultation read for the last two)', async () => {
    const working = build({ job: runningJob, consultation: { id: CID, processing: 'SUMMARIZING', processingUpdatedAt: new Date() } });
    expect(await working.service.getJobStatus(JOB)).toMatchObject({ status: 'RUNNING' });

    const done = build({ job: { ...runningJob, status: 'COMPLETED' }, consultation: { id: CID, processing: 'FAILED', processingUpdatedAt: new Date() } });
    expect(await done.service.getJobStatus(JOB)).toMatchObject({ status: 'COMPLETED' });
    expect(done.consultations.findByIdOrNull).not.toHaveBeenCalled();

    const pre = build({ job: { ...runningJob, type: 'PRE_SUMMARY' }, consultation: { id: CID, processing: 'FAILED', processingUpdatedAt: new Date() } });
    expect(await pre.service.getJobStatus(JOB)).toMatchObject({ status: 'RUNNING' });
    expect(pre.consultations.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('a consultation read that fails never breaks the job read', async () => {
    const h = build({ job: runningJob, consultation: null });
    h.consultations.findByIdOrNull.mockRejectedValueOnce(new Error('db down'));

    expect(await h.service.getJobStatus(JOB)).toMatchObject({ status: 'RUNNING' });
  });
});
