/**
 * TASK-1103 T4 — `listConsultations` / `getPatientHistoryPaginated` for a NAMED clinician.
 *
 *  - OD-1 (a): a service account must name `clinicianUserId`; an API key acts for its bound user and
 *    may name another only when that user administers this tenant; a human never names anyone.
 *  - OD-2 (a): patient history is gated by the NAMED clinician's relationship with the patient.
 *  - F-4: the sharing gate OFF excludes shared-patient rows (the caller passes the gate in).
 *  - the validated query becomes ONE filter object the repository's shared WHERE builder takes.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { ConsultationService } from '../consultation.service';
import { encounterServiceDouble, lifecycleDouble } from './consultation-service.fixture';
import type { ListConsultationsQuery, PatientHistoryQuery } from '../dto/list-consultations.query';
import type { ClinicalCaller } from '../../summary/clinician-attribution';

const TENANT = 'tenant-1';
const ME = 'doctor-me';
const OTHER = 'doctor-other';
const SA: ClinicalCaller = { credentialClass: 'service-account', principalId: 'sa-1' };
const JWT: ClinicalCaller = { credentialClass: 'jwt', principalId: ME };
const keyFor = (boundUserId: string | null): ClinicalCaller => ({ credentialClass: 'api-key', principalId: 'key-1', boundUserId });

function row(id: string, overrides: Record<string, unknown> = {}): ConsultationEntity {
  return new ConsultationEntity({
    id,
    tenantId: TENANT,
    patientId: 'MRN-1',
    doctorId: OTHER,
    appointmentDate: new Date('2026-10-05'),
    departmentId: null,
    parentConsultationId: null,
    metadata: null,
    externalRef: null,
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.IDLE,
    currentEncounterSeq: 1,
    lastActivityAt: new Date('2026-10-05T08:00:00Z'),
    degradedReasons: [],
    createdAt: new Date('2026-10-05T08:00:00Z'),
    updatedAt: new Date('2026-10-05T08:00:00Z'),
    createdBy: OTHER,
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    version: 1,
    ...overrides,
  } as any);
}

const q = (o: Partial<ListConsultationsQuery> = {}) => ({ page: 1, limit: 10, ...o }) as ListConsultationsQuery;
const hq = (o: Partial<PatientHistoryQuery> = {}) => ({ page: 1, limit: 10, ...o }) as PatientHistoryQuery;

describe('ConsultationService list / history for a named clinician (TASK-1103)', () => {
  let consultationRepository: any;
  let userRoleAssignmentRepository: any;
  let userDepartmentRepository: any;
  let userRepository: any;
  let contextService: any;
  let emit: ReturnType<typeof vi.fn>;
  let members: Set<string>;
  let roles: Record<string, string[]>;

  const cls = {
    get: vi.fn((key: string) => {
      if (key === 'tenantId') return TENANT;
      if (key === 'user') return { id: ME, tenantId: TENANT };
      return null;
    }),
    set: vi.fn(),
  };

  const build = () => {
    const service = new ConsultationService(
      consultationRepository,
      {} as any,
      userRoleAssignmentRepository,
      userDepartmentRepository,
      userRepository,
      { emit } as any,
      cls as any,
      encounterServiceDouble(consultationRepository) as any,
      lifecycleDouble() as any,
      undefined, // entitlements
      undefined, // tenantSettings
      undefined, // workflowDispatchService
      undefined, // consentGrantService
      undefined, // workflowDefinitionRepository
      undefined, // policyEngine
      undefined, // contextSchemaService
      undefined, // userIdentityService
      undefined, // visitTypes
      contextService, // contextService
    );
    return service;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    emit = vi.fn();
    members = new Set([ME, OTHER]);
    roles = { [ME]: ['DOCTOR'] };
    consultationRepository = {
      findDistinctPatientIds: vi.fn(async () => ['MRN-1', 'MRN-2']),
      findListPage: vi.fn(async () => [row('c-1'), row('c-2')]),
      countList: vi.fn(async () => 2),
      count: vi.fn(async () => 1),
      findById: vi.fn(),
    };
    // Membership = an enabled role assignment AND a department in this tenant.
    userRoleAssignmentRepository = {
      findFirst: vi.fn(async ({ where }: any) => (members.has(where.userId) ? { id: `ura-${where.userId}` } : null)),
      findAll: vi.fn(async ({ where }: any) => (roles[where.userId] ?? []).map((name) => ({ Roles: [{ name }] }))),
    };
    userDepartmentRepository = { findFirst: vi.fn(async ({ where }: any) => (members.has(where.userId) ? { id: 'ud' } : null)) };
    userRepository = { findFirst: vi.fn(async () => null) };
    contextService = {
      noteSyncForConsultations: vi.fn(
        async () =>
          new Map([
            [
              'c-1',
              {
                contextItemId: 'note-1',
                versionNumber: 3,
                targets: [{ target: 'behive', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00.000Z', externalRef: 'CN-1' }],
              },
            ],
          ]),
      ),
    };
  });

  // ─── OD-1: who the list is for ──────────────────────────────────

  describe('the acting clinician', () => {
    it('a service account that names nobody is 400 CLINICIAN_REQUIRED, before any read', async () => {
      const err = await build()
        .listConsultations(q(), { caller: SA, sharingEnabled: true })
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'CLINICIAN_REQUIRED' });
      expect(consultationRepository.findListPage).not.toHaveBeenCalled();
    });

    it('a service account lists exactly what the NAMED clinician would see', async () => {
      await build().listConsultations(q({ clinicianUserId: OTHER }), { caller: SA, sharingEnabled: true });
      expect(consultationRepository.findDistinctPatientIds).toHaveBeenCalledWith(TENANT, OTHER);
      expect(consultationRepository.findListPage.mock.calls[0][0].scope).toEqual({
        tenantId: TENANT,
        access: { doctorId: OTHER, sharedPatientIds: ['MRN-1', 'MRN-2'] },
      });
    });

    it('a service account naming a clinician outside the tenant is 404', async () => {
      members.delete(OTHER);
      await expect(build().listConsultations(q({ clinicianUserId: OTHER }), { caller: SA, sharingEnabled: true })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(consultationRepository.findListPage).not.toHaveBeenCalled();
    });

    it('a human JWT that names anyone (even itself) is 400 CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER', async () => {
      for (const named of [OTHER, ME]) {
        const err = await build()
          .listConsultations(q({ clinicianUserId: named }), { caller: JWT, sharingEnabled: true })
          .catch((e) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect(err.getResponse()).toMatchObject({ code: 'CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER' });
      }
    });

    it('a human JWT lists as itself; an absent caller is a human JWT', async () => {
      await build().listConsultations(q(), { caller: JWT, sharingEnabled: true });
      await build().listConsultations(q(), { sharingEnabled: true });
      for (const call of consultationRepository.findListPage.mock.calls) expect(call[0].scope.access.doctorId).toBe(ME);
    });

    it('an API key acts for its bound user', async () => {
      await build().listConsultations(q(), { caller: keyFor(ME), sharingEnabled: true });
      expect(consultationRepository.findListPage.mock.calls[0][0].scope.access.doctorId).toBe(ME);
      await build().listConsultations(q({ clinicianUserId: ME }), { caller: keyFor(ME), sharingEnabled: true });
      expect(consultationRepository.findListPage.mock.calls[1][0].scope.access.doctorId).toBe(ME);
    });

    it('an API key naming ANOTHER clinician is 400 CLINICIAN_NOT_ALLOWED unless its bound human administers this tenant', async () => {
      const err = await build()
        .listConsultations(q({ clinicianUserId: OTHER }), { caller: keyFor(ME), sharingEnabled: true })
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'CLINICIAN_NOT_ALLOWED' });

      roles[ME] = ['TENANT_ADMIN'];
      await build().listConsultations(q({ clinicianUserId: OTHER }), { caller: keyFor(ME), sharingEnabled: true });
      expect(consultationRepository.findListPage.mock.calls[0][0].scope.access.doctorId).toBe(OTHER);
    });

    it('an admin-bound API key naming a clinician outside the tenant is 404', async () => {
      roles[ME] = ['SUPER_ADMIN'];
      members.delete(OTHER);
      await expect(build().listConsultations(q({ clinicianUserId: OTHER }), { caller: keyFor(ME), sharingEnabled: true })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    // W2 review — the legacy `doctorId` query param is accepted for back-compat and IGNORED: it never
    // widens or moves the scope, for a human or for an API key.
    it('a legacy doctorId=OTHER is ignored: a JWT and an API key still list only their own scope', async () => {
      await build().listConsultations(q({ doctorId: OTHER } as any), { caller: JWT, sharingEnabled: true });
      await build().listConsultations(q({ doctorId: OTHER } as any), { caller: keyFor(ME), sharingEnabled: true });
      expect(consultationRepository.findListPage).toHaveBeenCalledTimes(2);
      for (const [call] of consultationRepository.findListPage.mock.calls) {
        expect(call.scope.access.doctorId).toBe(ME);
        expect(JSON.stringify(call.filter ?? {})).not.toContain(OTHER);
      }
      for (const [call] of consultationRepository.countList.mock.calls) expect(call.scope.access.doctorId).toBe(ME);
      expect(consultationRepository.findDistinctPatientIds).not.toHaveBeenCalledWith(TENANT, OTHER);
    });

    it('an UNBOUND API key names nobody by default: 400 CLINICIAN_REQUIRED', async () => {
      const err = await build()
        .listConsultations(q(), { caller: keyFor(null), sharingEnabled: true })
        .catch((e) => e);
      expect(err.getResponse()).toMatchObject({ code: 'CLINICIAN_REQUIRED' });
    });
  });

  // ─── F-4: the sharing gate ──────────────────────────────────────

  it('sharing gate OFF: shared-patient rows are excluded (no shared-patient read at all)', async () => {
    await build().listConsultations(q({ clinicianUserId: OTHER }), { caller: SA, sharingEnabled: false });
    expect(consultationRepository.findDistinctPatientIds).not.toHaveBeenCalled();
    const scope = consultationRepository.findListPage.mock.calls[0][0].scope;
    expect(scope.access).toEqual({ doctorId: OTHER, sharedPatientIds: [] });
    expect(consultationRepository.countList.mock.calls[0][0].scope).toEqual(scope);
  });

  // ─── the filter shape ───────────────────────────────────────────

  it('every query field becomes ONE filter, passed identically to the page and the count', async () => {
    await build().listConsultations(
      q({
        clinicianUserId: OTHER,
        patientId: 'MRN-1',
        from: '2026-01-01',
        to: '2026-01-31',
        departmentId: 'dept-1',
        status: [ConsultationStatus.STOPPED],
        processing: ConsultationProcessing.IDLE,
        visitType: 'revisit',
        q: 'card',
        sort: 'departmentName:asc',
        page: 2,
        limit: 25,
      }),
      { caller: SA, sharingEnabled: true },
    );
    const page = consultationRepository.findListPage.mock.calls[0][0];
    const count = consultationRepository.countList.mock.calls[0][0];
    expect(page.filter).toEqual({
      patientId: 'MRN-1',
      from: new Date('2026-01-01T00:00:00.000Z'),
      to: new Date('2026-01-31T00:00:00.000Z'),
      departmentId: 'dept-1',
      status: [ConsultationStatus.STOPPED],
      processing: ConsultationProcessing.IDLE,
      visitType: 'revisit',
      q: 'card',
    });
    expect(count.filter).toEqual(page.filter);
    expect(count.scope).toEqual(page.scope);
    expect(page.sort).toEqual({ field: 'departmentName', direction: 'asc' });
    expect(page.page).toBe(2);
    expect(page.limit).toBe(25);
  });

  it('no sort: the repository default (appointmentDate desc) applies', async () => {
    await build().listConsultations(q(), { caller: JWT, sharingEnabled: true });
    expect(consultationRepository.findListPage.mock.calls[0][0].sort).toBeUndefined();
  });

  it('from > to is 400 DATE_RANGE_INVALID (in-process callers too, not only the pipe)', async () => {
    const err = await build()
      .listConsultations(q({ from: '2026-02-01', to: '2026-01-01' }), { caller: JWT, sharingEnabled: true })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: 'DATE_RANGE_INVALID' });
  });

  it('an unlisted sort field is 400 (visitType is not server-sortable, OD-4 b)', async () => {
    await expect(build().listConsultations(q({ sort: 'visitType:asc' }), { caller: JWT, sharingEnabled: true })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('page/limit are bounded: limit above 100 is clamped, page below 1 reads page 1', async () => {
    const page = await build().listConsultations(q({ page: 0, limit: 500 }), { caller: JWT, sharingEnabled: true });
    expect(consultationRepository.findListPage.mock.calls[0][0]).toMatchObject({ page: 1, limit: 100 });
    expect(page).toMatchObject({ page: 1, limit: 100 });
  });

  // ─── the answer ─────────────────────────────────────────────────

  it('answers the page with count, and noteSync per row (null when the row has no note)', async () => {
    const page = await build().listConsultations(q({ clinicianUserId: OTHER }), { caller: SA, sharingEnabled: true });
    expect(page.count).toBe(2);
    expect(page.data.map((r) => r.id)).toEqual(['c-1', 'c-2']);
    expect(contextService.noteSyncForConsultations).toHaveBeenCalledWith(['c-1', 'c-2']);
    expect(page.data[0].noteSync).toEqual({
      contextItemId: 'note-1',
      versionNumber: 3,
      targets: [{ target: 'behive', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00.000Z', externalRef: 'CN-1' }],
    });
    expect(page.data[1].noteSync).toBeNull();
  });

  // W2 review — `noteSync` is decoration: a failed note/tag read must not fail the whole page.
  it('a failing noteSync read answers the page with noteSync: null on every row (list)', async () => {
    contextService.noteSyncForConsultations.mockRejectedValue(new Error('tag read failed'));
    const page = await build().listConsultations(q(), { caller: JWT, sharingEnabled: true });
    expect(page.data.map((r) => r.id)).toEqual(['c-1', 'c-2']);
    expect(page.data.every((r) => r.noteSync === null)).toBe(true);
  });

  it('a failing noteSync read answers the page with noteSync: null on every row (patient history)', async () => {
    contextService.noteSyncForConsultations.mockRejectedValue(new Error('note-ref read failed'));
    const page = await build().getPatientHistoryPaginated('MRN-1', hq(), { caller: JWT });
    expect(page.data).toHaveLength(2);
    expect(page.data.every((r) => r.noteSync === null)).toBe(true);
  });

  it('an empty page is data: [], count: 0', async () => {
    consultationRepository.findListPage.mockResolvedValue([]);
    consultationRepository.countList.mockResolvedValue(0);
    const page = await build().listConsultations(q(), { caller: JWT, sharingEnabled: true });
    expect(page).toMatchObject({ data: [], count: 0 });
  });

  it('the view event never carries q (it may hold a patient name) — only its length', async () => {
    await build().listConsultations(q({ q: 'Smith' }), { caller: JWT, sharingEnabled: true });
    const payloads = JSON.stringify(emit.mock.calls);
    expect(payloads).not.toContain('Smith');
    expect(payloads).toContain('"qLength":5');
  });

  // ─── OD-2: patient history, gated by the NAMED clinician ────────

  describe('getPatientHistoryPaginated', () => {
    it('a service account must name the clinician', async () => {
      const err = await build()
        .getPatientHistoryPaginated('MRN-1', hq(), { caller: SA })
        .catch((e) => e);
      expect(err.getResponse()).toMatchObject({ code: 'CLINICIAN_REQUIRED' });
    });

    it('the relationship checked is the NAMED clinician`s, then the tenant-wide patient history is read', async () => {
      const page = await build().getPatientHistoryPaginated('MRN-1', hq({ clinicianUserId: OTHER, status: [ConsultationStatus.APPROVED] }), {
        caller: SA,
      });
      expect(consultationRepository.count).toHaveBeenCalledWith({ filters: { tenantId: TENANT, doctorId: OTHER, patientId: 'MRN-1' } });
      const call = consultationRepository.findListPage.mock.calls[0][0];
      expect(call.scope).toEqual({ tenantId: TENANT });
      expect(call.filter).toEqual({ patientId: 'MRN-1', status: [ConsultationStatus.APPROVED] });
      expect(consultationRepository.countList.mock.calls[0][0]).toEqual({ scope: call.scope, filter: call.filter });
      expect(page.data[0].noteSync).toBeTruthy();
    });

    it('a named clinician with no relationship to the patient is refused (403, the existing posture)', async () => {
      consultationRepository.count.mockResolvedValue(0);
      await expect(build().getPatientHistoryPaginated('MRN-1', hq({ clinicianUserId: OTHER }), { caller: SA })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(consultationRepository.findListPage).not.toHaveBeenCalled();
    });

    it('a clinician outside the tenant is 404', async () => {
      members.delete(OTHER);
      await expect(build().getPatientHistoryPaginated('MRN-1', hq({ clinicianUserId: OTHER }), { caller: SA })).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('a human JWT is its own clinician', async () => {
      await build().getPatientHistoryPaginated('MRN-1', hq(), { caller: JWT });
      expect(consultationRepository.count).toHaveBeenCalledWith({ filters: { tenantId: TENANT, doctorId: ME, patientId: 'MRN-1' } });
    });
  });
});
