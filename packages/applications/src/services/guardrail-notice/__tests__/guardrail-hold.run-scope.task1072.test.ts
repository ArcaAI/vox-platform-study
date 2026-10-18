/**
 * TASK-1072 — a run's block always has a notice that can be resumed, and a hold entry on a
 * RECORDING consultation emits ONE lifecycle frame.
 *
 * The live e2e: a live-summary tick raised BLOCKED notice X (no run), the clinician resolved it;
 * the final-note run then blocked the same items and its notice hashed to X again. The idempotent
 * write saw a known id, entered no hold, and the run parked 24 h on a notice nobody could resume.
 *
 * Guardrail now scopes a run's notice by run + node, so that collision is gone at the source. This
 * is the gateway's defence for what still collides — a guardrail build without the run scope, and
 * a paused run re-blocking its own step after a resolution: when the stored row is another run's /
 * no run's, or was resolved BEFORE this block happened, a run-scoped notice is derived
 * (deterministic id, `metaData.pausedOnNoticeId` = the id the run is parked on) and the hold is
 * entered on it. A duplicate of the same block (the watcher, then the drained evaluation) still
 * holds once.
 */
import { describe, expect, it, vi } from 'vitest';
import type { GuardrailNotice } from '@arcaai/types';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import('./support/w0-domains')),
}));

import { ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import {
  GUARDRAIL_PAUSED_ON_NOTICE_KEY,
  GuardrailHoldService,
  pausedOnNoticeIdOf,
  runScopedNoticeId,
  storeGuardrailNotice,
} from '../guardrail-hold.service';
import { GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY } from '../../consultation/lifecycle/capture-state';

const TENANT = 'tenant-1';
const CID = 'c-1';
const X = '01927f6e-9999-8000-8000-0000000000aa';

function blocked(overrides: Partial<GuardrailNotice> = {}): GuardrailNotice {
  return {
    schemaVersion: 1,
    noticeId: X,
    type: 'guardrail.blocked',
    direction: 'inbound',
    action: 'block',
    checks: [{ checkId: 'prompt_safety', category: 'unsafe', severity: 'high' }],
    consultationId: CID,
    runId: 'run-1',
    nodeId: 'n_finalize',
    itemIds: ['seg-1'],
    messageKey: 'guardrail.blocked.inbound',
    defaultMessage: 'A safety check stopped this request. Review the flagged input to continue.',
    requiresAcknowledgement: true,
    resumable: true,
    policyVersion: 'pv-1',
    occurredAt: '2026-10-17T16:18:34.000Z',
    ...overrides,
  };
}

type StoredRow = { id: string; tenantId: string; status: string; runId: string | null; resolvedAt?: Date | null; metaData?: unknown };

function noticeStore(seed: StoredRow[] = []) {
  const rows = new Map<string, StoredRow>(seed.map((row) => [row.id, row]));
  return {
    rows,
    upsertByDedupeKey: vi.fn(async (entity: { id: string; tenantId: string; runId?: string | null; metaData?: unknown }) => {
      const existing = rows.get(entity.id);
      if (existing) return { notice: existing, created: false };
      const row: StoredRow = { id: entity.id, tenantId: entity.tenantId, status: 'OPEN', runId: entity.runId ?? null, metaData: entity.metaData };
      rows.set(row.id, row);
      return { notice: row, created: true };
    }),
  };
}

describe('storeGuardrailNotice — the run-scoped defence', () => {
  it('a run block over a RESOLVED live notice (no run) derives a run-scoped notice that names the parked id', async () => {
    const store = noticeStore([{ id: X, tenantId: TENANT, status: 'RESOLVED', runId: null, resolvedAt: new Date('2026-10-17T16:14:45Z') }]);
    const { notice, created } = await storeGuardrailNotice(store as never, TENANT, blocked());
    expect(created).toBe(true);
    expect(notice.id).not.toBe(X);
    expect(notice.id).toBe(runScopedNoticeId(TENANT, X, 'run-1', 'n_finalize', X));
    expect(notice.runId).toBe('run-1');
    expect(pausedOnNoticeIdOf(notice)).toBe(X);
    expect((notice.metaData as Record<string, unknown>)[GUARDRAIL_PAUSED_ON_NOTICE_KEY]).toBe(X);
  });

  it('a run block over an OPEN live notice (no run) also gets its own notice — resuming the live one dispatches nothing', async () => {
    const store = noticeStore([{ id: X, tenantId: TENANT, status: 'OPEN', runId: null }]);
    const { notice, created } = await storeGuardrailNotice(store as never, TENANT, blocked());
    expect(created).toBe(true);
    expect(notice.runId).toBe('run-1');
  });

  it('the same block seen twice (watcher, then drained evaluation) is stored once', async () => {
    const store = noticeStore([{ id: X, tenantId: TENANT, status: 'RESOLVED', runId: null, resolvedAt: new Date('2026-10-17T16:14:45Z') }]);
    const first = await storeGuardrailNotice(store as never, TENANT, blocked());
    const again = await storeGuardrailNotice(store as never, TENANT, blocked());
    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.notice.id).toBe(first.notice.id);
  });

  it('a notice of THIS run is idempotent as before (open, acknowledged, or resolved after the block)', async () => {
    for (const row of [
      { id: X, tenantId: TENANT, status: 'OPEN', runId: 'run-1' },
      { id: X, tenantId: TENANT, status: 'ACKNOWLEDGED', runId: 'run-1' },
      { id: X, tenantId: TENANT, status: 'RESOLVED', runId: 'run-1', resolvedAt: new Date('2026-10-17T16:20:00Z') },
    ]) {
      const store = noticeStore([row]);
      const result = await storeGuardrailNotice(store as never, TENANT, blocked());
      expect(result).toMatchObject({ created: false });
      expect(result.notice.id).toBe(X);
    }
  });

  it('the paused run re-blocking its own step AFTER the resolution (round 2) gets a fresh notice each round', async () => {
    const store = noticeStore([{ id: X, tenantId: TENANT, status: 'RESOLVED', runId: 'run-1', resolvedAt: new Date('2026-10-17T16:18:00Z') }]);
    const round2 = await storeGuardrailNotice(store as never, TENANT, blocked({ occurredAt: '2026-10-17T16:19:00.000Z' }));
    expect(round2.created).toBe(true);
    Object.assign(store.rows.get(round2.notice.id)!, { status: 'RESOLVED', resolvedAt: new Date('2026-10-17T16:20:00Z') });
    const round3 = await storeGuardrailNotice(store as never, TENANT, blocked({ occurredAt: '2026-10-17T16:21:00.000Z' }));
    expect(round3.created).toBe(true);
    expect(new Set([X, round2.notice.id, round3.notice.id]).size).toBe(3);
    expect(pausedOnNoticeIdOf(round3.notice)).toBe(X);
  });

  it('a block outside a run, or a warning, is never derived (live re-screens keep folding into one notice)', async () => {
    const resolved = { id: X, tenantId: TENANT, status: 'RESOLVED', runId: null, resolvedAt: new Date('2026-10-17T16:14:45Z') };
    const live = await storeGuardrailNotice(noticeStore([resolved]) as never, TENANT, blocked({ runId: undefined, nodeId: undefined }));
    expect(live).toMatchObject({ created: false });
    const warning = await storeGuardrailNotice(noticeStore([resolved]) as never, TENANT, blocked({ type: 'guardrail.warning', action: 'warn' }));
    expect(warning).toMatchObject({ created: false });
  });

  it('the run scope can come from the caller when the notice itself carries none (the run watcher knows its run)', async () => {
    const store = noticeStore([{ id: X, tenantId: TENANT, status: 'RESOLVED', runId: null, resolvedAt: new Date('2026-10-17T16:14:45Z') }]);
    const { notice, created } = await storeGuardrailNotice(store as never, TENANT, blocked({ runId: undefined }), { runId: 'run-1' });
    expect(created).toBe(true);
    expect(notice.runId).toBe('run-1');
  });
});

