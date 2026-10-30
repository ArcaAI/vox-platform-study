/**
 * TASK-1102 (W0 Q1) — the memory summary is ONE row per clinician even when the clinician holds a
 * general profile and department profiles; its `latestReportId` is the GENERAL profile (the one
 * every department without its own falls back to), and `lastReportAt` the newest of them.
 * Harness from `dna-memory-admin.service.task1034.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DnaMemoryAdminService } from '../dna-memory-admin.service';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';

const sampleRepo = {
  findPaginated: vi.fn(),
  summarizeByDoctor: vi.fn(),
  findById: vi.fn(),
  softDelete: vi.fn(),
  decryptText: vi.fn(async (_s: unknown, buf: Buffer) => buf.toString('utf8')),
};
const reportRepo = { findAll: vi.fn() };
const userRepo = { findAll: vi.fn(), findFirst: vi.fn() };
const profileRepo = { findAll: vi.fn() };
const uraRepo = { findFirst: vi.fn() };
const udRepo = { findFirst: vi.fn() };
const scheduler = { getConfig: vi.fn(), nextRunAt: vi.fn(), getLastRun: vi.fn(), runForTenant: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const cls = {
  get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'admin-1', roles: ['TENANT_ADMIN'] } : undefined)),
  set: vi.fn(),
};
const secrets = { encrypt: vi.fn(), decrypt: vi.fn() };
const redactor = { redact: vi.fn(async (t: string) => t.replace('Jane Doe', '[NAME]')) };
const configResolver = { resolveEffectiveDnaStyleEnabled: vi.fn().mockResolvedValue({ effective: true }) };
const settingsWrite = { write: vi.fn().mockResolvedValue({}), getBackingRowVersion: vi.fn().mockResolvedValue(0) };

const make = () =>
  new DnaMemoryAdminService(
    sampleRepo as never,
    reportRepo as never,
    userRepo as never,
    profileRepo as never,
    uraRepo as never,
    udRepo as never,
    scheduler as never,
    eventEmitter as never,
    cls as never,
    secrets as never,
    redactor as never,
    configResolver as never,
    settingsWrite as never,
  );

beforeEach(() => vi.clearAllMocks());

describe('memory summary — department profiles (TASK-1102)', () => {
  it('one row per clinician; the general profile is the latest report id', async () => {
    sampleRepo.summarizeByDoctor.mockResolvedValue([
      { doctorId: DOCTOR, total: 1, unconsumed: 1, bySource: { EDIT: 1, SIGNOFF: 0, INGEST: 0 }, lastSampleAt: new Date('2026-09-03T00:00:00Z') },
    ]);
    reportRepo.findAll.mockResolvedValue([
      { id: 'r-gen', doctorId: DOCTOR, departmentId: null, createdAt: new Date('2026-09-01T00:00:00Z') },
      { id: 'r-surg', doctorId: DOCTOR, departmentId: 'dept-surg', createdAt: new Date('2026-09-02T00:00:00Z') },
    ]);
    userRepo.findAll.mockResolvedValue([{ id: DOCTOR, username: 'dr.one' }]);
    profileRepo.findAll.mockResolvedValue([]);

    const rows = await make().getMemorySummary();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ doctorId: DOCTOR, latestReportId: 'r-gen', lastReportAt: '2026-09-02T00:00:00.000Z' });
  });

  it('a clinician with department profiles only reports the newest one', async () => {
    sampleRepo.summarizeByDoctor.mockResolvedValue([]);
    reportRepo.findAll.mockResolvedValue([
      { id: 'r-surg', doctorId: DOCTOR, departmentId: 'dept-surg', createdAt: new Date('2026-09-02T00:00:00Z') },
      { id: 'r-derm', doctorId: DOCTOR, departmentId: 'dept-derm', createdAt: new Date('2026-09-04T00:00:00Z') },
    ]);
    userRepo.findAll.mockResolvedValue([]);
    profileRepo.findAll.mockResolvedValue([]);

    const rows = await make().getMemorySummary();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ latestReportId: 'r-derm', lastReportAt: '2026-09-04T00:00:00.000Z' });
  });
});
