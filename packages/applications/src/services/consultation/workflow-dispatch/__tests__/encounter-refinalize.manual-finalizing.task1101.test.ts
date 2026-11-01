/**
 * TASK-1101 W1 review (MAJOR) — a manual-mode note request recorded while the stop is still
 * FINALIZING_TRANSCRIPT must take effect on the transcript state the late final produces.
 *
 * Before the fix the request released the held governing run for the transcript state it saw (vN);
 * the late final then rebuilt FULL_TRANSCRIPT as vN+1, the handoff read compared the release with
 * vN+1 and kept the run held, while processing already said SUMMARIZING — stranded for 2 h, and
 * every further request coalesced into it. Now the request WAITS for the final (the BUG-412 pending
 * note request) and is released, or its superseding run is released, on the state the final wrote.
 */
import { describe, expect, it, vi } from 'vitest';

import { EncounterRefinalizeService } from '../encounter-refinalize.service';
import { pendingNoteRequestKey } from '../encounter-refinalize';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';
import { TRANSCRIPT_READY_REASON } from '../../summary-trigger/summary-trigger';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CID = '01a18ffb-bc2c-788b-b6a6-9576126e5199';
const FT = '01a18ffc-0000-7000-8000-000000000099';
const GOVERNED_META = {
  governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-consultation' },
};

type Row = Record<string, unknown> & { metadata: Record<string, unknown> | null; processing: string };

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    // The stop returned `pending`: its final has not landed yet.
    processing: 'FINALIZING_TRANSCRIPT',
    processingReason: null,
    currentEncounterSeq: 1,
    segmentSeqHead: 10,
    doctorId: 'doctor-1',
    departmentId: null,
    patientId: 'patient-1',
    metadata: GOVERNED_META,
    ...overrides,
  } as Row;
}

function transcript(version: number, segmentCount: number) {
  return {
    id: FT,
    consultationId: CID,
    tenantId: TENANT,
    type: 'FULL_TRANSCRIPT',
    currentVersionNumber: version,
    content: 'the transcript',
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

function build(opts: { consultation: Row; item: ReturnType<typeof transcript> }) {
  let item = opts.item;
  const consultation = opts.consultation;
  const redis = fakeRedis();
  const contextItems = {
    findByIdOrNull: vi.fn(async (id: string) => (item && id === item.id ? item : null)),
    findFullTranscript: vi.fn(async () => item),
    findByType: vi.fn(async () => []),
  };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const dispatch = { supersedeGoverningRun: vi.fn().mockResolvedValue({ superseded: true, runId: 'run-2', supersededRunId: 'run-open' }) };
  const gate = {
    setProcessing: vi.fn(async (_id: string, processing: string, reason?: string) => {
      consultation.processing = processing;
      consultation.processingReason = reason ?? null;
    }),
  };
  const composer = { composeNotePlan: vi.fn().mockResolvedValue({ notePlanRef: { consultationId: CID, mode: 'final', planId: 'plan-1' } }) };
  const settings = { resolveEffective: vi.fn(async () => ({ value: 60 })) };
  const jobs = { notifyFailed: vi.fn().mockResolvedValue(undefined) };
  const summaryTrigger = summaryTriggerStub('manual');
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
    summaryTrigger,
  );
  /** The late session final: FULL_TRANSCRIPT rebuilt, then `completePendingStop` restores IDLE + TRANSCRIPT_READY. */
  const lateFinal = async (version: number) => {
    item = transcript(version, consultation.segmentSeqHead as number);
    consultation.processing = 'IDLE';
    consultation.processingReason = TRANSCRIPT_READY_REASON;
    return service.onTranscriptionCreated({
      consultationId: CID,
      tenantId: TENANT,
      contextItemId: FT,
      transcriptionSource: 'streaming',
      timestamp: 't',
    } as never);
  };
  return { service, dispatch, gate, jobs, redis, summaryTrigger, consultation, lateFinal };
}

const request = (jobId = 'job-1') => ({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId });
const stateKey = (version: number) => `${FT}:v${version}`;

describe('TASK-1101 W1 review — a manual request while the stop is FINALIZING_TRANSCRIPT', () => {
  it('encounter 1 (transcript already folded): waits for the final — no release, no SUMMARIZING yet', async () => {
    const h = build({ consultation: row(), item: transcript(1, 10) });

    const outcome = await h.service.onExplicitRequest(request());

    expect(outcome).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.summaryTrigger.release).not.toHaveBeenCalled();
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    expect(h.gate.setProcessing).not.toHaveBeenCalledWith(CID, 'SUMMARIZING');
    expect(h.redis.store.has(pendingNoteRequestKey(CID))).toBe(true);
  });

  it('encounter 1: the late final (v2) runs the request, released on the state the final wrote', async () => {
    const h = build({ consultation: row(), item: transcript(1, 10) });
    await h.service.onExplicitRequest(request());

    await h.lateFinal(2);

    expect(h.summaryTrigger.release).toHaveBeenCalledTimes(1);
    const [, released] = h.summaryTrigger.release.mock.calls[0] as unknown as [string, { stateKey: string; runId?: string }];
    expect(released.stateKey).toBe(stateKey(2));
    // The held run (or the run superseding it) is now released for the CURRENT transcript state.
    expect(await h.summaryTrigger.isReleased({ id: CID }, { stateKey: stateKey(2), ...(released.runId ? { runId: released.runId } : {}) })).toBe(true);
    expect(h.consultation.processing).toBe('SUMMARIZING');
    expect(h.redis.store.has(pendingNoteRequestKey(CID))).toBe(false);
  });

  it('encounter 2: no supersede before the final; the late final (v3) supersedes once and releases the new run on v3', async () => {
    const h = build({ consultation: row({ currentEncounterSeq: 2 }), item: transcript(2, 10) });

    expect(await h.service.onExplicitRequest(request())).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    expect(h.summaryTrigger.release).not.toHaveBeenCalled();

    await h.lateFinal(3);

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.summaryTrigger.release).toHaveBeenCalledWith(CID, { stateKey: stateKey(3), runId: 'run-2' });
  });

  it('the final never lands: past the bound the request runs once, and its superseding run is RELEASED (never held)', async () => {
    const h = build({ consultation: row(), item: transcript(1, 10) });
    await h.service.onExplicitRequest(request());

    expect(await h.service.sweepPendingNoteRequests(Date.now() + 3_600_000)).toBe(1);

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.summaryTrigger.release).toHaveBeenCalledWith(CID, { stateKey: stateKey(1), runId: 'run-2' });
    expect(h.jobs.notifyFailed).not.toHaveBeenCalled();
  });

  it('IDLE + TRANSCRIPT_READY (the final is in): released at once, as before', async () => {
    const h = build({ consultation: row({ processing: 'IDLE', processingReason: TRANSCRIPT_READY_REASON }), item: transcript(1, 10) });

    expect(await h.service.onExplicitRequest(request())).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.summaryTrigger.release).toHaveBeenCalledWith(CID, { stateKey: stateKey(1), runId: 'run-open' });
  });
});
