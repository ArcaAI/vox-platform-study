/**
 * A live session lives in the memory of ONE gateway instance. When the gateway scales out, the
 * clinician's Stop (and the durable run's handoff read, and a "Generate case note now" retry) can
 * land on an instance that holds no session. Measured on the dev cluster: the Stop landed on the
 * new pod, the owner only tore its session down on the bare control `stop`, no handoff record was
 * ever written, and the durable finalizer degraded "nothing bound on in/context" — twice, and the
 * retry the same way.
 *
 * Pinned here, with two service instances sharing one fake Redis:
 *
 *  1. the owner REGISTERS itself (`live-session:owner:<consultationId>`) while its session lives and
 *     clears the registration when the session ends;
 *  2. a Stop routed to a non-owner is FORWARDED to the owner, which performs the whole stop locally —
 *     the handoff record carries the owner's live outputs and the terminal `closed` carries the
 *     owner's last good note, never an empty payload from the non-owner;
 *  3. `markHandoffPending` on a non-owner marks the handoff pending while a live owner exists, so the
 *     durable read waits for the forwarded stop instead of finalizing with nothing;
 *  4. an owner that is registered but unreachable (pod gone) costs a bounded wait, then the non-owner
 *     stops on its own and clears the pending marker;
 *  5. with no usable record (never written, or written for an EARLIER encounter), the durable read
 *     REBUILDS the handoff from durable state — the frozen lane's note nodes plus the composed note
 *     plan over the stored transcript — so the note (and a retry) can still be generated;
 *  6. a consultation that never captured a transcript still answers the honest empty.
 */
import { Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { LiveDocumentationService } from '../live-documentation.service';
import { PLATFORM_REALTIME_LANE } from '../realtime/realtime-lane';

const TENANT = 'tenant-owner-routing';
const CID = 'consultation-owner-routing-1';
const OWNER_KEY = `live-session:owner:${CID}`;
const HANDOFF_KEY = `live-doc:handoff:${CID}`;
const PENDING_KEY = `live-doc:handoff-pending:${CID}`;
const LIVE_CHANNEL = `consultation:live-summary:${CID}`;
const GOVERNED = { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1' } };

type Listener = (message: string) => void;

/** One Redis both instances talk to: key/value, the owner-lock / owner-registry scripts, pub/sub. */
class SharedRedis {
  readonly kv = new Map<string, string>();
  readonly published: Array<{ channel: string; message: string }> = [];
  private readonly listeners = new Map<string, Set<Listener>>();

  cache() {
    return {
      get: vi.fn(async (key: string) => this.kv.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        this.kv.set(key, value);
      }),
      setex: vi.fn(async (key: string, _ttl: number, value: string) => {
        this.kv.set(key, value);
      }),
      del: vi.fn(async (key: string) => {
        this.kv.delete(key);
      }),
      exists: vi.fn(async (key: string) => this.kv.has(key)),
      expire: vi.fn(async () => true),
      sadd: vi.fn(async () => 1),
      srem: vi.fn(async () => 1),
      smembers: vi.fn(async () => []),
      publish: vi.fn(async (channel: string, message: string) => {
        this.published.push({ channel, message });
        const targets = [...(this.listeners.get(channel) ?? [])];
        // Redis delivers asynchronously, never inside the publisher's own call.
        setTimeout(() => targets.forEach((listener) => listener(message)), 0);
      }),
      eval: vi.fn(async (script: string, _numKeys: number, key: string, ...args: string[]) => this.runScript(script, key, args)),
    };
  }

  /** A subscriber connection; `kill()` drops it the way a dead pod's connection goes away. */
  subscriber() {
    const mine = new Set<{ channel: string; listener: Listener; complete: () => void }>();
    const api = {
      subscribeToChannel: vi.fn(
        async (channel: string) =>
          new Observable<string>((subscriber) => {
            const entry = { channel, listener: (message: string) => subscriber.next(message), complete: () => subscriber.complete() };
            mine.add(entry);
            const set = this.listeners.get(channel) ?? new Set<Listener>();
            set.add(entry.listener);
            this.listeners.set(channel, set);
            return () => {
              mine.delete(entry);
              this.listeners.get(channel)?.delete(entry.listener);
            };
          }),
      ),
      unsubscribeFromChannel: vi.fn(),
    };
    const kill = () => {
      for (const entry of [...mine]) this.listeners.get(entry.channel)?.delete(entry.listener);
      mine.clear();
    };
    return { api, kill };
  }

  closedFrames(): Array<Record<string, unknown>> {
    return this.published
      .filter(({ channel }) => channel === LIVE_CHANNEL)
      .map(({ message }) => JSON.parse(message) as Record<string, unknown>)
      .filter((payload) => payload.closed === true);
  }

  private runScript(script: string, key: string, args: string[]): number {
    const tag = script.split('\n', 1)[0] ?? '';
    const current = this.kv.get(key);
    if (tag.includes('live-doc:lock:acquire')) {
      if (current === undefined || current === args[0]) {
        this.kv.set(key, args[0]!);
        return 1;
      }
      return 0;
    }
    if (tag.includes('live-doc:lock:release')) {
      if (current === args[0]) {
        this.kv.delete(key);
        return 1;
      }
      return 0;
    }
    if (tag.includes('live-doc:lock:renew')) return current === args[0] ? 1 : 0;
    if (tag.includes('live-doc:lock:takeover')) {
      if (current === undefined || current === args[0] || current === args[1]) {
        this.kv.set(key, args[1]!);
        return 1;
      }
      return 0;
    }
    if (tag.includes('live-session:owner:put')) {
      if (current === undefined || current.includes(args[0]!) || (!!args[3] && current.includes(args[3]))) {
        this.kv.set(key, args[1]!);
        return 1;
      }
      return 0;
    }
    if (tag.includes('live-session:owner:clear')) {
      if (current !== undefined && current.includes(args[0]!)) {
        this.kv.delete(key);
        return 1;
      }
      return 0;
    }
    return 1;
  }
}

type Row = { status: string; currentEncounterSeq: number; segmentSeqHead: number; metadata: unknown };

function buildInstance(redis: SharedRedis, row: Row) {
  const cache = redis.cache();
  const subscriber = redis.subscriber();
  const composeNotePlan = vi.fn(async () => ({ notePlanRef: { planId: 'plan-1', consultationId: CID }, strategy: 'single', callCount: 1 }));
  const args: unknown[] = new Array(40).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = subscriber.api;
  args[9] = {
    resolveEffective: vi.fn(async (key: string) =>
      key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY ? { value: true, sourceScope: 'tenant' } : { value: undefined, sourceScope: 'code-default' },
    ),
  };
  args[15] = {
    findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, doctorId: 'doctor-1', departmentId: null, parentConsultationId: null, ...row })),
  };
  args[32] = { composeNotePlan };
  // The STT result stream: which STT session a live session listens to.
  const audioBridge = { subscribeToResults: vi.fn(() => new Observable<never>(() => undefined)), unsubscribeFromResults: vi.fn() };
  args[4] = audioBridge;
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  return { service, cache, subscriber, composeNotePlan, audioBridge };
}

type Internals = {
  sessions: Map<string, Record<string, unknown>>;
  claimOwnership(session: Record<string, unknown>): Promise<void>;
  teardownLocal(session?: Record<string, unknown>): void;
  FORWARD_STOP_TIMEOUT_MS: number;
  FORWARD_START_TIMEOUT_MS: number;
  OWNER_REGISTRATION_GRACE_MS: number;
  instanceId: string;
};
const internals = (service: LiveDocumentationService): Internals => service as unknown as Internals;

const NOTE_LANE = { ...PLATFORM_REALTIME_LANE, source: 'tenant-assignment', handoffNoteNodeIds: ['n_summary'] };