function makeHolds(opts: { status?: ConsultationStatus; seed?: StoredRow[]; metadata?: Record<string, unknown> } = {}) {
  const row = {
    id: CID,
    tenantId: TENANT,
    status: opts.status ?? ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.SUMMARIZING,
    processingReason: null,
    closedReason: null,
    currentEncounterSeq: 1,
    version: 4,
    metadata: opts.metadata ?? null,
  };
  const consultations = {
    findByIdOrNull: vi.fn(async () => ({ ...row })),
    setProcessing: vi.fn(async () => true),
  };
  const notices = noticeStore(opts.seed);
  const events = { publish: vi.fn(async () => ({})) };
  const lifecycle = {
    pause: vi.fn(async () => ({ status: 'PAUSED', version: 5 })),
    start: vi.fn(async () => ({ status: 'RECORDING', version: 6 })),
  };
  const store = new Map<string, unknown>();
  const cls = {
    run: vi.fn(async (fn: () => unknown) => fn()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key: string) => store.get(key)),
  };
  const service = new GuardrailHoldService(
    consultations as never,
    notices as never,
    { emit: vi.fn() } as never,
    cls as never,
    undefined,
    events as never,
    lifecycle as never,
  );
  return { service, consultations, notices, events, lifecycle };
}

describe('GuardrailHoldService — the RCA: a final-note run blocked on a notice the clinician already resolved', () => {
  it('enters the hold on a run-scoped notice, so processing shows the hold (AWAITING_REVIEW / GUARDRAIL_HOLD), not SUMMARIZING', async () => {
    const h = makeHolds({ seed: [{ id: X, tenantId: TENANT, status: 'RESOLVED', runId: null, resolvedAt: new Date('2026-10-17T16:14:45Z') }] });
    const entry = await h.service.enterGuardrailHold(TENANT, CID, blocked());
    expect(entry).not.toBeNull();
    expect(entry!.noticeId).not.toBe(X);
    expect(h.consultations.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.AWAITING_REVIEW, { reason: 'GUARDRAIL_HOLD' }, undefined);
  });
});

describe('GuardrailHoldService — one lifecycle frame per hold entry', () => {
  it('a RECORDING consultation: the pause carries the notice pointer and no second processing_changed frame follows', async () => {
    const h = makeHolds({ status: ConsultationStatus.RECORDING });
    const entry = await h.service.enterGuardrailHold(TENANT, CID, blocked({ runId: undefined, nodeId: undefined }));
    expect(entry).toMatchObject({ paused: true, noticeId: X });
    expect(h.lifecycle.pause).toHaveBeenCalledWith(CID, { reason: 'guardrail_hold', noticeId: X });
    expect(h.events.publish).not.toHaveBeenCalled();
  });

  it('a consultation that is not recording still gets the processing_changed frame', async () => {
    const h = makeHolds({ status: ConsultationStatus.STOPPED });
    await h.service.enterGuardrailHold(TENANT, CID, blocked({ runId: undefined, nodeId: undefined }));
    expect(h.lifecycle.pause).not.toHaveBeenCalled();
    expect(h.events.publish).toHaveBeenCalledTimes(1);
  });
});

describe('GuardrailHoldService.resumeCaptureAfterRelease', () => {
  it('restarts the capture a hold paused', async () => {
    const h = makeHolds({ status: ConsultationStatus.PAUSED, metadata: { [GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY]: true } });
    expect(await h.service.resumeCaptureAfterRelease(TENANT, CID)).toBe(true);
    expect(h.lifecycle.start).toHaveBeenCalledWith(CID);
  });

  it('never restarts a clinician`s own pause, or a consultation that is no longer paused', async () => {
    const own = makeHolds({ status: ConsultationStatus.PAUSED });
    expect(await own.service.resumeCaptureAfterRelease(TENANT, CID)).toBe(false);
    const stopped = makeHolds({ status: ConsultationStatus.STOPPED, metadata: { [GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY]: true } });
    expect(await stopped.service.resumeCaptureAfterRelease(TENANT, CID)).toBe(false);
    expect(own.lifecycle.start).not.toHaveBeenCalled();
    expect(stopped.lifecycle.start).not.toHaveBeenCalled();
  });

  it('never throws (a refused start is logged; the release stands)', async () => {
    const h = makeHolds({ status: ConsultationStatus.PAUSED, metadata: { [GUARDRAIL_HOLD_PAUSED_CAPTURE_KEY]: true } });
    h.lifecycle.start.mockRejectedValueOnce(new Error('409'));
    await expect(h.service.resumeCaptureAfterRelease(TENANT, CID)).resolves.toBe(false);
  });
});
