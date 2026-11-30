/**
 * TASK-1184 W11b (F-E14-3b) — closing STREAMING rows whose session ended while the database was
 * unreachable (lab E-14: 82 rows left PROCESSING after a Postgres node loss; the teardown close is
 * best-effort and nothing retried it). The BUG-042 pass is the durable deferred close; these tests
 * pin the three gaps that kept it from closing such rows reliably:
 *
 *  1. STT still holding a session it has CLOSED (or REJECTED) is an ended session, not a live one.
 *  2. The candidate query is paginated: a full first page of genuinely live long consultations must
 *     not hide a stranded row behind it forever.
 *  3. The sweep runs on ONE replica per tick (Redis `SET NX EX`), so N gateway pods do not each poll
 *     STT for every candidate and race each other's writes.
 *
 * And the tenant posture: every close is written under the ROW's own tenant.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SttJobReaperService } from '../stt-job-reaper.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
function streamRow(overrides: Record<string, any> = {}): any {
  const r: any = {
    id: 'job-s1',
    tenantId: 'tenant-1',
    jobType: 'STREAMING',
    status: 'PROCESSING',
    streamSessionId: 'sess-1',
    createdBy: 'u-1',
    createdAt: new Date('2026-11-26T12:48:22Z'),
    ...overrides,
  };
  r.fail = vi.fn((message: string, code?: string) => {
    r.status = 'FAILED';
    r.errorMessage = message;
    r.errorCode = code;
  });
  return r;
}

function fakeCls() {
  let store = new Map<string, unknown>();
  return {
    run: vi.fn(async (cb: () => Promise<void>) => {
      const outer = store;
      store = new Map();
      try {
        return await cb();
      } finally {
        store = outer;
      }
    }),
    set: vi.fn((k: string, v: unknown) => store.set(k, v)),
    get: vi.fn((k: string) => store.get(k)),
  };
}

describe('SttJobReaperService — stranded STREAMING rows after a data-tier outage (F-E14-3)', () => {
  let repository: any;
  let sessions: { getSessionStatus: ReturnType<typeof vi.fn> };
  let eventEmitter: { emit: ReturnType<typeof vi.fn> };
  let cls: ReturnType<typeof fakeCls>;
  let redis: { eval: ReturnType<typeof vi.fn> };
  let service: SttJobReaperService;

  beforeEach(() => {
    repository = { findStaleProcessingJobs: vi.fn().mockResolvedValue([]), findStaleStreamingJobs: vi.fn().mockResolvedValue([]), update: vi.fn() };
    sessions = { getSessionStatus: vi.fn().mockResolvedValue(null) };
    eventEmitter = { emit: vi.fn() };
    cls = fakeCls();
    redis = { eval: vi.fn().mockResolvedValue('OK') };
    service = new SttJobReaperService(
      repository,
      eventEmitter as any,
      cls as any,
      { getValueWithDefault: vi.fn((_k: string, d: unknown) => d) } as any,
      { addCronJob: vi.fn(), getCronJob: vi.fn(), deleteCronJob: vi.fn() } as any,
      sessions as any,
      redis as any,
    );
  });

  it.each(['closed', 'rejected'])('closes a row whose session STT reports as %s (ended, not live)', async (status) => {
    const job = streamRow();
    repository.findStaleStreamingJobs.mockResolvedValue([job]);
    sessions.getSessionStatus.mockResolvedValue({ sessionId: 'sess-1', status });

    const result = await service.sweepStreamingOnce();

    expect(job.fail).toHaveBeenCalledWith(expect.any(String), 'STT_SESSION_GONE');
    expect(repository.update).toHaveBeenCalledWith('job-s1', job);
    expect(result).toMatchObject({ eligible: 1, reaped: 1, live: 0 });
  });

  it.each(['active', 'finalizing'])('leaves a session STT reports as %s alone', async (status) => {
    const job = streamRow();
    repository.findStaleStreamingJobs.mockResolvedValue([job]);
    sessions.getSessionStatus.mockResolvedValue({ sessionId: 'sess-1', status });

    const result = await service.sweepStreamingOnce();

    expect(job.fail).not.toHaveBeenCalled();
    expect(result.live).toBe(1);
  });

  it('pages past a full page of live sessions to reach a stranded row behind them', async () => {
    const livePage = Array.from({ length: 100 }, (_, i) =>
      streamRow({ id: `live-${String(i).padStart(3, '0')}`, streamSessionId: `live-${i}`, createdAt: new Date(Date.UTC(2026, 10, 26, 10, 0, i)) }),
    );
    const stranded = streamRow({ id: 'stranded', streamSessionId: 'gone', createdAt: new Date(Date.UTC(2026, 10, 26, 12, 48, 22)) });
    repository.findStaleStreamingJobs.mockResolvedValueOnce(livePage).mockResolvedValueOnce([stranded]);
    sessions.getSessionStatus.mockImplementation(async (sessionId: string) => (sessionId === 'gone' ? null : { sessionId, status: 'active' }));

    const result = await service.sweepStreamingOnce();

    expect(repository.findStaleStreamingJobs).toHaveBeenCalledTimes(2);
    const [cutoff1, limit1, after1] = repository.findStaleStreamingJobs.mock.calls[0];
    const [cutoff2, limit2, after2] = repository.findStaleStreamingJobs.mock.calls[1];
    expect(after1).toBeUndefined();
    expect(cutoff2).toBe(cutoff1);
    expect(limit2).toBe(limit1);
    expect(after2).toEqual({ createdAt: livePage[99].createdAt, id: livePage[99].id });
    expect(stranded.fail).toHaveBeenCalledWith(expect.any(String), 'STT_SESSION_GONE');
    expect(result).toMatchObject({ eligible: 101, reaped: 1, live: 100 });
  });

  it('writes each close under the row’s own tenant (no cross-tenant attribution)', async () => {
    const a = streamRow({ id: 'a', tenantId: 'tenant-A', streamSessionId: 'sa', createdBy: 'owner-A' });
    const b = streamRow({ id: 'b', tenantId: 'tenant-B', streamSessionId: 'sb', createdBy: 'owner-B' });
    repository.findStaleStreamingJobs.mockResolvedValue([a, b]);
    const tenantAtWrite: Record<string, unknown> = {};
    repository.update.mockImplementation(async (id: string) => {
      tenantAtWrite[id] = cls.get('tenantId');
    });

    await service.sweepStreamingOnce();

    expect(sessions.getSessionStatus).toHaveBeenCalledWith('sa', 'tenant-A');
    expect(sessions.getSessionStatus).toHaveBeenCalledWith('sb', 'tenant-B');
    expect(tenantAtWrite).toEqual({ a: 'tenant-A', b: 'tenant-B' });
  });

  describe('one replica per tick', () => {
    it('takes a SET NX EX lock and runs both passes when it wins', async () => {
      repository.findStaleStreamingJobs.mockResolvedValue([streamRow()]);

      await service.handleScheduledSweep();

      expect(redis.eval).toHaveBeenCalledTimes(1);
      const [script, numKeys, key, , ttl] = redis.eval.mock.calls[0];
      expect(script).toMatch(/'SET', KEYS\[1\], ARGV\[1\], 'NX', 'EX', ARGV\[2\]/);
      expect(numKeys).toBe(1);
      expect(key).toBe('stt-job-reaper:lock');
      expect(ttl).toBeGreaterThan(0);
      expect(repository.findStaleProcessingJobs).toHaveBeenCalled();
      expect(repository.update).toHaveBeenCalledTimes(1);
    });

    it('does nothing on a replica that loses the lock', async () => {
      redis.eval.mockResolvedValue(null);
      repository.findStaleStreamingJobs.mockResolvedValue([streamRow()]);

      await service.handleScheduledSweep();

      expect(repository.findStaleProcessingJobs).not.toHaveBeenCalled();
      expect(repository.findStaleStreamingJobs).not.toHaveBeenCalled();
      expect(sessions.getSessionStatus).not.toHaveBeenCalled();
    });

    it('still sweeps when the lock store is unreachable (every write is conditional; overlap is waste, not harm)', async () => {
      redis.eval.mockRejectedValue(new Error('Connection is closed.'));

      await service.handleScheduledSweep();

      expect(repository.findStaleProcessingJobs).toHaveBeenCalled();
    });
  });
});
