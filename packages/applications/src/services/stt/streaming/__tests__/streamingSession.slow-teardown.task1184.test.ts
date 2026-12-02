/**
 * TASK-1184 W12 (F-E14-8, lab E-14 r3 2026-11-27) — a streaming job row left PROCESSING after a slow teardown.
 *
 * Ten sessions' STT teardown waited ~61 s on a tail flush. The gateway's DELETE gave up at its literal
 * 30 s, so STT handed the teardown summary to the abandoned request. `SessionRemovalRetryService`
 * retried; STT found the summary already claimed and answered 204; `removeSession` logged "no usage
 * summary" and, by design (TASK-1092 X7), did not close the row. The rows stayed PROCESSING until the
 * 60-min reaper.
 *
 * Pinned here:
 *  1. The DELETE budget comes from `stt.streaming.teardownTimeoutMs`, re-read per call, and its default
 *     sits above the measured ~61 s.
 *  2. A gateway RETRY (after a failed attempt) that ends with no summary closes the row — COMPLETED via
 *     the idempotent `completeStreamSessionJob`, engine unknown — and the gap is warned and counted.
 *  3. The FIRST attempt's 204 still leaves the row alone (the X7 loser of two concurrent DELETEs).
 */
import { Logger } from '@nestjs/common';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT,
  STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY,
} from '../../../settings-registry/descriptors/stt-streaming-teardown.descriptors';
import { StreamingSessionService, sttStreamJobClosedWithoutSummaryTotal } from '../streamingSession.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const config = { config: { STT_URL: 'http://stt.internal:9000' } } as any;

const SUMMARY = {
  session_id: 'sess-1',
  tenant_id: 'tenant-1',
  consultation_id: 'consult-1',
  user_id: 'doctor-1',
  pipeline_id: 'pipeline-9',
  closed_at: '2026-11-27T03:51:15',
  audio_seconds: 42.5,
  session_seconds: 90,
  engine: 'whisper_cpp',
  deployment: 'SELF_HOSTED',
  language_mode: 'ml-en',
};

const closedTotal = async (labels?: Record<string, string>): Promise<number> => {
  const data = await sttStreamJobClosedWithoutSummaryTotal.get();
  return data.values
    .filter((v: any) => !labels || Object.entries(labels).every(([k, val]) => v.labels?.[k] === val))
    .reduce((sum: number, v: any) => sum + v.value, 0);
};

function build(opts: { appSettings?: any; completeResult?: any } = {}) {
  const httpService = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
  const jobs = {
    completeStreamSessionJob: vi.fn().mockResolvedValue(
      opts.completeResult ?? { jobId: 'job-1', resolvedSpec: null, servedBy: null, alreadyCompleted: false, captureGroupId: null, micId: null },
    ),
    failStreamSessionJob: vi.fn().mockResolvedValue({ jobId: 'job-1', alreadyCompleted: false }),
  };
  const ledger = { recordUsage: vi.fn().mockResolvedValue({ outboxIds: [], events: 0 }) };
  const service = new StreamingSessionService(
    httpService as any,
    config,
    ledger as any,
    undefined,
    undefined,
    undefined,
    opts.appSettings,
    undefined,
    jobs as any,
  );
  return { httpService, jobs, ledger, service };
}

describe('TASK-1184 W12 F-E14-8 — the teardown DELETE budget is configuration', () => {
  it('takes the budget from stt.streaming.teardownTimeoutMs, re-read on every call', async () => {
    const appSettings = { getValueWithDefault: vi.fn().mockReturnValueOnce(45_000).mockReturnValueOnce(200_000) };
    const { httpService, service } = build({ appSettings });
    httpService.delete.mockReturnValue(of({ status: 200, data: SUMMARY }));

    await service.removeSession('sess-1', false, 'tenant-1');
    await service.removeSession('sess-1', false, 'tenant-1');

    expect(appSettings.getValueWithDefault).toHaveBeenCalledWith(STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY, STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT);
    expect(httpService.delete.mock.calls[0][1]).toMatchObject({ timeout: 45_000 });
    expect(httpService.delete.mock.calls[1][1]).toMatchObject({ timeout: 200_000 });
  });

  it('defaults above the ~61 s teardown measured in E-14 r3 when no settings service is wired', async () => {
    const { httpService, service } = build();
    httpService.delete.mockReturnValue(of({ status: 200, data: SUMMARY }));

    await service.removeSession('sess-1');

    const timeout = httpService.delete.mock.calls[0][1].timeout;
    expect(timeout).toBe(STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT);
    expect(timeout).not.toBe(30_000);
    expect(timeout).toBeGreaterThan(61_000);
  });
});

