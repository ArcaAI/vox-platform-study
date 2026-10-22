/**
 * TASK-1092 X7 — a streaming transcription job ended FAILED (STT_SESSION_GONE) on a clean, metered stop.
 *
 * Two DELETEs run per session (the control-path FINALIZE teardown and the lifecycle/gateway one): STT
 * answers the first with 200 + the usage summary and the other with 204. The 204 branch failed the row
 * unconditionally; whichever write landed last won, so a job the 200 branch completed (or was about to)
 * ended FAILED. The row below behaves like the repository: a completed job is not flipped, and the
 * order of the two requests is both ways.
 */
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { StreamingSessionService } from '../streamingSession.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
function build() {
  const row = { status: 'PROCESSING' as string, errorCode: null as string | null };
  const jobs = {
    // The completion is slower than the fail used to be: it only lands after a macrotask.
    completeStreamSessionJob: vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      row.status = 'COMPLETED';
      return { jobId: 'job-1', resolvedSpec: null, servedBy: null, alreadyCompleted: false };
    }),
    failStreamSessionJob: vi.fn(async () => {
      if (row.status === 'COMPLETED') return { jobId: 'job-1', alreadyCompleted: true };
      row.status = 'FAILED';
      row.errorCode = 'STT_SESSION_GONE';
      return { jobId: 'job-1', alreadyCompleted: false };
    }),
  };
  const httpService = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
  const service = new StreamingSessionService(
    httpService as any,
    { config: { STT_URL: 'http://stt.internal:9000' } } as any,
    { recordUsage: vi.fn() } as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    jobs as any,
  );
  return { row, jobs, httpService, service };
}

const SUMMARY = { session_id: 'sess-1', tenant_id: 'tenant-1', audio_seconds: 1, session_seconds: 2, engine: 'whisper_cpp' };

describe('TASK-1092 X7 — concurrent double DELETE of one streaming session', () => {
  it('the 200 and the 204 racing leave the job COMPLETED, whichever request is issued first', async () => {
    for (const order of ['200-first', '204-first'] as const) {
      const { row, httpService, service } = build();
      const responses = order === '200-first' ? [{ status: 200, data: SUMMARY }, { status: 204 }] : [{ status: 204 }, { status: 200, data: SUMMARY }];
      httpService.delete.mockImplementationOnce(() => of(responses[0])).mockImplementationOnce(() => of(responses[1]));

      await Promise.all([service.removeSession('sess-1'), service.removeSession('sess-1')]);

      expect(row.status, order).toBe('COMPLETED');
      expect(row.errorCode, order).toBeNull();
    }
  });

  it('a lone 204 leaves a still-open job untouched (the reaper owns a session nobody summarised)', async () => {
    const { row, jobs, httpService, service } = build();
    httpService.delete.mockReturnValue(of({ status: 204, data: undefined }));

    await service.removeSession('sess-1');

    expect(jobs.failStreamSessionJob).not.toHaveBeenCalled();
    expect(row.status).toBe('PROCESSING');
  });
});
