/**
 * TASK-1102 (AC-8, AC-9, W0 Q1) — the department-aware paths of DnaWritingStyleService:
 * the sync style accessor goes through the tier chain, generate/ingest carry a department,
 * and set-default demotes within ONE (doctor, department) owner.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { JobQueue, ResourceStatusType } from '@arcaai/domains';

import { DnaWritingStyleService } from '../dna-writing-style.service';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';

describe('DnaWritingStyleService — TASK-1102 department-aware paths', () => {
  let reportRepo: Record<string, ReturnType<typeof vi.fn>>;
  let userDepartmentRepo: { findFirst: ReturnType<typeof vi.fn>; findAll: ReturnType<typeof vi.fn> };
  let queue: { add: ReturnType<typeof vi.fn>; getJob: ReturnType<typeof vi.fn> };
  let cls: { get: ReturnType<typeof vi.fn> };
  let events: { emit: ReturnType<typeof vi.fn> };
  let configResolver: { resolveEffectiveDnaStyleEnabled: ReturnType<typeof vi.fn>; resolveEffectiveDnaRedactionEnabled: ReturnType<typeof vi.fn> };
  let resolver: { resolveWritingStyle: ReturnType<typeof vi.fn> };
  let consultationRepo: { findByIdOrNull: ReturnType<typeof vi.fn> };
  let service: DnaWritingStyleService;

  beforeEach(() => {
    reportRepo = {
      findById: vi.fn(),
      findLatestForDoctor: vi.fn(),
      update: vi.fn(async (_id: string, entity: unknown) => entity),
      updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
      decryptFieldsFromEntity: vi.fn(),
    };
    userDepartmentRepo = {
      // membership guard (assertUserBelongsToTenant)
      findFirst: vi.fn(async () => ({ id: 'ud-1', userId: DOCTOR, tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED })),
      // department membership for the `departmentId` option
      findAll: vi.fn(async ({ filters }: { filters: { departmentId?: string } }) =>
        filters.departmentId === 'dept-surg' ? [{ id: 'ud-1', userId: DOCTOR, departmentId: 'dept-surg', tenantId: TENANT }] : [],
      ),
    };
    queue = { add: vi.fn(async () => ({ id: 'job' })), getJob: vi.fn(async () => null) };
    cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: DOCTOR } : null)) };
    events = { emit: vi.fn() };
    configResolver = {
      resolveEffectiveDnaStyleEnabled: vi.fn(async () => ({ effective: true, tenantEnabled: true, doctorToggle: null, doctorPreferenceVersion: 0 })),
      resolveEffectiveDnaRedactionEnabled: vi.fn(async () => ({ effective: true })),
    };
    resolver = {
      resolveWritingStyle: vi.fn(async () => ({
        resolvedFrom: 'department',
        profileKind: 'house',
        profileId: 'hs-1',
        styleText: 'Surgery voice',
        rulesText: null,
        rulesOnly: false,
      })),
    };
    consultationRepo = {
      findByIdOrNull: vi.fn(async (id: string) => (id === 'c-1' ? { id, tenantId: TENANT, departmentId: 'dept-surg', doctorId: DOCTOR } : null)),
    };

    service = new DnaWritingStyleService(
      reportRepo as never,
      { findAll: vi.fn(async () => []), create: vi.fn() } as never,
      {} as never,
      { findFirst: vi.fn(async () => ({ id: 'ura-1', userId: DOCTOR, tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED })) } as never,
      userDepartmentRepo as never,
      { findFirst: vi.fn(async () => ({ id: DOCTOR, isServiceAccount: false })), findById: vi.fn() } as never,
      queue as never,
      events as never,
      cls as never,
      { baseClient: { $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb({ tx: true })) } } as never,
      configResolver as never,
      { encrypt: vi.fn(), decrypt: vi.fn() } as never,
      undefined, // userSettingsRepository
      undefined, // entitlements
      undefined, // billing
      undefined, // usageLedgerService
      undefined, // memoryStore
      undefined, // confirmations
      resolver as never,
      consultationRepo as never,
    );
  });

  describe('getEffectiveStyleText — the sync path resolves through the tier chain (AC-9)', () => {
    it('applies the chain with the consultation subject and BOTH gates, like the async path (W4 A3)', async () => {
      const text = await service.getEffectiveStyleText(DOCTOR, TENANT, { consultationId: 'c-1' });

      expect(text).toBe('Surgery voice');
      const gateContext = { tenantId: TENANT, departmentId: 'dept-surg', doctorId: DOCTOR };
      expect(configResolver.resolveEffectiveDnaStyleEnabled).toHaveBeenCalledWith(gateContext);
      expect(configResolver.resolveEffectiveDnaRedactionEnabled).toHaveBeenCalledWith(gateContext);
      expect(resolver.resolveWritingStyle).toHaveBeenCalledWith(
        expect.objectContaining({ consultationId: 'c-1', tenantId: TENANT, doctorId: DOCTOR, departmentId: 'dept-surg' }),
        { styleOn: true, redactionOn: true },
      );
      // the latest-report shortcut is gone: the chain decides
      expect(reportRepo.findLatestForDoctor).not.toHaveBeenCalled();
    });

    it("W4 A3 — keys on the CONSULTATION's doctor, not the caller", async () => {
      consultationRepo.findByIdOrNull.mockResolvedValue({ id: 'c-1', tenantId: TENANT, departmentId: 'dept-surg', doctorId: 'doctor-owner' });

      await service.getEffectiveStyleText(DOCTOR, TENANT, { consultationId: 'c-1' });

      expect(configResolver.resolveEffectiveDnaStyleEnabled).toHaveBeenCalledWith({
        tenantId: TENANT,
        departmentId: 'dept-surg',
        doctorId: 'doctor-owner',
      });
      expect(resolver.resolveWritingStyle).toHaveBeenCalledWith(expect.objectContaining({ doctorId: 'doctor-owner' }), expect.anything());
    });

    it('W4 A3 — redaction gate off ⇒ the walk sees redactionOn: false (same as async)', async () => {
      configResolver.resolveEffectiveDnaRedactionEnabled.mockResolvedValue({ effective: false });

      await service.getEffectiveStyleText(DOCTOR, TENANT, { consultationId: 'c-1' });

      expect(resolver.resolveWritingStyle).toHaveBeenCalledWith(expect.anything(), { styleOn: true, redactionOn: false });
    });

    it("another tenant's consultation contributes no department", async () => {
      consultationRepo.findByIdOrNull.mockResolvedValue({ id: 'c-x', tenantId: 'tenant-2', departmentId: 'dept-foreign', doctorId: DOCTOR });

      await service.getEffectiveStyleText(DOCTOR, TENANT, { consultationId: 'c-x' });

      expect(resolver.resolveWritingStyle).toHaveBeenCalledWith(expect.objectContaining({ departmentId: null }), expect.anything());
    });

    it('no consultation ⇒ no department (doctor general → tenant)', async () => {
      await service.getEffectiveStyleText(DOCTOR, TENANT);

      expect(resolver.resolveWritingStyle).toHaveBeenCalledWith(expect.objectContaining({ departmentId: null, doctorId: DOCTOR }), {
        styleOn: true,
        redactionOn: true,
      });
    });

    it('style gate off ⇒ null without resolving', async () => {
      configResolver.resolveEffectiveDnaStyleEnabled.mockResolvedValue({
        effective: false,
        tenantEnabled: false,
        doctorToggle: null,
        doctorPreferenceVersion: 0,
      });

      await expect(service.getEffectiveStyleText(DOCTOR, TENANT)).resolves.toBeNull();
      expect(resolver.resolveWritingStyle).not.toHaveBeenCalled();
    });

    it('nothing resolved ⇒ null', async () => {
      resolver.resolveWritingStyle.mockResolvedValue({
        resolvedFrom: 'none',
        profileKind: null,
        profileId: null,
        styleText: null,
        rulesText: null,
        rulesOnly: false,
      });

      await expect(service.getEffectiveStyleText(DOCTOR, TENANT)).resolves.toBeNull();
    });
  });

  describe('generate / ingest accept an optional departmentId', () => {
    it('generate carries the department onto the job payload', async () => {
      await service.generateDnaReport(DOCTOR, { departmentId: 'dept-surg' });

      expect(queue.add).toHaveBeenCalledWith(
        JobQueue.GenerateDnaReport,
        expect.objectContaining({ doctorId: DOCTOR, departmentId: 'dept-surg' }),
        expect.anything(),
      );
    });

    it('generate without a department keeps the payload shape (general profile)', async () => {
      await service.generateDnaReport(DOCTOR, {});

      expect(queue.add.mock.calls[0][1]).not.toHaveProperty('departmentId');
    });

    it("generate with a department that is not one of the doctor's is 400 DEPARTMENT_NOT_ASSIGNED, nothing queued", async () => {
      const failure = service.generateDnaReport(DOCTOR, { departmentId: 'dept-derm' });

      await expect(failure).rejects.toThrow(BadRequestException);
      await expect(failure).rejects.toMatchObject({ response: expect.objectContaining({ code: 'DEPARTMENT_NOT_ASSIGNED' }) });
      expect(queue.add).not.toHaveBeenCalled();
    });

    it("ingest with a department that is not one of the doctor's is 400 DEPARTMENT_NOT_ASSIGNED", async () => {
      const failure = service.ingestWritingSamples(
        { clinicianUserId: DOCTOR, departmentId: 'dept-derm', items: [{ text: 'note', writtenAt: '2026-10-01T00:00:00Z' }] } as never,
        { credentialClass: 'service-account', principalId: 'sa-1' } as never,
      );

      await expect(failure).rejects.toMatchObject({ response: expect.objectContaining({ code: 'DEPARTMENT_NOT_ASSIGNED' }) });
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('ingest carries the department onto the job payload', async () => {
      await service.ingestWritingSamples(
        { clinicianUserId: DOCTOR, departmentId: 'dept-surg', items: [{ text: 'note', writtenAt: '2026-10-01T00:00:00Z' }] } as never,
        { credentialClass: 'service-account', principalId: 'sa-1' } as never,
      );

      expect(queue.add).toHaveBeenCalledWith(JobQueue.GenerateDnaReport, expect.objectContaining({ departmentId: 'dept-surg' }), expect.anything());
    });
  });

  describe('setDefaultReport demotes within one (doctor, department) owner', () => {
    const entity = (id: string, departmentId: string | null, isLatest: boolean) => ({
      id,
      tenantId: TENANT,
      doctorId: DOCTOR,
      departmentId,
      isLatest,
      version: 2,
      currentVersionNumber: 1,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-01T00:00:00Z'),
      markAsLatest: vi.fn(),
      unmarkAsLatest: vi.fn(),
    });

    it("promoting a Surgery report demotes the doctor's latest SURGERY report, not the general one", async () => {
      reportRepo.findById.mockResolvedValue(entity('rep-old-surg', 'dept-surg', false));
      reportRepo.findLatestForDoctor.mockImplementation(async (_doctor: string, departmentId: string | null = null) =>
        departmentId === 'dept-surg' ? entity('rep-cur-surg', 'dept-surg', true) : entity('rep-general', null, true),
      );

      await service.setDefaultReport('rep-old-surg');

      expect(reportRepo.findLatestForDoctor).toHaveBeenCalledWith(DOCTOR, 'dept-surg');
      expect(reportRepo.update).toHaveBeenCalledWith('rep-cur-surg', expect.anything(), { tx: true });
      expect(reportRepo.update).not.toHaveBeenCalledWith('rep-general', expect.anything(), expect.anything());
    });
    it('W4 A5 — demote and promote run in ONE transaction (a failed promotion rolls the demote back)', async () => {
      reportRepo.findById.mockResolvedValue(entity('rep-old-surg', 'dept-surg', false));
      reportRepo.findLatestForDoctor.mockResolvedValue(entity('rep-cur-surg', 'dept-surg', true));

      await service.setDefaultReport('rep-old-surg');
      expect(reportRepo.update).toHaveBeenCalledWith('rep-cur-surg', expect.anything(), { tx: true });
      expect(reportRepo.update).toHaveBeenCalledWith('rep-old-surg', expect.anything(), { tx: true });

      await service.setDefaultReport('rep-old-surg', 2);
      expect(reportRepo.updateWithVersion).toHaveBeenCalledWith('rep-old-surg', expect.anything(), 2, { tx: true });
    });
  });
});