describe('TASK-1184 W12 F-E14-8 — a retried removal that ends with no summary closes the row', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('a retry answered 204 completes the still-open row with the engine unknown, warns and counts it', async () => {
    const { httpService, jobs, ledger, service } = build();
    httpService.delete.mockReturnValue(of({ status: 204, data: undefined }));
    const before = await closedTotal({ outcome: 'closed' });

    await service.removeSession('sess-1', true, 'tenant-1', { retryAfterFailure: true });

    expect(jobs.completeStreamSessionJob).toHaveBeenCalledWith('sess-1', { engine: null });
    expect(jobs.failStreamSessionJob).not.toHaveBeenCalled();
    // No summary, so nothing is billed: an invented duration is worse than none (OD-2).
    expect(ledger.recordUsage).not.toHaveBeenCalled();
    expect(await closedTotal({ outcome: 'closed' })).toBe(before + 1);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-1', message: expect.stringMatching(/retried/i) }));
  });

  it('a row another path already closed is left as it is, and counted as such', async () => {
    const { httpService, jobs, service } = build({
      completeResult: { jobId: 'job-1', resolvedSpec: null, servedBy: null, alreadyCompleted: true, captureGroupId: null, micId: null },
    });
    httpService.delete.mockReturnValue(of({ status: 204, data: undefined }));
    const before = await closedTotal({ outcome: 'already_closed' });

    await service.removeSession('sess-1', false, 'tenant-1', { retryAfterFailure: true });

    expect(jobs.completeStreamSessionJob).toHaveBeenCalledTimes(1);
    expect(await closedTotal({ outcome: 'already_closed' })).toBe(before + 1);
  });

  it('a failing row write never fails the teardown (the retry service would re-run a teardown that succeeded)', async () => {
    const { httpService, jobs, service } = build();
    jobs.completeStreamSessionJob.mockRejectedValue(new Error('db down'));
    httpService.delete.mockReturnValue(of({ status: 204, data: undefined }));

    await expect(service.removeSession('sess-1', false, 'tenant-1', { retryAfterFailure: true })).resolves.toBeUndefined();
  });

  it('a retry that DOES get the summary takes the ordinary metered path', async () => {
    const { httpService, jobs, ledger, service } = build();
    httpService.delete.mockReturnValue(of({ status: 200, data: SUMMARY }));
    const before = await closedTotal();

    await service.removeSession('sess-1', false, 'tenant-1', { retryAfterFailure: true });

    expect(jobs.completeStreamSessionJob).toHaveBeenCalledWith('sess-1', { engine: 'whisper_cpp' });
    expect(ledger.recordUsage).toHaveBeenCalledTimes(1);
    expect(await closedTotal()).toBe(before);
  });

  it('the FIRST attempt answered 204 still leaves the row alone (TASK-1092 X7: the loser of two concurrent DELETEs)', async () => {
    const { httpService, jobs, service } = build();
    httpService.delete.mockReturnValue(of({ status: 204, data: undefined }));
    const before = await closedTotal();

    await service.removeSession('sess-1', false, 'tenant-1');

    expect(jobs.completeStreamSessionJob).not.toHaveBeenCalled();
    expect(jobs.failStreamSessionJob).not.toHaveBeenCalled();
    expect(await closedTotal()).toBe(before);
  });
});
