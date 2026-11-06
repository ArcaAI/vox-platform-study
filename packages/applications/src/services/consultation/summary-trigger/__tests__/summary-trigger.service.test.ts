/**
 * TASK-1101 T2 / T2d (AC-2, AC-13) — the summary-trigger cascade, department → tenant → SYSTEM →
 * code default, plus the stamp reader, the OD-4 refusal and the per-stateKey release.
 */
import { ConflictException } from '@nestjs/common';
import { SummaryTriggerMode } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { TenantSettingsService } from '../../../settings-registry/tenant-settings.service';
import { CONSULTATION_SUMMARY_TRIGGER_KEY } from '../../../settings-registry/descriptors/consultation-summary-trigger.descriptors';
import { SummaryTriggerService } from '../summary-trigger.service';
import { CONSULTATION_NOT_STOPPED, readSummaryTriggerStamp, summaryReleaseKey } from '../summary-trigger';

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const DEPT = 'dept-1';

function build(opts: {
  platform?: unknown;
  tenant?: unknown;
  department?: { tenantId: string; summaryTrigger: SummaryTriggerMode | null } | null;
  departmentThrows?: boolean;
  redis?: Map<string, string> | null;
  consultation?: { id: string; version: number; metadata: Record<string, unknown> | null };
}) {
  const appSettings = {
    getValueFromCache: vi.fn((key: string) => (key === CONSULTATION_SUMMARY_TRIGGER_KEY ? (opts.platform ?? null) : null)),
    getTenantValueFromCache: vi.fn((tenantId: string, key: string) =>
      tenantId === TENANT && key === CONSULTATION_SUMMARY_TRIGGER_KEY ? (opts.tenant ?? null) : null,
    ),
  };
  const tenantSettings = new TenantSettingsService(appSettings as never);
  const departmentRepository = {
    findByIdOrNull: vi.fn(async (id: string) => {
      if (opts.departmentThrows) throw new Error('db down');
      return opts.department && id === DEPT ? { id, ...opts.department } : null;
    }),
  };
  const row = opts.consultation ?? { id: 'c-1', version: 3, metadata: { clientKey: 'kept' } };
  const consultationRepository = {
    findByIdOrNull: vi.fn(async () => ({ ...row, metadata: row.metadata })),
    updateWithVersion: vi.fn(async () => ({})),
  };
  const store = opts.redis === null ? null : (opts.redis ?? new Map<string, string>());
  const redis = store
    ? {
        get: vi.fn(async (key: string) => store.get(key) ?? null),
        setex: vi.fn(async (key: string, _ttl: number, value: string) => {
          store.set(key, value);
        }),
      }
    : undefined;
  const service = new SummaryTriggerService(departmentRepository as never, tenantSettings, consultationRepository as never, redis as never);
  return { service, departmentRepository, consultationRepository, redis, store };
}

