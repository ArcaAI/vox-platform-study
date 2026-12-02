/**
 * BUG-412 — a Generate (`POST :id/summary/async`) sent after Stop but before the STT session final
 * was "coalesced into the stop", which never generates when the tenant workflow governs (or
 * auto-summary is off): the request was lost and its job stayed RUNNING forever.
 *
 * Owner decision OD-1 (2026-10-31), "wait, bounded":
 *  - the request is recorded as pending and runs EXACTLY ONCE when the session final arrives;
 *  - past `consultation.noteRequest.finalTranscriptWaitSeconds` it runs on the live segments (the
 *    note writer then reports coverage `unchecked`, TASK-1092 N3) — it never hangs;
 *  - a request that cannot run settles its job FAILED by name, never leaves it RUNNING.
 */
import { describe, expect, it, vi } from 'vitest';

import { EncounterRefinalizeService } from '../encounter-refinalize.service';
import { pendingNoteRequestKey } from '../encounter-refinalize';
import { keyHashSlot } from '../../../baseServices/redis/connection/redis-slot';
import { CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY } from '../../../settings-registry/descriptors/consultation-note-request.descriptors';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CID = '01a18ffb-bc2c-788b-b6a6-9576126e5173';
const FT = '01a18ffc-0000-7000-8000-000000000001';
const GOVERNED_META = {
  governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-bren-consultation' },
};

type Row = Record<string, unknown> & { metadata: Record<string, unknown> | null };

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    // The repro: an earlier run failed (SAFETY_CHECK_UNAVAILABLE) — nothing is running any more.
    processing: 'FAILED',
    processingReason: 'SAFETY_CHECK_UNAVAILABLE',
    currentEncounterSeq: 1,
    segmentSeqHead: 12,
    doctorId: 'doctor-1',
    departmentId: null,
    patientId: 'patient-1',
    metadata: GOVERNED_META,
    ...overrides,
  };
}

function transcript(version: number, segmentCount: number) {
  return {
    id: FT,
    consultationId: CID,
    tenantId: TENANT,
    type: 'FULL_TRANSCRIPT',
    currentVersionNumber: version,
    content: 'the final transcript',
    metaData: { segmentCount },
  };
}

