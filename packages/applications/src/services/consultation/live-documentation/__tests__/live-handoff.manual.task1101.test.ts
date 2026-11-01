/**
 * TASK-1101 T7 (AC-5, OD-3a) — the governed live handoff HOLDS in manual mode.
 *
 * A STOPPED manual-mode consultation answers `{ ended: false, pendingReason: SUMMARY_TRIGGER_MANUAL }`
 * until a summary request released the CURRENT transcript state (the FULL_TRANSCRIPT at its current
 * version) — and, when the release names a run, that run. A release for an older state stays held
 * (a late final or a later encounter folded new speech in, R-2). Released → the usual `ended` answer.
 * Auto mode is unchanged: STOPPED is ended.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';
import { SUMMARY_TRIGGER_MANUAL_PENDING_REASON } from '../../summary-trigger/summary-trigger';

const TENANT = 'tenant-1101';
const CID = 'consultation-manual-handoff';
const RECORD = { endedAt: '2026-11-01T09:00:00.000Z', tenantId: TENANT, outputs: { n_ner: { entities: [] } }, encounterSeq: 1 };

function build(opts: { mode: 'manual' | 'auto_on_stop'; status?: string; version?: number }) {
  const stored = new Map<string, string>([[`live-doc:handoff:${CID}`, JSON.stringify(RECORD)]]);
  const cache = {
    get: vi.fn(async (key: string) => stored.get(key) ?? null),
    set: vi.fn(),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => void stored.set(key, value)),
    publish: vi.fn(),
    del: vi.fn(),
    eval: vi.fn().mockResolvedValue(1),
    exists: vi.fn().mockResolvedValue(0),
    sadd: vi.fn(),
    srem: vi.fn(),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn(),
  };
  const summaryTrigger = summaryTriggerStub(opts.mode);
  const args: unknown[] = new Array(43).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[5] = {
    findFullTranscript: vi.fn(async () => ({
      id: 'ft-1',
      consultationId: CID,
      currentVersionNumber: opts.version ?? 1,
      metaData: { segmentCount: 4 },
    })),
    findAll: vi.fn().mockResolvedValue([]),
    findByType: vi.fn().mockResolvedValue([]),
  };
  args[15] = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: 'dept-1',
      status: opts.status ?? 'STOPPED',
      currentEncounterSeq: 1,
      segmentSeqHead: 4,
      metadata: null,
    })),
  };
  args[42] = summaryTrigger;
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  return { service, summaryTrigger };
}

describe('TASK-1101 T7 — the manual-mode live handoff', () => {
  it('STOPPED + manual + nothing released → held with SUMMARY_TRIGGER_MANUAL', async () => {
    const { service } = build({ mode: 'manual' });
    await expect(service.readLiveHandoff(CID, [], 'run-open')).resolves.toEqual({
      ended: false,
      outputs: {},
      context: {},
      pendingReason: SUMMARY_TRIGGER_MANUAL_PENDING_REASON,
    });
  });

  it('a release for an older transcript state stays held', async () => {
    const { service, summaryTrigger } = build({ mode: 'manual', version: 2 });
    await summaryTrigger.release(CID, { stateKey: 'ft-1:v1', runId: 'run-open' });
    await expect(service.readLiveHandoff(CID, [], 'run-open')).resolves.toMatchObject({
      ended: false,
      pendingReason: SUMMARY_TRIGGER_MANUAL_PENDING_REASON,
    });
  });

  it('a release naming another run stays held for this one', async () => {
    const { service, summaryTrigger } = build({ mode: 'manual' });
    await summaryTrigger.release(CID, { stateKey: 'ft-1:v1', runId: 'run-new' });
    await expect(service.readLiveHandoff(CID, [], 'run-open')).resolves.toMatchObject({
      ended: false,
      pendingReason: SUMMARY_TRIGGER_MANUAL_PENDING_REASON,
    });
  });

  it('released for the current state and run → ended', async () => {
    const { service, summaryTrigger } = build({ mode: 'manual' });
    await summaryTrigger.release(CID, { stateKey: 'ft-1:v1', runId: 'run-open' });
    const answer = await service.readLiveHandoff(CID, [], 'run-open');
    expect(answer.ended).toBe(true);
    expect(answer.pendingReason).toBeUndefined();
  });

  it('manual but still capturing → the usual "not yet" (no manual reason)', async () => {
    const { service } = build({ mode: 'manual', status: 'RECORDING' });
    await expect(service.readLiveHandoff(CID, [], 'run-open')).resolves.toEqual({ ended: false, outputs: {}, context: {} });
  });

  it('auto_on_stop: STOPPED is ended (unchanged)', async () => {
    const { service, summaryTrigger } = build({ mode: 'auto_on_stop' });
    const answer = await service.readLiveHandoff(CID, [], 'run-open');
    expect(answer.ended).toBe(true);
    expect(summaryTrigger.isReleased).not.toHaveBeenCalled();
  });
});