describe('TASK-1101 T2 — department → tenant → SYSTEM → code default', () => {
  it('a department MANUAL beats a tenant auto_on_stop', async () => {
    const { service } = build({ tenant: 'auto_on_stop', department: { tenantId: TENANT, summaryTrigger: SummaryTriggerMode.MANUAL } });
    await expect(service.resolve({ tenantId: TENANT, departmentId: DEPT })).resolves.toEqual({ mode: 'manual', source: 'department' });
  });

  it('a department AUTO_ON_STOP beats a tenant manual', async () => {
    const { service } = build({ tenant: 'manual', department: { tenantId: TENANT, summaryTrigger: SummaryTriggerMode.AUTO_ON_STOP } });
    await expect(service.resolve({ tenantId: TENANT, departmentId: DEPT })).resolves.toEqual({ mode: 'auto_on_stop', source: 'department' });
  });

  it('a department with no opinion (null) leads to the tenant row', async () => {
    const { service } = build({ tenant: 'auto_on_stop', platform: 'manual', department: { tenantId: TENANT, summaryTrigger: null } });
    await expect(service.resolve({ tenantId: TENANT, departmentId: DEPT })).resolves.toEqual({ mode: 'auto_on_stop', source: 'tenant' });
  });

  it('no department at all reads the tenant row', async () => {
    const { service, departmentRepository } = build({ tenant: 'auto_on_stop' });
    await expect(service.resolve({ tenantId: TENANT, departmentId: null })).resolves.toEqual({ mode: 'auto_on_stop', source: 'tenant' });
    expect(departmentRepository.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('a department read failure propagates (failMode covers an ABSENT value only)', async () => {
    const { service } = build({ tenant: 'auto_on_stop', departmentThrows: true });
    await expect(service.resolve({ tenantId: TENANT, departmentId: DEPT })).rejects.toThrow('db down');
  });

  it("another tenant's department is no opinion — never consulted", async () => {
    const { service } = build({ tenant: 'manual', department: { tenantId: OTHER_TENANT, summaryTrigger: SummaryTriggerMode.AUTO_ON_STOP } });
    await expect(service.resolve({ tenantId: TENANT, departmentId: DEPT })).resolves.toEqual({ mode: 'manual', source: 'tenant' });
  });

  it('an invalid stored value serves the code default (open-to-default)', async () => {
    const { service } = build({ tenant: 'sometimes' });
    await expect(service.resolve({ tenantId: TENANT })).resolves.toEqual({ mode: 'manual', source: 'code-default' });
  });
});

describe('TASK-1101 T2d — default flip (AC-13)', () => {
  it('a tenant with no row and the SYSTEM row present resolves { manual, system }', async () => {
    const { service } = build({ platform: 'manual' });
    await expect(service.resolve({ tenantId: TENANT })).resolves.toEqual({ mode: 'manual', source: 'system' });
  });

  it('both absent resolves { manual, code-default }', async () => {
    const { service } = build({});
    await expect(service.resolve({ tenantId: TENANT })).resolves.toEqual({ mode: 'manual', source: 'code-default' });
  });
});

describe('TASK-1101 — the stamp and the effective mode', () => {
  it('reads a stamp written at open and ignores a malformed one', () => {
    expect(readSummaryTriggerStamp({ summaryTrigger: { mode: 'auto_on_stop', source: 'department', resolvedAt: 'x' } })).toEqual({
      mode: 'auto_on_stop',
      source: 'department',
    });
    expect(readSummaryTriggerStamp({ summaryTrigger: { mode: 'sometimes', source: 'tenant' } })).toBeNull();
    expect(readSummaryTriggerStamp(null)).toBeNull();
  });

  it('a stamped consultation keeps its stamp even when the cascade now says otherwise', async () => {
    const { service } = build({ tenant: 'manual' });
    await expect(
      service.effectiveFor({
        tenantId: TENANT,
        departmentId: null,
        metadata: { summaryTrigger: { mode: 'auto_on_stop', source: 'tenant', resolvedAt: 'x' } },
      }),
    ).resolves.toEqual({ mode: 'auto_on_stop', source: 'tenant' });
  });

  it('an unstamped consultation resolves live', async () => {
    const { service } = build({ platform: 'manual' });
    await expect(service.effectiveFor({ tenantId: TENANT, departmentId: null, metadata: null })).resolves.toEqual({
      mode: 'manual',
      source: 'system',
    });
  });
});

describe('TASK-1101 OD-4 — assertRequestable', () => {
  const manual = { summaryTrigger: { mode: 'manual', source: 'system', resolvedAt: 'x' } };
  const auto = { summaryTrigger: { mode: 'auto_on_stop', source: 'tenant', resolvedAt: 'x' } };

  it.each(['OPEN', 'RECORDING', 'PAUSED'])('manual + %s → 409 CONSULTATION_NOT_STOPPED', async (status) => {
    const { service } = build({});
    const refusal = await service.assertRequestable({ tenantId: TENANT, departmentId: null, status, metadata: manual }).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({ code: CONSULTATION_NOT_STOPPED });
  });

  it('manual + STOPPED passes', async () => {
    const { service } = build({});
    await expect(service.assertRequestable({ tenantId: TENANT, departmentId: null, status: 'STOPPED', metadata: manual })).resolves.toBeUndefined();
  });

  // BUG-009 OD-B — the note on a locked consultation is never replaced, so the job would be thrown
  // away. Refused in either trigger mode, with the codes every other content write answers.
  it.each([
    ['APPROVED', 'CONSULTATION_APPROVED'],
    ['CLOSED_COMPLETE', 'CONSULTATION_APPROVED'],
    ['CLOSED_INCOMPLETE', 'CONSULTATION_CLOSED'],
  ])('%s → 409 %s in both trigger modes', async (status, code) => {
    const { service } = build({});
    for (const metadata of [manual, auto]) {
      const refusal = await service.assertRequestable({ tenantId: TENANT, departmentId: null, status, metadata }).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(ConflictException);
      expect((refusal as ConflictException).getResponse()).toMatchObject({ code, status });
    }
  });

  it('auto_on_stop + OPEN passes (unchanged)', async () => {
    const { service } = build({});
    await expect(service.assertRequestable({ tenantId: TENANT, departmentId: null, status: 'OPEN', metadata: auto })).resolves.toBeUndefined();
  });
});

describe('TASK-1101 — the per-stateKey release', () => {
  it('a release names its transcript state and run; another state or run stays held', async () => {
    const { service, store } = build({});
    await service.release('c-1', { stateKey: 'ft-1:v2', runId: 'run-1' });
    expect(JSON.parse(store!.get(summaryReleaseKey('c-1'))!)).toMatchObject({ stateKey: 'ft-1:v2', runId: 'run-1', trigger: 'MANUAL_REQUEST' });

    const consultation = { id: 'c-1', metadata: null };
    await expect(service.isReleased(consultation, { stateKey: 'ft-1:v2', runId: 'run-1' })).resolves.toBe(true);
    await expect(service.isReleased(consultation, { stateKey: 'ft-1:v3', runId: 'run-1' })).resolves.toBe(false);
    await expect(service.isReleased(consultation, { stateKey: 'ft-1:v2', runId: 'run-2' })).resolves.toBe(false);
  });

  it('writes a durable copy on the consultation metadata, keeping what else it holds', async () => {
    const { service, consultationRepository } = build({});
    await service.release('c-1', { stateKey: 'ft-1:v2', runId: 'run-1' });
    expect(consultationRepository.updateWithVersion).toHaveBeenCalledWith(
      'c-1',
      expect.objectContaining({
        metadata: expect.objectContaining({ clientKey: 'kept', summaryRelease: expect.objectContaining({ stateKey: 'ft-1:v2', runId: 'run-1' }) }),
      }),
      3,
    );
  });

  it('reads the durable copy when Redis has none', async () => {
    const { service } = build({ redis: null });
    const consultation = {
      id: 'c-1',
      metadata: { summaryRelease: { trigger: 'MANUAL_REQUEST', stateKey: 'ft-1:v2', runId: 'run-1', releasedAt: 'x' } },
    };
    await expect(service.isReleased(consultation, { stateKey: 'ft-1:v2', runId: 'run-1' })).resolves.toBe(true);
    await expect(service.isReleased(consultation, { stateKey: 'ft-1:v1', runId: 'run-1' })).resolves.toBe(false);
  });

  it('nothing released → held', async () => {
    const { service } = build({});
    await expect(service.isReleased({ id: 'c-1', metadata: null }, { stateKey: 'ft-1:v1' })).resolves.toBe(false);
  });
});

describe('TASK-1101 AC-11 — the manual request is recorded', () => {
  it("stamps trigger 'MANUAL_REQUEST' with the job on the consultation", async () => {
    const { service, consultationRepository } = build({});
    await service.recordManualRequest('c-1', { jobId: 'job-1' });
    expect(consultationRepository.updateWithVersion).toHaveBeenCalledWith(
      'c-1',
      expect.objectContaining({
        metadata: expect.objectContaining({ summaryRequest: expect.objectContaining({ trigger: 'MANUAL_REQUEST', jobId: 'job-1' }) }),
      }),
      3,
    );
  });
});