/** A Redis fake that understands the strings, sorted sets and Lua shapes the service sends. */
function fakeRedis() {
  const store = new Map<string, string>();
  const zsets = new Map<string, Map<string, number>>();
  const sets = new Map<string, Set<string>>();
  const zset = (key: string) => {
    if (!zsets.has(key)) zsets.set(key, new Map());
    return zsets.get(key)!;
  };
  const redis = {
    store,
    zsets,
    eval: vi.fn(async (script: string, _n: number, ...args: (string | number)[]) => {
      if (script.includes('ZADD')) {
        const [key, dueKey, jobsKey, value, , score, member, jobId] = args.map(String);
        sets.set(jobsKey, new Set([...(sets.get(jobsKey) ?? []), jobId]));
        if (store.has(key)) return 0;
        store.set(key, value);
        zset(dueKey).set(member, Number(score));
        return 1;
      }
      if (script.includes('ZRANGEBYSCORE')) {
        const [dueKey, max] = args.map(String);
        return [...zset(dueKey).entries()].filter(([, s]) => s <= Number(max)).map(([m]) => m);
      }
      if (script.includes('ZREM')) {
        const [key, dueKey, jobsKey, member] = args.map(String);
        const value = store.get(key) ?? null;
        const joined = [...(sets.get(jobsKey) ?? [])];
        store.delete(key);
        sets.delete(jobsKey);
        zset(dueKey).delete(member);
        return [value, joined];
      }
      const [key, value] = args.map(String);
      if (script.includes("'NX'") && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    del: vi.fn(async (key: string) => void store.delete(key)),
  };
  return redis;
}

function build(opts: { consultation: Row; item: ReturnType<typeof transcript> | null; redis?: ReturnType<typeof fakeRedis> | null; waitSeconds?: unknown }) {
  let item = opts.item;
  const consultation = opts.consultation;
  const redis = opts.redis === null ? undefined : (opts.redis ?? fakeRedis());
  const contextItems = {
    findByIdOrNull: vi.fn(async (id: string) => (item && id === item.id ? item : null)),
    findFullTranscript: vi.fn(async () => item),
    findByType: vi.fn(async () => []),
  };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const dispatch = { supersedeGoverningRun: vi.fn().mockResolvedValue({ superseded: true, runId: 'run-2', supersededRunId: 'run-open' }) };
  const gate = {
    setProcessing: vi.fn(async (_id: string, processing: string) => {
      consultation.processing = processing;
    }),
  };
  const composer = { composeNotePlan: vi.fn().mockResolvedValue({ notePlanRef: { consultationId: CID, mode: 'final', planId: 'plan-1' } }) };
  const settings = { resolveEffective: vi.fn(async () => ({ value: opts.waitSeconds ?? 60 })) };
  const jobs = { notifyFailed: vi.fn().mockResolvedValue(undefined), notifyComplete: vi.fn().mockResolvedValue(undefined) };
  const service = new EncounterRefinalizeService(
    { findByIdOrNull: vi.fn(async () => ({ ...consultation })) } as never,
    contextItems as never,
    harnessGateway as never,
    { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
    composer as never,
    dispatch as never,
    redis as never,
    gate as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    settings as never,
    jobs as never,
  );
  return { service, harnessGateway, dispatch, gate, settings, jobs, redis, setItem: (next: ReturnType<typeof transcript> | null) => (item = next) };
}

const explicit = { consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId: 'harness-doc-explicit-1' };
const finalEvent = { consultationId: CID, tenantId: TENANT, contextItemId: FT, transcriptionSource: 'streaming' as const, timestamp: 't' };

describe('BUG-412 — Generate before the session final, governed, nothing running', () => {
  it('records the request as pending (no generation yet) and reads the bounded wait from the settings registry', async () => {
    const h = build({ consultation: row(), item: null, waitSeconds: 45 });
    const before = Date.now();

    const outcome = await h.service.onExplicitRequest(explicit);

    expect(outcome).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    expect(h.settings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY, expect.objectContaining({ tenantId: TENANT }));
    const pending = JSON.parse(h.redis!.store.get(pendingNoteRequestKey(CID))!);
    expect(pending).toMatchObject({ jobId: 'harness-doc-explicit-1', tenantId: TENANT, userId: 'doctor-1' });
    expect(pending.deadlineAt).toBeGreaterThanOrEqual(before + 45_000);
    expect(pending.deadlineAt).toBeLessThanOrEqual(Date.now() + 45_000);
  });

  it('runs the pending request exactly once when the session final lands (governed supersede)', async () => {
    const h = build({ consultation: row(), item: null });
    await h.service.onExplicitRequest(explicit);

    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[0][0].triggerId).toContain(`refinalize:${FT}:v1`);
    expect(h.redis!.store.has(pendingNoteRequestKey(CID))).toBe(false);

    // A second delivery of the same final, and the sweep, find nothing left to run.
    await h.service.onTranscriptionCreated(finalEvent);
    await h.service.sweepPendingNoteRequests(Date.now() + 10 * 60_000);
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('a second Generate while waiting keeps the one pending request (one run, not two)', async () => {
    const h = build({ consultation: row(), item: null });
    await h.service.onExplicitRequest(explicit);
    await h.service.onExplicitRequest({ ...explicit, jobId: 'harness-doc-explicit-2' });

    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('a final that has still not folded all the speech leaves the request pending', async () => {
    const h = build({ consultation: row(), item: null });
    await h.service.onExplicitRequest(explicit);

    h.setItem(transcript(1, 8));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    expect(h.redis!.store.has(pendingNoteRequestKey(CID))).toBe(true);
  });

  it('the final never arrives: past the bound the sweep runs it on the live segments, once', async () => {
    const h = build({ consultation: row(), item: null, waitSeconds: 30 });
    await h.service.onExplicitRequest(explicit);

    await h.service.sweepPendingNoteRequests(Date.now() + 5_000);
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();

    await h.service.sweepPendingNoteRequests(Date.now() + 31_000);
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    // No FULL_TRANSCRIPT yet: the run is keyed on the segments it can see.
    expect(h.dispatch.supersedeGoverningRun.mock.calls[0][0].triggerId).toContain('refinalize:segments:12');
    expect(h.gate.setProcessing).toHaveBeenCalledWith(CID, 'SUMMARIZING');

    await h.service.sweepPendingNoteRequests(Date.now() + 120_000);
    h.setItem(transcript(1, 12));
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('a pending request whose run cannot start settles its job FAILED by name (never RUNNING forever)', async () => {
    const h = build({ consultation: row(), item: null });
    h.dispatch.supersedeGoverningRun.mockResolvedValueOnce({ superseded: false, skippedReason: 'no-definition' });
    await h.service.onExplicitRequest(explicit);

    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.jobs.notifyFailed).toHaveBeenCalledWith('harness-doc-explicit-1', 'NOTE_REFINALIZE_FAILED');
  });

  it('the run cannot start: EVERY job that joined the waiting request is settled FAILED', async () => {
    const h = build({ consultation: row(), item: null });
    h.dispatch.supersedeGoverningRun.mockResolvedValueOnce({ superseded: false, skippedReason: 'no-definition' });
    await h.service.onExplicitRequest(explicit);
    await h.service.onExplicitRequest({ ...explicit, jobId: 'harness-doc-explicit-2' });

    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.jobs.notifyFailed).toHaveBeenCalledWith('harness-doc-explicit-1', 'NOTE_REFINALIZE_FAILED');
    expect(h.jobs.notifyFailed).toHaveBeenCalledWith('harness-doc-explicit-2', 'NOTE_REFINALIZE_FAILED');
  });

  it('the stop is still awaiting this final (FINALIZING_TRANSCRIPT) and nothing started: the request starts the note, never "joins" nothing', async () => {
    // The open-time governing run has ended: nothing will write the first note at the final.
    const ended = { governingEngine: { ...GOVERNED_META.governingEngine, runStatus: 'FAILED' } };
    const h = build({ consultation: row({ processing: 'FINALIZING_TRANSCRIPT', processingReason: null, metadata: ended }), item: null });
    await h.service.onExplicitRequest(explicit);

    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.gate.setProcessing).toHaveBeenCalledWith(CID, 'SUMMARIZING');
  });

  it('past the bound with the stop still FINALIZING_TRANSCRIPT: the run keeps that marker (the note writer reads it as final-pending ⇒ coverage unchecked)', async () => {
    const h = build({ consultation: row({ processing: 'FINALIZING_TRANSCRIPT', processingReason: null }), item: null, waitSeconds: 20 });
    await h.service.onExplicitRequest(explicit);

    await h.service.sweepPendingNoteRequests(Date.now() + 21_000);

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.gate.setProcessing).not.toHaveBeenCalledWith(CID, 'SUMMARIZING');
  });

  it('a pending request on a consultation that was approved meanwhile fails its job by name', async () => {
    const consultation = row();
    const h = build({ consultation, item: null });
    await h.service.onExplicitRequest(explicit);

    consultation.status = 'APPROVED';
    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    expect(h.jobs.notifyFailed).toHaveBeenCalledWith('harness-doc-explicit-1', 'NOTE_REQUEST_NOT_RUN');
  });

  it('no pending store (Redis unwired): the request runs at once on the live segments rather than being dropped', async () => {
    const h = build({ consultation: row(), item: null, redis: null });

    const outcome = await h.service.onExplicitRequest(explicit);

    expect(outcome).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });
});

describe('BUG-412 — harness-doc lane, auto-summary off', () => {
  it('the final runs the pending request on the client’s own job id', async () => {
    const h = build({ consultation: row({ metadata: null, processing: 'IDLE', processingReason: null }), item: null });
    expect(await h.service.onExplicitRequest(explicit)).toEqual({ kind: 'coalesced', lane: 'harness-doc', jobId: null });

    h.setItem(transcript(1, 12));
    await h.service.onTranscriptionCreated(finalEvent);

    expect(h.harnessGateway.start).toHaveBeenCalledTimes(1);
    expect(h.harnessGateway.start.mock.calls[0][1]).toMatchObject({ jobId: 'harness-doc-explicit-1', contextItemId: FT });
    // No note exists yet: a plain start, so an auto-pipeline run of the same final is not terminated.
    expect(h.harnessGateway.start.mock.calls[0][1].supersede).toBeUndefined();
  });

  it('the bound passes: the sweep starts it on the live segments, on the client’s job id', async () => {
    const h = build({ consultation: row({ metadata: null, processing: 'IDLE', processingReason: null }), item: null, waitSeconds: 20 });
    await h.service.onExplicitRequest(explicit);

    await h.service.sweepPendingNoteRequests(Date.now() + 21_000);

    expect(h.harnessGateway.start).toHaveBeenCalledTimes(1);
    expect(h.harnessGateway.start.mock.calls[0][1]).toMatchObject({ jobId: 'harness-doc-explicit-1', supersede: true });
    expect(h.harnessGateway.start.mock.calls[0][1].contextItemId).toBeUndefined();
  });

  it('a generation already in flight when the bound passes is left to settle the job (no second run)', async () => {
    const consultation = row({ metadata: null, processing: 'IDLE', processingReason: null });
    const h = build({ consultation, item: null, waitSeconds: 20 });
    await h.service.onExplicitRequest(explicit);

    consultation.processing = 'SUMMARIZING';
    await h.service.sweepPendingNoteRequests(Date.now() + 21_000);

    expect(h.harnessGateway.start).not.toHaveBeenCalled();
  });
});

// TASK-1184 W5b (OD-6) — RECORD and TAKE are atomic over the request, its joined job ids AND the
// shared due set, so all three keys carry one hash tag (one Cluster slot). Requests recorded under
// the pre-W5b keys just before the deploy still run, exactly once (W5B-LEGACY-KEYS).
describe('BUG-412 keys on a Redis Cluster (TASK-1184 W5b)', () => {
  it('every RECORD / TAKE / DUE script names keys of one slot', async () => {
    const h = build({ consultation: row(), item: null, waitSeconds: 30 });
    await h.service.onExplicitRequest(explicit);
    await h.service.sweepPendingNoteRequests(Date.now() + 31_000);

    const calls = h.redis!.eval.mock.calls as unknown as Array<[string, number, ...unknown[]]>;
    const multi = calls.filter(([, n]) => n > 1);
    expect(multi.length).toBeGreaterThanOrEqual(2);
    for (const [, n, ...args] of calls) {
      const keys = args.slice(0, n).map(String);
      expect(new Set(keys.map((k) => keyHashSlot(k))).size).toBe(1);
    }
  });

  it('a request left under the pre-W5b keys is swept and run once', async () => {
    const h = build({ consultation: row(), item: null, waitSeconds: 30 });
    const legacyRequest = { consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId: 'legacy-job', deadlineAt: Date.now() - 1 };
    h.redis!.store.set(`consultation:note-refinalize:pending-request:${CID}`, JSON.stringify(legacyRequest));
    h.redis!.zsets.set('consultation:note-refinalize:pending-request:due', new Map([[CID, legacyRequest.deadlineAt]]));

    expect(await h.service.sweepPendingNoteRequests(Date.now())).toBe(1);
    expect(await h.service.sweepPendingNoteRequests(Date.now() + 60_000)).toBe(0);
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });
});