/** A live session on `service`, registered as the owner exactly as `start()` registers one. */
async function ownSession(service: LiveDocumentationService): Promise<Record<string, unknown>> {
  const session: Record<string, unknown> = {
    consultationId: CID,
    tenantId: TENANT,
    sessionId: 'stt-session-1',
    transcriptParts: ['patient reports cough'],
    transcriptSegments: [],
    flushedTranscriptCount: 1,
    contextNotes: [],
    generation: 3,
    snapshotEncounterSeq: 2,
    laneSnapshot: NOTE_LANE,
    liveNodeOutputs: { n_ner: { entities: [{ text: 'cough' }] } },
    lastPayload: { consultationId: CID, runningSummary: 'S: cough for three days', updatedAt: '2026-10-13T11:23:00.000Z', entities: [] },
  };
  internals(service).sessions.set(CID, session);
  await internals(service).claimOwnership(session);
  return session;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the live-session owner registry', () => {
  it('registers the owning instance while the session lives and clears it when the session ends', async () => {
    const redis = new SharedRedis();
    const owner = buildInstance(redis, { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED });
    const session = await ownSession(owner.service);

    const record = JSON.parse(redis.kv.get(OWNER_KEY) ?? 'null') as Record<string, unknown> | null;
    expect(record).toMatchObject({ sessionId: 'stt-session-1', encounterSeq: 2 });
    expect(typeof record?.instanceId).toBe('string');
    expect(typeof record?.podId).toBe('string');

    internals(owner.service).teardownLocal(session);
    await flush();
    expect(redis.kv.has(OWNER_KEY)).toBe(false);
  });
});

describe('a Stop routed to an instance that does not own the session', () => {
  it('is performed by the owner: the handoff carries the owner’s live outputs and `closed` its last good note', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const owner = buildInstance(redis, row);
    const other = buildInstance(redis, row);
    await ownSession(owner.service);

    await other.service.markHandoffPending(CID);
    expect(redis.kv.has(PENDING_KEY)).toBe(true);
    row.status = 'STOPPED';

    await other.service.stop(CID);

    // The owner ended its own session and wrote the handoff from its own memory.
    expect(internals(owner.service).sessions.has(CID)).toBe(false);
    const handoff = JSON.parse(redis.kv.get(HANDOFF_KEY) ?? 'null') as Record<string, unknown> | null;
    expect(handoff).not.toBeNull();
    expect(handoff?.outputs).toMatchObject({ n_ner: { entities: [{ text: 'cough' }] } });
    expect(handoff?.noteNodeIds).toEqual(['n_summary']);
    expect(handoff?.encounterSeq).toBe(2);
    // ...and the stop is over: nothing left pending, nobody registered as owner.
    expect(redis.kv.has(PENDING_KEY)).toBe(false);
    expect(redis.kv.has(OWNER_KEY)).toBe(false);
    // One terminal frame, the owner's, carrying the last good note — not an empty one.
    const closed = redis.closedFrames();
    expect(closed).toHaveLength(1);
    expect(closed[0]?.runningSummary).toBe('S: cough for three days');

    // The durable run's read, on EITHER instance, now binds the note plan.
    const read = await other.service.readLiveHandoff(CID, ['n_summary', 'n_ner']);
    expect(read.ended).toBe(true);
    expect(read.outputs.n_summary).toMatchObject({ note_plan_ref: { planId: 'plan-1' } });
  });

  it('keeps the durable read waiting while the forwarded stop is still draining', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const owner = buildInstance(redis, row);
    const other = buildInstance(redis, row);
    await ownSession(owner.service);

    await other.service.markHandoffPending(CID);
    const read = await other.service.readLiveHandoff(CID, ['n_summary']);

    expect(read).toEqual({ ended: false, outputs: {}, context: {} });
  });

  it('falls back after a bounded wait when the registered owner is gone, and clears the pending marker', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const owner = buildInstance(redis, row);
    const other = buildInstance(redis, row);
    await ownSession(owner.service);
    owner.subscriber.kill(); // the pod is gone; its registration has not expired yet
    internals(other.service).FORWARD_STOP_TIMEOUT_MS = 30;

    await other.service.markHandoffPending(CID);
    row.status = 'STOPPED';
    const startedAt = Date.now();
    await other.service.stop(CID);

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(redis.kv.has(PENDING_KEY)).toBe(false);
    expect(redis.closedFrames()).toHaveLength(1);
  });
});

