/**
 * TASK-1102 (W0 Q1, OD-9) — the weekly regeneration runs per OWNER: one job per
 * (doctor, department profile), the general profile included. Harness from
 * `dna-regeneration.scheduler.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JobQueue } from '@arcaai/domains';
import { DnaRegenerationScheduler, isoWeekKey } from '../dna-regeneration.scheduler';

const TENANT = 'tenant-1';
const NOW = new Date('2026-10-05T02:00:00.000Z'); // Monday
const REPORT_AT = new Date('2026-09-28T02:00:00.000Z');

vi.mock('cron', async () => {
  const actual = await vi.importActual<typeof import('cron')>('cron');
  return {
    ...actual,
    CronJob: class {
      start = vi.fn();
      stop = vi.fn();
      constructor(public cronTime: string) {}
    },
  };
});

function setup(options: { settings?: Record<string, unknown>; spendable?: boolean } = {}) {
  const settings: Record<string, unknown> = {
    'dna-regen.enabled': true,
    'dna-regen.cron': '0 2 * * 1',
    'dna-regen.min-new-samples': 3,
    'dna-regen.job-delay-ms': 0,
    'consultation.appointmentDay.timeZone': 'UTC',
    ...options.settings,
  };
  const tenantSettings = { resolve: vi.fn((key: string) => ({ key, value: settings[key], source: 'tenant' })) };
  const appSettings = { getValueWithDefault: vi.fn(<T>(_k: string, d: T) => d) };
  const registry = {
    addCronJob: vi.fn(),
    getCronJob: vi.fn(() => {
      throw new Error('none');
    }),
    deleteCronJob: vi.fn(),
  };
  // doctor-noFeedback and doctor-below and doctor-ok and doctor-optout have reports; doctor-new has none.
  const DEPT_REPORT_AT = new Date('2026-09-21T02:00:00.000Z');
  const reportRepo = {
    findAll: vi.fn().mockResolvedValue([
      { id: 'r-gen', tenantId: TENANT, doctorId: 'doctor-ok', departmentId: null, createdAt: REPORT_AT },
      { id: 'r-surg', tenantId: TENANT, doctorId: 'doctor-ok', departmentId: 'dept-surg', createdAt: DEPT_REPORT_AT },
      // a legacy duplicate of the same owner must not double-queue
      { id: 'r-surg-dup', tenantId: TENANT, doctorId: 'doctor-ok', departmentId: 'dept-surg', createdAt: new Date('2026-09-14T02:00:00.000Z') },
    ]),
  };
  const counts: Record<string, number> = { 'doctor-nofeedback': 0, 'doctor-below': 2, 'doctor-ok': 3, 'doctor-optout': 5, 'doctor-new': 4 };
  const sampleRepo = {
    findDoctorIdsWithUnconsumedSince: vi.fn().mockResolvedValue(['doctor-ok', 'doctor-new']),
    countUnconsumedSince: vi.fn(async (_t: string, doctorId: string) => counts[doctorId] ?? 0),
  };
  const configResolver = {
    resolveEffectiveDnaStyleEnabled: vi.fn(async ({ doctorId }: { doctorId: string }) => ({ effective: doctorId !== 'doctor-optout' })),
  };
  const queued = new Map<string, unknown>();
  const queue = {
    add: vi.fn(async (_name: string, data: unknown, opts: { jobId: string }) => {
      queued.set(opts.jobId, data);
      return { id: opts.jobId };
    }),
    getJob: vi.fn(async (id: string) => (queued.has(id) ? { id } : null)),
  };
  const entitlements = {
    assertMeterQuota: vi.fn(async () => {
      if (options.spendable === false) throw new Error('quota exceeded');
    }),
  };
  const redisStore = new Map<string, string>();
  const redis = {
    get: vi.fn(async (k: string) => redisStore.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => void redisStore.set(k, v)),
  };
  const tenantRepo = { findAll: vi.fn().mockResolvedValue([{ id: TENANT }]) };

  const scheduler = new DnaRegenerationScheduler(
    appSettings as never,
    registry as never,
    reportRepo as never,
    queue as never,
    entitlements as never,
    undefined,
    sampleRepo as never,
    configResolver as never,
    tenantSettings as never,
    tenantRepo as never,
    redis as never,
  );
  return { scheduler, queue, sampleRepo, configResolver, redis, settings, reportRepo, tenantSettings, DEPT_REPORT_AT };
}

beforeEach(() => vi.clearAllMocks());

describe('DnaRegenerationScheduler.runForTenant — per (doctor, department)', () => {
  it('queues one job per owner: the general profile and each department profile', async () => {
    const { scheduler, queue } = setup();

    const result = await scheduler.runForTenant(TENANT, NOW);

    expect(result.queued).toBe(3);
    const payloads = queue.add.mock.calls.map(([, payload]) => payload as Record<string, unknown>);
    const forOk = payloads.filter((p) => p.doctorId === 'doctor-ok');
    expect(forOk).toHaveLength(2);
    expect(forOk.find((p) => p.departmentId === 'dept-surg')?.idempotencyKey).toBe('dna-regen:tenant-1:doctor-ok:dept-surg:2026-W41');
    // the general profile keeps the pre-1102 key and payload shape
    const general = forOk.find((p) => !('departmentId' in p));
    expect(general?.idempotencyKey).toBe('dna-regen:tenant-1:doctor-ok:2026-W41');
    // a never-reported clinician gets their general profile
    expect(payloads.find((p) => p.doctorId === 'doctor-new')).not.toHaveProperty('departmentId');
    expect(result.jobs).toEqual(expect.arrayContaining([expect.objectContaining({ doctorId: 'doctor-ok', departmentId: 'dept-surg' })]));
  });

  it("counts fresh samples since THAT owner's latest report", async () => {
    const { scheduler, sampleRepo, DEPT_REPORT_AT } = setup();

    await scheduler.runForTenant(TENANT, NOW);

    expect(sampleRepo.countUnconsumedSince).toHaveBeenCalledWith(TENANT, 'doctor-ok', REPORT_AT);
    expect(sampleRepo.countUnconsumedSince).toHaveBeenCalledWith(TENANT, 'doctor-ok', DEPT_REPORT_AT);
  });

  it('the department job asks the DNA gate for its department', async () => {
    const { scheduler, configResolver } = setup();

    await scheduler.runForTenant(TENANT, NOW);

    expect(configResolver.resolveEffectiveDnaStyleEnabled).toHaveBeenCalledWith({
      tenantId: TENANT,
      doctorId: 'doctor-ok',
      departmentId: 'dept-surg',
    });
    expect(configResolver.resolveEffectiveDnaStyleEnabled).toHaveBeenCalledWith({ tenantId: TENANT, doctorId: 'doctor-ok' });
  });

  it('a second run in the same week queues nothing new for either owner', async () => {
    const { scheduler, queue } = setup();
    await scheduler.runForTenant(TENANT, NOW);
    const second = await scheduler.runForTenant(TENANT, new Date(NOW.getTime() + 3_600_000));
    expect(queue.add).toHaveBeenCalledTimes(3);
    expect(second.queued).toBe(0);
  });
});
