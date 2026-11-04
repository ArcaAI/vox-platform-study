/**
 * TASK-1143 AC-1, AC-3, AC-7 — the active list of the working tenant.
 */
import { ForbiddenException } from '@nestjs/common';
import { SysEventType } from '@arcaai/domains';
import { CONSULTATION_LIVE_STATUSES } from '@arcaai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONSULTATION_LIVE_LIST_MAX, ConsultationLiveService } from '../consultation-live.service';

const TENANT = 'tenant-a';
const created = new Date('2026-11-04T09:00:00.000Z');
const updated = new Date('2026-11-04T09:45:00.000Z');

const row = (over: Record<string, unknown> = {}) => ({
  id: 'c-1',
  patientId: 'pt-1',
  doctorId: 'd-1',
  departmentId: 'dep-1',
  status: 'RECORDING',
  processing: 'IDLE',
  processingReason: null,
  currentEncounterSeq: 2,
  version: 4,
  createdAt: created,
  updatedAt: updated,
  metadata: null,
  Doctor: { id: 'd-1', username: 'drao', UserProfile: { firstName: 'Priya', lastName: 'Rao' } },
  Department: { id: 'dep-1', code: 'CARD', name: 'Cardiology' },
  ...over,
});

function make(options: { rows?: ReturnType<typeof row>[]; total?: number; tenantId?: string | null; user?: unknown; order?: string[] } = {}) {
  const rows = options.rows ?? [row()];
  const order = options.order ?? [];
  const reads = {
    listActive: vi.fn(async () => {
      order.push('rows');
      return rows;
    }),
    countActive: vi.fn(async () => options.total ?? rows.length),
    lastSegmentTimes: vi.fn(async () => new Map([['c-1', new Date('2026-11-04T09:58:00.000Z')]])),
    encounterCounts: vi.fn(async () => new Map([['c-1', 2]])),
    statusMoves: vi.fn(async () => [] as Array<{ consultationId: string; status: string; at: Date }>),
  };
  const access = { assertCanMonitor: vi.fn(async ({ tenantId }: { tenantId: string }) => tenantId) };
  const publisher = {
    currentLiveSeq: vi.fn(async () => {
      order.push('seq');
      return 41;
    }),
    subscribeTenant: vi.fn(() => 'stream'),
  };
  const settings = { resolveEffective: vi.fn(async () => ({ value: 240 })) };
  const eventEmitter = { emit: vi.fn() };
  const tenantId = options.tenantId === undefined ? TENANT : options.tenantId;
  const user = options.user === undefined ? { id: 'admin-1' } : options.user;
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? tenantId : key === 'user' ? user : undefined)) };
  const service = new ConsultationLiveService(reads as never, access as never, publisher as never, eventEmitter as never, cls as never, settings as never);
  return { service, reads, access, publisher, settings, eventEmitter };
}

const viewed = (emitter: { emit: ReturnType<typeof vi.fn> }) => emitter.emit.mock.calls.filter(([type]) => type === SysEventType.ResourceViewed);

beforeEach(() => vi.clearAllMocks());

describe('listActive', () => {
  it('reads every non-terminal status of the working tenant, bounded', async () => {
    const { service, reads } = make();
    await service.listActive();
    expect(reads.listActive).toHaveBeenCalledWith(TENANT, CONSULTATION_LIVE_STATUSES, CONSULTATION_LIVE_LIST_MAX);
    expect(reads.countActive).toHaveBeenCalledWith(TENANT, CONSULTATION_LIVE_STATUSES);
  });

  it('answers the row shape, with names as the admin list returns them', async () => {
    const { service } = make();
    const list = await service.listActive();
    expect(list.sessions[0]).toEqual({
      id: 'c-1',
      patientId: 'pt-1',
      doctorId: 'd-1',
      doctor: { id: 'd-1', username: 'drao', firstName: 'Priya', lastName: 'Rao' },
      departmentId: 'dep-1',
      department: { id: 'dep-1', code: 'CARD', name: 'Cardiology' },
      status: 'RECORDING',
      processing: 'IDLE',
      processingReason: null,
      encounterCount: 2,
      currentEncounterSeq: 2,
      version: 4,
      stateSince: updated.toISOString(),
      lastSegmentAt: '2026-11-04T09:58:00.000Z',
      governingRunStatus: null,
    });
  });

  describe('governingRunStatus (F1)', () => {
    const marker = (over: Record<string, unknown> = {}) => ({
      governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1', workflowDefinitionSlug: 'wf', ...over },
    });
    const statusOf = async (metadata: unknown) => (await make({ rows: [row({ metadata })] }).service.listActive()).sessions[0].governingRunStatus;

    it('is null when no tenant workflow governs the consultation', async () => {
      await expect(statusOf(null)).resolves.toBeNull();
      await expect(statusOf({ scheduling: 'x' })).resolves.toBeNull();
    });

    it('reads RUNNING before any outcome is stamped', async () => {
      await expect(statusOf(marker())).resolves.toBe('RUNNING');
    });

    it.each(['FAILED', 'TIMED_OUT', 'CANCELED', 'COMPLETED'])('reads the stamped outcome %s', async (runStatus) => {
      await expect(statusOf(marker({ runStatus }))).resolves.toBe(runStatus);
    });

    it('takes the status and nothing else from the metadata', async () => {
      const metadata = { ...marker({ runStatus: 'FAILED', terminalReason: 'chest pain' }), clientNote: 'Asha Menon' };
      const { service } = make({ rows: [row({ metadata })] });
      const list = await service.listActive();
      expect(JSON.stringify(list)).not.toMatch(/chest pain|Asha Menon|run-1/);
      expect(list.sessions[0]).not.toHaveProperty('metadata');
    });
  });

  it('reads the stream head BEFORE the rows, so a change between them is replayed rather than lost', async () => {
    const order: string[] = [];
    const { service } = make({ order });
    const list = await service.listActive();
    expect(list.seq).toBe(41);
    expect(order).toEqual(['seq', 'rows']);
  });

  it('batches the per-session reads: one query each, however many sessions', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => row({ id: `c-${i}` }));
    const { service, reads } = make({ rows });
    await service.listActive();
    const ids = rows.map((r) => r.id);
    expect(reads.lastSegmentTimes).toHaveBeenCalledTimes(1);
    expect(reads.lastSegmentTimes).toHaveBeenCalledWith(TENANT, ids);
    expect(reads.encounterCounts).toHaveBeenCalledTimes(1);
    expect(reads.encounterCounts).toHaveBeenCalledWith(TENANT, ids);
    expect(reads.statusMoves).toHaveBeenCalledTimes(1);
  });

  it('skips the per-session reads for an empty tenant', async () => {
    const { service, reads } = make({ rows: [] });
    const list = await service.listActive();
    expect(list).toMatchObject({ sessions: [], total: 0, truncated: false });
    expect(reads.lastSegmentTimes).not.toHaveBeenCalled();
    expect(reads.statusMoves).not.toHaveBeenCalled();
  });

  it('says when the cap cut the list', async () => {
    const { service } = make({ total: 700 });
    const list = await service.listActive();
    expect(list).toMatchObject({ total: 700, truncated: true });
  });

  it('reports the tenant`s threshold in milliseconds, resolved for the working tenant', async () => {
    const { service, settings } = make();
    const list = await service.listActive();
    expect(list.silentAfterMs).toBe(240_000);
    expect(settings.resolveEffective).toHaveBeenCalledWith('consultation.live.silentAfterSeconds', { tenantId: TENANT });
  });

  it('falls back to the default threshold when the setting cannot be read', async () => {
    const { service, settings } = make();
    settings.resolveEffective.mockRejectedValue(new Error('down'));
    expect((await service.listActive()).silentAfterMs).toBe(180_000);
  });

  it('answers null when a session has no segment yet', async () => {
    const { service, reads } = make();
    reads.lastSegmentTimes.mockResolvedValue(new Map());
    expect((await service.listActive()).sessions[0].lastSegmentAt).toBeNull();
  });
});