describe('the durable read when no usable handoff record exists', () => {
  it('rebuilds the handoff from durable state when the owner is gone, so the note can be generated', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 2, segmentSeqHead: 12, metadata: GOVERNED };
    const reader = buildInstance(redis, row);
    const resolveTenantLane = vi
      .spyOn(reader.service as never, 'resolveTenantLane')
      .mockResolvedValue({ lane: NOTE_LANE, assignmentSource: 'tenant' } as never);

    const read = await reader.service.readLiveHandoff(CID, ['n_summary']);

    expect(read.ended).toBe(true);
    expect(read.outputs.n_summary).toMatchObject({ text: '', note_plan_ref: { planId: 'plan-1' } });
    expect(reader.composeNotePlan).toHaveBeenCalledTimes(1);
    const record = JSON.parse(redis.kv.get(HANDOFF_KEY) ?? 'null') as Record<string, unknown> | null;
    expect(record).toMatchObject({ tenantId: TENANT, noteNodeIds: ['n_summary'], encounterSeq: 2 });

    // The "Generate case note now" retry is a fresh run reading again: answered from the rebuilt record.
    const retry = await reader.service.readLiveHandoff(CID, ['n_summary']);
    expect(retry.ended).toBe(true);
    expect(retry.outputs.n_summary).toMatchObject({ note_plan_ref: { planId: 'plan-1' } });
    expect(resolveTenantLane).toHaveBeenCalledTimes(1);
  });

  it('rebuilds when the only record is an EARLIER encounter’s', async () => {
    const redis = new SharedRedis();
    redis.kv.set(HANDOFF_KEY, JSON.stringify({ endedAt: '2026-10-13T11:24:00.000Z', tenantId: TENANT, outputs: {}, encounterSeq: 1 }));
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 2, segmentSeqHead: 20, metadata: GOVERNED };
    const reader = buildInstance(redis, row);
    vi.spyOn(reader.service as never, 'resolveTenantLane').mockResolvedValue({ lane: NOTE_LANE, assignmentSource: 'tenant' } as never);

    const read = await reader.service.readLiveHandoff(CID, ['n_summary']);

    expect(read.outputs.n_summary).toMatchObject({ note_plan_ref: { planId: 'plan-1' } });
    expect(JSON.parse(redis.kv.get(HANDOFF_KEY) ?? '{}')).toMatchObject({ encounterSeq: 2 });
  });

  it('still answers the honest empty for a consultation that never captured a transcript', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 1, segmentSeqHead: 0, metadata: GOVERNED };
    const reader = buildInstance(redis, row);
    const resolveTenantLane = vi.spyOn(reader.service as never, 'resolveTenantLane');

    const read = await reader.service.readLiveHandoff(CID, ['n_summary']);

    expect(read.ended).toBe(true);
    expect(read.outputs).toEqual({});
    expect(resolveTenantLane).not.toHaveBeenCalled();
    expect(redis.kv.has(HANDOFF_KEY)).toBe(false);
  });
});

const LOCK_KEY = `consultation:live-summary:${CID}:lock`;
const SNAPSHOT_KEY = `consultation:live-summary:${CID}:last`;

const ownerOf = (redis: SharedRedis): string | undefined =>
  (JSON.parse(redis.kv.get(OWNER_KEY) ?? 'null') as { instanceId?: string } | null)?.instanceId;

describe('a start or STT re-bind that lands on an instance that does not own the session', () => {
  it('is forwarded to the live owner, which re-binds its session to the new STT session; the receiving instance keeps nothing', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const owner = buildInstance(redis, row);
    const other = buildInstance(redis, row);
    const session = await ownSession(owner.service);
    const ownerId = internals(owner.service).instanceId;

    other.service.start({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', sessionId: 'stt-session-2' });

    await vi.waitFor(() => expect(session.sessionId).toBe('stt-session-2'));
    // While the start was being forwarded the receiving instance never served it as its own.
    expect(other.service.isActive(CID)).toBe(false);
    expect(owner.audioBridge.subscribeToResults).toHaveBeenCalledWith('stt-session-2');
    // The owner keeps its accumulated state — the same session object, re-bound, not a new one.
    expect(internals(owner.service).sessions.get(CID)).toBe(session);
    await vi.waitFor(() => expect(internals(other.service).sessions.has(CID)).toBe(false));
    expect(redis.kv.get(LOCK_KEY)).toBe(ownerId);
    expect(ownerOf(redis)).toBe(ownerId);
  });

  it('takes ownership when the registered owner does not answer, and seeds the session from the last live snapshot', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const owner = buildInstance(redis, row);
    const other = buildInstance(redis, row);
    await ownSession(owner.service);
    owner.subscriber.kill(); // the pod is gone; its registration has not expired yet
    redis.kv.set(
      SNAPSHOT_KEY,
      JSON.stringify({ consultationId: CID, runningSummary: 'S: cough for three days', updatedAt: '2026-10-13T11:23:00.000Z', entities: [] }),
    );
    internals(other.service).FORWARD_START_TIMEOUT_MS = 30;
    const otherId = internals(other.service).instanceId;

    other.service.start({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', sessionId: 'stt-session-2' });

    await vi.waitFor(() => expect(redis.kv.get(LOCK_KEY)).toBe(otherId));
    await vi.waitFor(() => expect(ownerOf(redis)).toBe(otherId));
    await vi.waitFor(() => expect(internals(other.service).sessions.has(CID)).toBe(true));
    const taken = internals(other.service).sessions.get(CID);
    expect(taken?.sessionId).toBe('stt-session-2');
    expect(other.audioBridge.subscribeToResults).toHaveBeenCalledWith('stt-session-2');
    await vi.waitFor(() => expect((taken?.lastPayload as { runningSummary?: string } | undefined)?.runningSummary).toBe('S: cough for three days'));
    // The previous owner, should it still be alive, is told to stand down.
    expect(redis.published.some(({ message }) => message.includes('"owner.superseded"') && message.includes(otherId))).toBe(true);

    // ...and a Stop now lands on a real owner: the handoff is written and `closed` carries the seeded note.
    row.status = 'STOPPED';
    await other.service.stop(CID);
    expect(JSON.parse(redis.kv.get(HANDOFF_KEY) ?? 'null')).toMatchObject({ tenantId: TENANT, encounterSeq: 2 });
    expect(redis.closedFrames().at(-1)?.runningSummary).toBe('S: cough for three days');
  });

  it('takes ownership when the lock outlived an owner whose registration already expired', async () => {
    const redis = new SharedRedis();
    redis.kv.set(LOCK_KEY, 'a-pod-that-died');
    const row: Row = { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const other = buildInstance(redis, row);
    internals(other.service).OWNER_REGISTRATION_GRACE_MS = 10;
    const otherId = internals(other.service).instanceId;

    other.service.start({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', sessionId: 'stt-session-3' });

    await vi.waitFor(() => expect(redis.kv.get(LOCK_KEY)).toBe(otherId));
    await vi.waitFor(() => expect(ownerOf(redis)).toBe(otherId));
    await vi.waitFor(() => expect(internals(other.service).sessions.get(CID)?.sessionId).toBe('stt-session-3'));
  });

  it('a re-bind naming the STT session the owner already listens to changes nothing on the owner', async () => {
    const redis = new SharedRedis();
    const row: Row = { status: 'RECORDING', currentEncounterSeq: 2, segmentSeqHead: 4, metadata: GOVERNED };
    const owner = buildInstance(redis, row);
    const other = buildInstance(redis, row);
    const session = await ownSession(owner.service);

    other.service.start({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', sessionId: 'stt-session-1' });

    await vi.waitFor(() => expect(internals(other.service).sessions.has(CID)).toBe(false));
    expect(owner.audioBridge.subscribeToResults).not.toHaveBeenCalled();
    expect(session.sessionId).toBe('stt-session-1');
    expect(redis.kv.get(LOCK_KEY)).toBe(internals(owner.service).instanceId);
  });
});

describe('the note plan of one encounter, read on two instances at once', () => {
  const RECORD = { endedAt: '2026-10-13T15:31:30.000Z', tenantId: TENANT, outputs: {}, noteNodeIds: ['n_summary'], encounterSeq: 1 };
  const settle = () => {
    let resolve!: () => void;
    const gate = new Promise<void>((r) => (resolve = r));
    return { gate, resolve };
  };

  it('is composed once: the second instance waits for the first one’s plan instead of composing its own', async () => {
    const redis = new SharedRedis();
    redis.kv.set(HANDOFF_KEY, JSON.stringify(RECORD));
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 1, segmentSeqHead: 30, metadata: GOVERNED };
    const first = buildInstance(redis, row);
    const second = buildInstance(redis, row);
    (internals(second.service) as unknown as { NOTE_PLAN_CLAIM_POLL_MS: number }).NOTE_PLAN_CLAIM_POLL_MS = 5;
    const composing = settle();
    first.composeNotePlan.mockImplementation(async () => {
      await composing.gate;
      return { notePlanRef: { planId: 'plan-first', consultationId: CID }, strategy: 'single', callCount: 1 };
    });
    second.composeNotePlan.mockImplementation(async () => ({
      notePlanRef: { planId: 'plan-second', consultationId: CID },
      strategy: 'single',
      callCount: 1,
    }));

    const firstRead = first.service.readLiveHandoff(CID, ['n_summary']);
    await vi.waitFor(() => expect(first.composeNotePlan).toHaveBeenCalledTimes(1));
    const secondRead = second.service.readLiveHandoff(CID, ['n_summary']);
    await flush();
    composing.resolve();

    const [a, b] = await Promise.all([firstRead, secondRead]);
    expect(second.composeNotePlan).not.toHaveBeenCalled();
    expect(a.outputs.n_summary).toMatchObject({ note_plan_ref: { planId: 'plan-first' } });
    expect(b.outputs.n_summary).toMatchObject({ note_plan_ref: { planId: 'plan-first' } });
    expect(JSON.parse(redis.kv.get(HANDOFF_KEY) ?? '{}')).toMatchObject({ notePlanRef: { planId: 'plan-first' } });
  });

  it('composes on the waiting instance when the first one’s composition fails without a plan', async () => {
    const redis = new SharedRedis();
    redis.kv.set(HANDOFF_KEY, JSON.stringify(RECORD));
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 1, segmentSeqHead: 30, metadata: GOVERNED };
    const first = buildInstance(redis, row);
    const second = buildInstance(redis, row);
    (internals(second.service) as unknown as { NOTE_PLAN_CLAIM_POLL_MS: number }).NOTE_PLAN_CLAIM_POLL_MS = 5;
    const composing = settle();
    first.composeNotePlan.mockImplementation(async () => {
      await composing.gate;
      throw new Error('harness unavailable');
    });
    second.composeNotePlan.mockImplementation(async () => ({
      notePlanRef: { planId: 'plan-second', consultationId: CID },
      strategy: 'single',
      callCount: 1,
    }));

    const firstRead = first.service.readLiveHandoff(CID, ['n_summary']).catch((error: unknown) => error);
    await vi.waitFor(() => expect(first.composeNotePlan).toHaveBeenCalledTimes(1));
    const secondRead = second.service.readLiveHandoff(CID, ['n_summary']);
    await flush();
    composing.resolve();

    expect(await firstRead).toBeInstanceOf(Error);
    const b = await secondRead;
    expect(second.composeNotePlan).toHaveBeenCalledTimes(1);
    expect(b.outputs.n_summary).toMatchObject({ note_plan_ref: { planId: 'plan-second' } });
  });

  it('leaves no claim behind once the composition settles', async () => {
    const redis = new SharedRedis();
    redis.kv.set(HANDOFF_KEY, JSON.stringify(RECORD));
    const row: Row = { status: 'STOPPED', currentEncounterSeq: 1, segmentSeqHead: 30, metadata: GOVERNED };
    const reader = buildInstance(redis, row);
    await reader.service.readLiveHandoff(CID, ['n_summary']);
    expect(reader.composeNotePlan).toHaveBeenCalledTimes(1);
    // No claim outlives its composition.
    expect([...redis.kv.keys()].filter((key) => key.includes('note-plan'))).toEqual([]);
  });
});