describe('stateSince', () => {
  it('walks back through the moves that left the status unchanged', async () => {
    const { service, reads } = make();
    reads.statusMoves.mockResolvedValue([
      { consultationId: 'c-1', status: 'RECORDING', at: new Date('2026-11-04T09:40:00.000Z') },
      { consultationId: 'c-1', status: 'RECORDING', at: new Date('2026-11-04T09:30:00.000Z') },
      { consultationId: 'c-1', status: 'PAUSED', at: new Date('2026-11-04T09:20:00.000Z') },
      { consultationId: 'c-1', status: 'RECORDING', at: new Date('2026-11-04T09:10:00.000Z') },
    ]);
    expect((await service.listActive()).sessions[0].stateSince).toBe('2026-11-04T09:30:00.000Z');
  });

  it('uses the row`s own time while the audit row of the newest move is still queued', async () => {
    const { service, reads } = make();
    reads.statusMoves.mockResolvedValue([{ consultationId: 'c-1', status: 'OPEN', at: new Date('2026-11-04T09:10:00.000Z') }]);
    expect((await service.listActive()).sessions[0].stateSince).toBe(updated.toISOString());
  });

  it('uses the creation time for an OPEN session with no audit row', async () => {
    const { service } = make({ rows: [row({ status: 'OPEN' })] });
    expect((await service.listActive()).sessions[0].stateSince).toBe(created.toISOString());
  });
});

describe('access and audit', () => {
  it('asserts access first, before anything is read', async () => {
    const { service, access, reads, publisher } = make();
    access.assertCanMonitor.mockRejectedValue(new ForbiddenException());
    await expect(service.listActive()).rejects.toBeInstanceOf(ForbiddenException);
    expect(reads.listActive).not.toHaveBeenCalled();
    expect(publisher.currentLiveSeq).not.toHaveBeenCalled();
  });

  it('passes the caller and the CLS tenant to the gate', async () => {
    const { service, access } = make();
    await service.listActive();
    expect(access.assertCanMonitor).toHaveBeenCalledWith(expect.objectContaining({ user: { id: 'admin-1' }, tenantId: TENANT }));
  });

  it('audits the read once, forced, with counts only', async () => {
    const { service, eventEmitter } = make();
    await service.listActive();
    const rows = viewed(eventEmitter);
    expect(rows).toHaveLength(1);
    const payload = rows[0][1] as { forceAuditLog: boolean; data: Record<string, unknown> };
    expect(payload.forceAuditLog).toBe(true);
    expect(payload.data).toEqual({ action: 'consultation_live_list_read', count: 1, total: 1 });
    expect(JSON.stringify(payload)).not.toMatch(/Priya|Rao|drao|pt-1/);
  });
});

describe('subscribe', () => {
  it('opens the stream of the working tenant', () => {
    const { service, publisher } = make();
    expect(service.subscribe(12)).toBe('stream');
    expect(publisher.subscribeTenant).toHaveBeenCalledWith(TENANT, 12);
  });

  it('never opens a stream with no working tenant', () => {
    const { service, publisher } = make({ tenantId: null });
    expect(() => service.subscribe()).toThrow();
    expect(publisher.subscribeTenant).not.toHaveBeenCalled();
  });
});
