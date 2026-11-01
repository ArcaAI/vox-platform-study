import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { ConsultationController } from '../consultation.controller';

// ─── Test Fixtures ──────────────────────────────────────────────────────────

const DOCTOR_A = 'doctor-a-id';

/**
 * TASK-972 Lane 4 — the three finish-half handlers take the Express request so they can tell an
 * API key from a human JWT (`ConsultationController.callerOf`). These fixtures exercise the
 * HUMAN path, so the stand-in carries no principal and `callerOf` falls back to CLS, which is
 * what the in-process/no-HTTP-layer path does. The API-key and service-account classes are
 * covered by `consultation.controller.finish-plane.task972.test.ts`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a bare Express stand-in; the handlers read only the three auth fields
const NO_PRINCIPAL_REQ = {} as any;
const DOCTOR_B = 'doctor-b-id';
const TENANT_ID = 'tenant-1';
const PATIENT_SHARED = 'patient-shared';
const PATIENT_UNRELATED = 'patient-unrelated';
const CONSULTATION_OWN = 'consult-own';
const CONSULTATION_OTHER = 'consult-other';
const CONSULTATION_MISSING = 'consult-missing';

function makeConsultation(overrides: Record<string, unknown> = {}) {
  return {
    id: CONSULTATION_OWN,
    doctorId: DOCTOR_A,
    patientId: PATIENT_SHARED,
    tenantId: TENANT_ID,
    appointmentDate: '2026-03-01',
    ...overrides,
  };
}

// ─── Mock Factories ─────────────────────────────────────────────────────────

function createMockConsultationService() {
  return {
    getById: vi.fn(),
    getByIdWithRelations: vi.fn(),
    getOrCreate: vi.fn(),
    listConsultations: vi.fn(),
    getPatientHistoryPaginated: vi.fn(),
    getByPatientAndDate: vi.fn(),
    getConsultationChain: vi.fn(),
    doctorHasPatientRelationship: vi.fn(),
    primeConsultation: vi.fn(),
    closeConsultation: vi.fn(),
    reopenConsultation: vi.fn(),
    updateConsultation: vi.fn(),
  };
}

function createMockContextService() {
  return {
    addContext: vi.fn(),
    addAudioRecording: vi.fn(),
    getAudioRecordings: vi.fn(),
    getContextItems: vi.fn(),
    getSharedContext: vi.fn(),
    getTranscriptions: vi.fn(),
    updateContext: vi.fn(),
    deleteContext: vi.fn(),
    getVersionHistory: vi.fn(),
    getVersion: vi.fn(),
    getAggregateNamedEntities: vi.fn(),
  };
}

function createMockSummaryService() {
  return {
    getSummaries: vi.fn(),
    generatePreSummary: vi.fn(),
    getLatestSummary: vi.fn(),
    getLatestPreSummary: vi.fn(),
    updateSummary: vi.fn(),
    extractEntities: vi.fn(),
    approveSummary: vi.fn(),
    getSummaryProvenance: vi.fn(),
  };
}

function createMockChainSummaryService() {
  return { generateComprehensiveSummary: vi.fn() };
}

function createMockJobService() {
  return {
    createSummaryJob: vi.fn(),
    createPreSummaryJob: vi.fn(),
  };
}

function createMockTimelineService() {
  return { getTimeline: vi.fn() };
}

function createMockCls(userId: string | null = DOCTOR_A, tenantId: string | null = TENANT_ID, ability?: unknown) {
  return {
    get: vi.fn((key: string) => {
      if (key === 'user') return userId ? { id: userId, tenantId } : null;
      if (key === 'tenantId') return tenantId;
      if (key === 'userAbility') return ability ?? undefined;
      return undefined;
    }),
  };
}

function createMockPolicyEngine(canResult = false, cannotResult = true) {
  return {
    can: vi.fn().mockReturnValue(canResult),
    cannot: vi.fn().mockReturnValue(cannotResult),
    buildAbility: vi.fn(),
    getAccessibleBy: vi.fn(),
    getPermittedFields: vi.fn(),
  };
}

/**
 * TASK-932 S2-4 — the sharing flag resolves through the settings-registry
 * cascade (tenant row → SYSTEM row → descriptor default), not through a raw
 * `GlobalSettingRepository.findAll` in the controller (a rule-05 violation).
 *
 * `TenantSettingsService.resolve` is SYNCHRONOUS — it reads the AppSettings
 * in-memory cache and does no I/O — which is why `isSharingEnabled` no longer
 * needs to be awaited. `source` is carried because the real resolver reports
 * which tier answered; nothing here asserts on it, but a fixture that omitted
 * it would let a consumer of that field pass against a shape the runtime never
 * produces.
 */
function createMockTenantSettings(sharingEnabled = true) {
  return {
    resolve: vi.fn().mockReturnValue({ key: 'enable-consultation-sharing', value: sharingEnabled, source: 'tenant' }),
  };
}

function buildController(
  overrides: {
    userId?: string | null;
    tenantId?: string | null;
    ability?: unknown;
    sharingEnabled?: boolean;
    policyCanRead?: boolean;
    policyCanManage?: boolean;
  } = {},
) {
  const {
    userId = DOCTOR_A,
    tenantId = TENANT_ID,
    ability = { can: vi.fn() },
    sharingEnabled = true,
    policyCanRead = false,
    policyCanManage = false,
  } = overrides;

  const consultationService = createMockConsultationService();
  const contextService = createMockContextService();
  const summaryService = createMockSummaryService();
  const chainSummaryService = createMockChainSummaryService();
  const jobService = createMockJobService();
  const timelineService = createMockTimelineService();
  const cls = createMockCls(userId, tenantId, ability);
  const policyEngine = createMockPolicyEngine();
  policyEngine.can.mockImplementation((_ability: unknown, action: string) => {
    if (action === 'read') return policyCanRead;
    if (action === 'manage') return policyCanManage;
    return false;
  });
  const tenantSettings = createMockTenantSettings(sharingEnabled);
  const lifecycleService = {
    approve: vi.fn().mockResolvedValue({ approval: { approvedBy: DOCTOR_A, approvedAt: '2026-06-14T00:00:00.000Z' } }),
  };

  const controller = new ConsultationController(
    consultationService as any,
    contextService as any,
    summaryService as any,
    chainSummaryService as any,
    jobService as any,
    {} as any, // noteGenerationService
    timelineService as any,
    cls as any,
    policyEngine as any,
    tenantSettings as any,
    // Labelled to match the constructor positionally. These were bare `{} as any`
    // placeholders, so when `harnessLiveAssistService` was inserted mid-list the
    // arity silently drifted and only `tsc` noticed — the count is the contract.
    {} as any, // tagService
    {} as any, // liveDocumentationService
    {} as any, // highlightService
    {} as any, // harnessProgressService
    {} as any, // harnessAssuranceService
    {} as any, // harnessLiveAssistService
    {} as any, // redisSubscriber
    {} as any, // loopContextSignalService
    {} as any, // documentSectionService
    lifecycleService as any,
  );

  return {
    controller,
    lifecycleService,
    consultationService,
    contextService,
    summaryService,
    chainSummaryService,
    jobService,
    timelineService,
    cls,
    policyEngine,
    tenantSettings,
  };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe('ConsultationController', () => {
  // ═══════════════════════════════════════════════════════════════════════
  // getDoctorId — user context extraction
  // ═══════════════════════════════════════════════════════════════════════

  describe('getDoctorId (user context)', () => {
    it('should throw UnauthorizedException when user context is null', async () => {
      const { controller, consultationService } = buildController({ userId: null });
      consultationService.getOrCreate.mockResolvedValue(makeConsultation());

      await expect(controller.open({ patientId: PATIENT_SHARED } as any)).rejects.toThrow(UnauthorizedException);
    });

    it('should extract doctorId from CLS user context', async () => {
      const { controller, consultationService } = buildController({ userId: DOCTOR_A });
      consultationService.getOrCreate.mockResolvedValue(makeConsultation());

      await controller.open({ patientId: PATIENT_SHARED } as any);

      expect(consultationService.getOrCreate).toHaveBeenCalledWith(expect.anything(), DOCTOR_A);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // verifyConsultationAccess — two-layer READ access
  // ═══════════════════════════════════════════════════════════════════════

  describe('verifyConsultationAccess (READ)', () => {
    it('should throw NotFoundException when consultation does not exist', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getById.mockResolvedValue(null);

      await expect(controller.getById(CONSULTATION_MISSING)).rejects.toThrow(NotFoundException);
    });

    describe('Layer 1: owner check', () => {
      it('should allow access when caller is the assigned doctor', async () => {
        const { controller, consultationService } = buildController();
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        consultationService.getByIdWithRelations.mockResolvedValue(consultation);

        const result = await controller.getById(CONSULTATION_OWN);

        expect(result).toEqual(consultation);
      });
    });

    describe('Layer 1b: CASL ability bypass', () => {
      it('should allow access when CASL grants read permission (e.g., tenant-admin)', async () => {
        const { controller, consultationService, policyEngine } = buildController({
          userId: DOCTOR_B,
          policyCanRead: true,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        consultationService.getByIdWithRelations.mockResolvedValue(consultation);

        const result = await controller.getById(CONSULTATION_OWN);

        expect(result).toEqual(consultation);
        expect(policyEngine.can).toHaveBeenCalledWith(expect.anything(), 'read', 'Consultation', expect.objectContaining({ tenantId: TENANT_ID }));
      });
    });

    describe('Layer 2: shared-patient fallback', () => {
      it('should allow access when sharing is enabled and doctor has shared patient', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          sharingEnabled: true,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A, patientId: PATIENT_SHARED });
        consultationService.getById.mockResolvedValue(consultation);
        consultationService.getByIdWithRelations.mockResolvedValue(consultation);
        consultationService.doctorHasPatientRelationship.mockResolvedValue(true);

        const result = await controller.getById(CONSULTATION_OWN);

        expect(result).toEqual(consultation);
        expect(consultationService.doctorHasPatientRelationship).toHaveBeenCalledWith(DOCTOR_B, PATIENT_SHARED, TENANT_ID);
      });

      it('should deny access when sharing is enabled but doctor has no shared patient', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          sharingEnabled: true,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A, patientId: PATIENT_UNRELATED });
        consultationService.getById.mockResolvedValue(consultation);
        consultationService.doctorHasPatientRelationship.mockResolvedValue(false);

        await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
      });

      it('should deny access when sharing is disabled even if doctor has shared patient', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          sharingEnabled: false,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);

        await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
        expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
      });
    });

    describe('edge cases', () => {
      it('should deny access when no ability is set and sharing is disabled', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          ability: undefined,
          sharingEnabled: false,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);

        await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
      });

      it('should default to sharing CLOSED when the settings resolver throws (fail-closed)', async () => {
        const { controller, consultationService, tenantSettings } = buildController({
          userId: DOCTOR_B,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        consultationService.getByIdWithRelations.mockResolvedValue(consultation);
        consultationService.doctorHasPatientRelationship.mockResolvedValue(true);
        tenantSettings.resolve.mockImplementation(() => {
          throw new Error('settings cache not initialised');
        });

        await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
        expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
      });

      it('should deny access when tenantId is null and sharing check runs', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          tenantId: null,
          sharingEnabled: true,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);

        await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
      });
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // verifyConsultationOwnership — WRITE access
  // ═══════════════════════════════════════════════════════════════════════

  describe('verifyConsultationOwnership (WRITE)', () => {
    it('should throw NotFoundException when consultation does not exist', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getById.mockResolvedValue(null);

      await expect(controller.addContext(CONSULTATION_MISSING, {} as any)).rejects.toThrow(NotFoundException);
    });

    describe('Layer 1: owner check', () => {
      it('should allow mutation when caller is the assigned doctor', async () => {
        const { controller, consultationService, contextService } = buildController();
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        contextService.addContext.mockResolvedValue({ id: 'ctx-1' });

        const result = await controller.addContext(CONSULTATION_OWN, {} as any);

        expect(result).toEqual({ id: 'ctx-1' });
      });

      it('Threads the X-Context-Schema-Version header to the context service as contextSchemaVersionId', async () => {
        const { controller, consultationService, contextService } = buildController();
        consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
        contextService.addContext.mockResolvedValue({ id: 'ctx-1' });

        await controller.addContext(CONSULTATION_OWN, { kindKey: 'intake', payload: {} } as any, 'version-3');

        expect(contextService.addContext).toHaveBeenCalledWith(CONSULTATION_OWN, { kindKey: 'intake', payload: {} }, 'version-3');
      });

      it('With no header, passes `undefined` through unchanged (back-compat)', async () => {
        const { controller, consultationService, contextService } = buildController();
        consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
        contextService.addContext.mockResolvedValue({ id: 'ctx-1' });

        await controller.addContext(CONSULTATION_OWN, {} as any);

        expect(contextService.addContext).toHaveBeenCalledWith(CONSULTATION_OWN, {}, undefined);
      });

      it('deleteContext soft-deletes via the context service when caller is the owner', async () => {
        const { controller, consultationService, contextService } = buildController();
        consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
        contextService.deleteContext.mockResolvedValue(undefined);

        const result = await controller.deleteContext(CONSULTATION_OWN, 'ctx-1');

        expect(contextService.deleteContext).toHaveBeenCalledWith('ctx-1');
        expect(result).toEqual({ ok: true });
      });

      it('addRecording threads raw/processed media ids to the context service', async () => {
        const { controller, consultationService, contextService } = buildController();
        consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
        contextService.addAudioRecording.mockResolvedValue({ id: 'ctx-audio-1' });

        const request = { mediaId: 'm-primary', rawMediaId: 'm-raw', processedMediaId: 'm-processed' } as any;
        const result = await controller.addRecording(CONSULTATION_OWN, request);

        expect(result).toEqual({ id: 'ctx-audio-1' });
        expect(contextService.addAudioRecording).toHaveBeenCalledWith(CONSULTATION_OWN, request);
      });

      it('getRecordings returns the recordings list for an authorized reader', async () => {
        const { controller, consultationService, contextService } = buildController();
        consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
        contextService.getAudioRecordings.mockResolvedValue([{ id: 'ar-1' }, { id: 'ar-2' }]);

        const result = await controller.getRecordings(CONSULTATION_OWN);

        expect(result).toEqual([{ id: 'ar-1' }, { id: 'ar-2' }]);
        expect(contextService.getAudioRecordings).toHaveBeenCalledWith(CONSULTATION_OWN);
      });
    });

    describe('Layer 1b: CASL manage bypass', () => {
      it('should allow mutation when CASL grants manage permission (e.g., tenant-admin)', async () => {
        const { controller, consultationService, contextService, policyEngine } = buildController({
          userId: DOCTOR_B,
          policyCanManage: true,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        contextService.addContext.mockResolvedValue({ id: 'ctx-1' });

        const result = await controller.addContext(CONSULTATION_OWN, {} as any);

        expect(result).toEqual({ id: 'ctx-1' });
        expect(policyEngine.can).toHaveBeenCalledWith(expect.anything(), 'manage', 'Consultation', expect.objectContaining({ tenantId: TENANT_ID }));
      });
    });

    describe('shared-patient doctors NEVER get write access', () => {
      it('should deny mutation even when doctor has shared patient and sharing is enabled', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          sharingEnabled: true,
          policyCanManage: false,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        consultationService.doctorHasPatientRelationship.mockResolvedValue(true);

        await expect(controller.addContext(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
        await expect(controller.addContext(CONSULTATION_OWN, {} as any)).rejects.toThrow('Only the assigned doctor can modify this consultation');
      });

      it('should deny mutation when non-owner has no CASL manage permission', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          policyCanManage: false,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);

        await expect(controller.updateContext(CONSULTATION_OWN, 'ctx-1', {} as any, undefined)).rejects.toThrow(ForbiddenException);
      });
    });

    describe('edge cases', () => {
      it('should deny mutation when no ability is set and caller is not owner', async () => {
        const { controller, consultationService } = buildController({
          userId: DOCTOR_B,
          ability: undefined,
        });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);

        await expect(controller.addContext(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
      });
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // verifyPatientAccess — patient-level data
  // ═══════════════════════════════════════════════════════════════════════

  // TASK-1103 (OD-2 a): patient HISTORY no longer runs this controller-side gate — the service
  // resolves the acting clinician (a service account names one) and checks THAT clinician's
  // relationship (`consultation.controller.list.task1103.test.ts`, services lane T4). The date-scoped
  // view below still uses `verifyPatientAccess`, so these cases now drive it through that route.
  describe('verifyPatientAccess', () => {
    it('should allow access when doctor has relationship with patient', async () => {
      const { controller, consultationService } = buildController();
      consultationService.doctorHasPatientRelationship.mockResolvedValue(true);
      consultationService.getByPatientAndDate.mockResolvedValue([]);

      const result = await controller.getByPatientAndDate(PATIENT_SHARED, '2026-03-01');

      expect(result).toEqual([]);
      expect(consultationService.doctorHasPatientRelationship).toHaveBeenCalledWith(DOCTOR_A, PATIENT_SHARED, TENANT_ID);
    });

    it('should deny access when doctor has no relationship with patient', async () => {
      const { controller, consultationService } = buildController();
      consultationService.doctorHasPatientRelationship.mockResolvedValue(false);

      await expect(controller.getByPatientAndDate(PATIENT_UNRELATED, '2026-03-01')).rejects.toThrow(ForbiddenException);
    });

    it('should deny access when tenantId is empty', async () => {
      const { controller, consultationService } = buildController({ tenantId: null });
      consultationService.doctorHasPatientRelationship.mockResolvedValue(false);

      await expect(controller.getByPatientAndDate(PATIENT_SHARED, '2026-03-01')).rejects.toThrow(ForbiddenException);
    });

    it('patient history delegates the relationship gate to the service, with the caller', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getPatientHistoryPaginated.mockResolvedValue({ data: [], count: 0, page: 1, limit: 10 });

      await controller.getPatientHistory(PATIENT_SHARED, { page: 1, limit: 10 } as any);

      expect(consultationService.getPatientHistoryPaginated).toHaveBeenCalledWith(
        PATIENT_SHARED,
        { page: 1, limit: 10 },
        { caller: { credentialClass: 'jwt', principalId: DOCTOR_A } },
      );
      expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // isSharingEnabled — feature flag
  // ═══════════════════════════════════════════════════════════════════════

  describe('isSharingEnabled (feature flag)', () => {
    it('should return false when tenantId is null', async () => {
      const { controller, consultationService } = buildController({
        userId: DOCTOR_B,
        tenantId: null,
      });
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);

      await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('grants the shared-patient fallback when the cascade resolves TRUE, and asks about the caller own tenant', async () => {
      const { controller, consultationService, tenantSettings } = buildController({
        userId: DOCTOR_B,
        sharingEnabled: true,
      });
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);
      consultationService.getByIdWithRelations.mockResolvedValue(consultation);
      consultationService.doctorHasPatientRelationship.mockResolvedValue(true);

      await controller.getById(CONSULTATION_OWN);

      expect(consultationService.doctorHasPatientRelationship).toHaveBeenCalled();
      // The cascade is asked about the REQUEST's tenant. Passing `null` (or
      // another tenant) would resolve the platform lane instead, and one
      // tenant's sharing decision would answer for everybody.
      expect(tenantSettings.resolve).toHaveBeenCalledWith('enable-consultation-sharing', TENANT_ID);
    });

    it('refuses when the cascade resolves FALSE — a tenant that turned sharing off', async () => {
      const { controller, consultationService } = buildController({
        userId: DOCTOR_B,
        sharingEnabled: false,
      });
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);

      await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
      expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
    });

    /**
     * TASK-932 S2-4 — READ THIS BEFORE CHANGING EITHER OF THE NEXT TWO.
     *
     * The controller used to answer FALSE for a missing row AND for a failed
     * lookup, calling both "default-CLOSED". Those are two different questions
     * and the cascade separates them, exactly as `SettingDescriptor.failMode`
     * declares:
     *
     *   ABSENCE  — no tenant row and no SYSTEM row — is answered by the
     *              descriptor default, which is TRUE. That is not a loosening
     *              slipped in sideways: every seeded tenant carries an explicit
     *              `'true'` row today, and OD-1 removes those clones precisely
     *              so tenants inherit this default instead. A `false` default
     *              would have made that sweep withdraw continuity-of-care reads
     *              from every tenant.
     *   FAILURE  — the resolver raised — is NOT a value, and stays CLOSED. An
     *              unreachable control plane must never be reported as "the
     *              default", least of all on a path that grants access to a
     *              clinical record.
     */
    it('resolves ABSENCE to the descriptor default (TRUE) — the cascade answers, not a literal in this file', async () => {
      const { controller, consultationService, tenantSettings } = buildController({ userId: DOCTOR_B });
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);
      consultationService.getByIdWithRelations.mockResolvedValue(consultation);
      consultationService.doctorHasPatientRelationship.mockResolvedValue(true);
      // What `TenantSettingsService` returns when no tier held a row: the
      // descriptor default, reported as such.
      tenantSettings.resolve.mockReturnValue({ key: 'enable-consultation-sharing', value: true, source: 'code-default' });

      await controller.getById(CONSULTATION_OWN);

      expect(consultationService.doctorHasPatientRelationship).toHaveBeenCalled();
    });

    it('fails CLOSED when the resolver THROWS — an unreachable control plane is not a default', async () => {
      const { controller, consultationService, tenantSettings } = buildController({ userId: DOCTOR_B });
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);
      tenantSettings.resolve.mockImplementation(() => {
        throw new Error('settings cache not initialised');
      });

      await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
      expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
    });

    it('refuses anything that is not exactly the boolean true (strict equality)', async () => {
      // The cache parses a `Boolean` row into a real boolean, so a string here
      // means something upstream went wrong — and a truthy string must not be
      // read as consent to widen access. `'false'` is the one that bites.
      for (const value of ['true', 'false', 'TRUE', 1, {}, null, undefined]) {
        const { controller, consultationService, tenantSettings } = buildController({ userId: DOCTOR_B });
        const consultation = makeConsultation({ doctorId: DOCTOR_A });
        consultationService.getById.mockResolvedValue(consultation);
        tenantSettings.resolve.mockReturnValue({ key: 'enable-consultation-sharing', value, source: 'tenant' });

        await expect(controller.getById(CONSULTATION_OWN), `resolved value ${JSON.stringify(value)}`).rejects.toThrow(ForbiddenException);
        expect(consultationService.doctorHasPatientRelationship).not.toHaveBeenCalled();
      }
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Endpoint wiring — read endpoints use verifyConsultationAccess
  // ═══════════════════════════════════════════════════════════════════════

  describe('read endpoints use verifyConsultationAccess', () => {
    let controller: ConsultationController;
    let consultationService: ReturnType<typeof createMockConsultationService>;
    let contextService: ReturnType<typeof createMockContextService>;
    let summaryService: ReturnType<typeof createMockSummaryService>;
    let timelineService: ReturnType<typeof createMockTimelineService>;

    beforeEach(() => {
      const built = buildController({ userId: DOCTOR_B, sharingEnabled: false });
      controller = built.controller;
      consultationService = built.consultationService;
      contextService = built.contextService;
      summaryService = built.summaryService;
      timelineService = built.timelineService;

      const otherDoctorConsultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(otherDoctorConsultation);
    });

    it('getById should enforce read access', async () => {
      await expect(controller.getById(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getChain should enforce read access', async () => {
      await expect(controller.getChain(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getTimeline should enforce read access', async () => {
      await expect(controller.getTimeline(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getContextItems should enforce read access', async () => {
      await expect(controller.getContextItems(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getSharedContext should enforce read access', async () => {
      await expect(controller.getSharedContext(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getTranscriptions should enforce read access', async () => {
      await expect(controller.getTranscriptions(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getCaseNotes should enforce read access', async () => {
      await expect(controller.getCaseNotes(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getRecordings should enforce read access', async () => {
      await expect(controller.getRecordings(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getContextVersions should enforce read access', async () => {
      await expect(controller.getContextVersions(CONSULTATION_OWN, 'ctx-1')).rejects.toThrow(ForbiddenException);
    });

    it('getContextVersion should enforce read access', async () => {
      await expect(controller.getContextVersion(CONSULTATION_OWN, 'ctx-1', '1')).rejects.toThrow(ForbiddenException);
    });

    it('getSummaries should enforce read access', async () => {
      await expect(controller.getSummaries(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getLatestSummary should enforce read access', async () => {
      await expect(controller.getLatestSummary(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getLatestPreSummary should enforce read access', async () => {
      await expect(controller.getLatestPreSummary(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });

    it('getSummaryVersions should enforce read access', async () => {
      await expect(controller.getSummaryVersions(CONSULTATION_OWN, 'ctx-1')).rejects.toThrow(ForbiddenException);
    });

    it('getSummaryProvenance should enforce read access', async () => {
      await expect(controller.getSummaryProvenance(CONSULTATION_OWN, 'ctx-1')).rejects.toThrow(ForbiddenException);
    });

    it('getNamedEntities should enforce read access', async () => {
      await expect(controller.getNamedEntities(CONSULTATION_OWN)).rejects.toThrow(ForbiddenException);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // getLatestSummary / getLatestPreSummary — no-summary-yet is 404, not an
  // empty 200. Matches the house pattern used by every other
  // "optional latest resource" endpoint: getDnaReport, getJob, getLiveSession.
  // ═══════════════════════════════════════════════════════════════════════

  describe('getLatestSummary / getLatestPreSummary — no summary yet is 404 (F-6)', () => {
    it('getLatestSummary throws NotFoundException when the service resolves null', async () => {
      const { controller, consultationService, summaryService } = buildController();
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);
      summaryService.getLatestSummary.mockResolvedValue(null);

      await expect(controller.getLatestSummary(CONSULTATION_OWN)).rejects.toThrow(NotFoundException);
    });

    it('getLatestPreSummary throws NotFoundException when the service resolves null', async () => {
      const { controller, consultationService, summaryService } = buildController();
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);
      summaryService.getLatestPreSummary.mockResolvedValue(null);

      await expect(controller.getLatestPreSummary(CONSULTATION_OWN)).rejects.toThrow(NotFoundException);
    });

    it('getLatestSummary returns the summary when the service resolves one', async () => {
      const { controller, consultationService, summaryService } = buildController();
      const consultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(consultation);
      const summary = { id: 'summary-1', consultationId: CONSULTATION_OWN };
      summaryService.getLatestSummary.mockResolvedValue(summary);

      await expect(controller.getLatestSummary(CONSULTATION_OWN)).resolves.toEqual(summary);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Endpoint wiring — write endpoints use verifyConsultationOwnership
  // ═══════════════════════════════════════════════════════════════════════

  describe('write endpoints use verifyConsultationOwnership', () => {
    let controller: ConsultationController;
    let consultationService: ReturnType<typeof createMockConsultationService>;

    beforeEach(() => {
      const built = buildController({ userId: DOCTOR_B, policyCanManage: false });
      controller = built.controller;
      consultationService = built.consultationService;

      const otherDoctorConsultation = makeConsultation({ doctorId: DOCTOR_A });
      consultationService.getById.mockResolvedValue(otherDoctorConsultation);
    });

    it('addContext should enforce ownership', async () => {
      await expect(controller.addContext(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
    });

    it('addRecording should enforce ownership', async () => {
      await expect(controller.addRecording(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
    });

    it('updateContext should enforce ownership', async () => {
      await expect(controller.updateContext(CONSULTATION_OWN, 'ctx-1', {} as any, undefined)).rejects.toThrow(ForbiddenException);
    });

    it('deleteContext should enforce ownership', async () => {
      await expect(controller.deleteContext(CONSULTATION_OWN, 'ctx-1')).rejects.toThrow(ForbiddenException);
    });

    it('updateSummary should enforce ownership', async () => {
      await expect(controller.updateSummary(CONSULTATION_OWN, 'sum-1', {} as any, undefined, NO_PRINCIPAL_REQ)).rejects.toThrow(ForbiddenException);
    });

    it('extractEntities should enforce ownership', async () => {
      await expect(controller.extractEntities(CONSULTATION_OWN, 'ctx-1')).rejects.toThrow(ForbiddenException);
    });

    it('generateSummaryAsync should enforce ownership', async () => {
      await expect(controller.generateSummaryAsync(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
    });

    it('generatePreSummaryAsync should enforce ownership', async () => {
      await expect(controller.generatePreSummaryAsync(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
    });

    it('generateComprehensiveSummary should enforce ownership', async () => {
      await expect(controller.generateComprehensiveSummary(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
    });

    it('approveSummary should enforce ownership', async () => {
      await expect(controller.approveSummary(CONSULTATION_OWN, 'ctx-1', {} as any, undefined, NO_PRINCIPAL_REQ)).rejects.toThrow(ForbiddenException);
    });

    it('close should enforce ownership', async () => {
      await expect(controller.close(CONSULTATION_OWN, undefined, undefined, NO_PRINCIPAL_REQ)).rejects.toThrow(ForbiddenException);
    });

    it('reopen should enforce ownership', async () => {
      await expect(controller.reopen(CONSULTATION_OWN, undefined)).rejects.toThrow(ForbiddenException);
    });

    it('update should enforce ownership', async () => {
      await expect(controller.update(CONSULTATION_OWN, {} as any, undefined)).rejects.toThrow(ForbiddenException);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Safety-flag override plumbing
  // ═══════════════════════════════════════════════════════════════════════

  describe('approveSummary — deprecated alias of the session approve', () => {
    it('forwards overrideSafetyFlag to the session approve, naming the summary as the legacy note', async () => {
      const { controller, consultationService, lifecycleService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));

      const res = await controller.approveSummary(CONSULTATION_OWN, 'ctx-1', { overrideSafetyFlag: true } as any, 4, NO_PRINCIPAL_REQ);

      // The sign-off carries the If-Match version and WHICH credential submitted it. These fixtures
      // call the handler with no `req`, the in-process path: `callerOf` falls back to CLS (a human JWT).
      expect(lifecycleService.approve).toHaveBeenCalledWith(CONSULTATION_OWN, {
        expectedVersion: 4,
        overrideSafetyFlag: true,
        caller: { isMachine: false, userId: DOCTOR_A },
        legacyContextItemId: 'ctx-1',
      });
      expect(res).toMatchObject({ contextItemId: 'ctx-1', approvalStatus: 'APPROVED', approvedBy: DOCTOR_A });
    });

    it('omits overrideSafetyFlag when no body flag is supplied (default sign)', async () => {
      const { controller, consultationService, lifecycleService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));

      await controller.approveSummary(CONSULTATION_OWN, 'ctx-1', {} as any, 4, NO_PRINCIPAL_REQ);

      expect(lifecycleService.approve).toHaveBeenCalledWith(CONSULTATION_OWN, {
        expectedVersion: 4,
        caller: { isMachine: false, userId: DOCTOR_A },
        legacyContextItemId: 'ctx-1',
      });
    });

    it('answers 428 when neither the If-Match header nor the body carries a version', async () => {
      const { controller, consultationService, lifecycleService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));

      await expect(controller.approveSummary(CONSULTATION_OWN, 'ctx-1', {} as any, undefined, NO_PRINCIPAL_REQ)).rejects.toMatchObject({
        status: 428,
      });
      expect(lifecycleService.approve).not.toHaveBeenCalled();
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Lifecycle endpoints (close / reopen / update) wiring
  // ═══════════════════════════════════════════════════════════════════════

  describe('lifecycle endpoints', () => {
    it('close delegates to service (with the If-Match expectedVersion) and returns the updated consultation (owner)', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
      const closed = makeConsultation({ status: 'CLOSED_COMPLETE' });
      consultationService.closeConsultation.mockResolvedValue(closed);

      const result = await controller.close(CONSULTATION_OWN, 3, undefined, NO_PRINCIPAL_REQ);

      // TASK-972 Lane 4 — close now names the attributed clinician (absent for a human closing
      // their own consultation) and the submitting credential.
      expect(consultationService.closeConsultation).toHaveBeenCalledWith(CONSULTATION_OWN, 3, {
        clinicianUserId: undefined,
        caller: { credentialClass: 'jwt', principalId: DOCTOR_A },
      });
      expect(result).toEqual(closed);
    });

    it('reopen delegates to service (with the If-Match expectedVersion) and returns the updated consultation (owner)', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
      const reopened = makeConsultation({ status: 'REOPENED' });
      consultationService.reopenConsultation.mockResolvedValue(reopened);

      const result = await controller.reopen(CONSULTATION_OWN, 3);

      expect(consultationService.reopenConsultation).toHaveBeenCalledWith(CONSULTATION_OWN, 3);
      expect(result).toEqual(reopened);
    });

    it('prime delegates to service (with the If-Match expectedVersion) and returns the updated consultation (owner)', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
      const primed = makeConsultation({ status: 'PRIMED' });
      consultationService.primeConsultation.mockResolvedValue(primed);

      const result = await controller.prime(CONSULTATION_OWN, 1);

      expect(consultationService.primeConsultation).toHaveBeenCalledWith(CONSULTATION_OWN, 1);
      expect(result).toEqual(primed);
    });

    // ( Task 9 step 3) — `@RequiresIfMatch()`/`@ExpectedVersion()`
    // must actually fire on `@ApiEndpoint()`-declared routes, not silently no-op.
    // Verified by reading the SAME Reflector metadata `RequiresIfMatchGuard` reads
    // (REQUIRES_IF_MATCH_KEY = 'requiresIfMatch') directly off the decorated method
    // — proof the two decorator families compose, mirroring the already-shipped
    // `@RequiresConsent` + `@ApiEndpoint()` combination on `startRecording`.
    it('prime/close/reopen all carry the REQUIRES_IF_MATCH_KEY metadata (guard actually fires)', () => {
      const REQUIRES_IF_MATCH_KEY = 'requiresIfMatch';
      for (const method of ['prime', 'close', 'reopen'] as const) {
        expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, ConsultationController.prototype[method])).toBe(true);
      }
    });

    it('update delegates to service with the request body and returns the result (owner)', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
      const updated = makeConsultation({ departmentId: 'dept-1' });
      consultationService.updateConsultation.mockResolvedValue(updated);

      const body = { departmentId: 'dept-1', metadata: { note: 'x' } };
      const result = await controller.update(CONSULTATION_OWN, body as any, undefined);

      expect(consultationService.updateConsultation).toHaveBeenCalledWith(CONSULTATION_OWN, body, undefined);
      expect(result).toEqual(updated);
    });

    it('admin/dept-head with CASL manage can close a consultation they do not own', async () => {
      const { controller, consultationService } = buildController({
        userId: DOCTOR_B,
        policyCanManage: true,
      });
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
      const closed = makeConsultation({ status: 'CLOSED' });
      consultationService.closeConsultation.mockResolvedValue(closed);

      const result = await controller.close(CONSULTATION_OWN, undefined, undefined, NO_PRINCIPAL_REQ);

      expect(result).toEqual(closed);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Patient-scoped endpoints use verifyPatientAccess
  // ═══════════════════════════════════════════════════════════════════════

  describe('patient-scoped endpoints use verifyPatientAccess', () => {
    it('getPatientHistory surfaces the service`s patient-access refusal (TASK-1103: the gate moved into the service)', async () => {
      const { controller, consultationService } = buildController();
      consultationService.getPatientHistoryPaginated.mockRejectedValue(new ForbiddenException('You do not have access to this patient'));

      await expect(controller.getPatientHistory(PATIENT_UNRELATED, {} as any)).rejects.toThrow(ForbiddenException);
    });

    it('getByPatientAndDate should enforce patient access', async () => {
      const { controller, consultationService } = buildController();
      consultationService.doctorHasPatientRelationship.mockResolvedValue(false);

      await expect(controller.getByPatientAndDate(PATIENT_UNRELATED, '2026-03-01')).rejects.toThrow(ForbiddenException);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Security: shared-patient read-only invariant
  // ═══════════════════════════════════════════════════════════════════════

  describe('SECURITY: shared-patient access is strictly read-only', () => {
    it('shared-patient doctor can READ but NOT WRITE the same consultation', async () => {
      const consultation = makeConsultation({ doctorId: DOCTOR_A, patientId: PATIENT_SHARED });

      const readCtx = buildController({ userId: DOCTOR_B, sharingEnabled: true });
      readCtx.consultationService.getById.mockResolvedValue(consultation);
      readCtx.consultationService.getByIdWithRelations.mockResolvedValue(consultation);
      readCtx.consultationService.doctorHasPatientRelationship.mockResolvedValue(true);

      const readResult = await readCtx.controller.getById(CONSULTATION_OWN);
      expect(readResult).toEqual(consultation);

      const writeCtx = buildController({ userId: DOCTOR_B, sharingEnabled: true, policyCanManage: false });
      writeCtx.consultationService.getById.mockResolvedValue(consultation);
      writeCtx.consultationService.doctorHasPatientRelationship.mockResolvedValue(true);

      await expect(writeCtx.controller.addContext(CONSULTATION_OWN, {} as any)).rejects.toThrow(ForbiddenException);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // list endpoint — passes doctorId from context
  // ═══════════════════════════════════════════════════════════════════════

  // TASK-1103: the query is a validated class DTO passed through as-is, and the ACTING clinician is
  // resolved in the service from the caller (`resolveListClinician`), so the controller forwards the
  // caller and the tenant sharing gate instead of a pre-resolved `doctorId`.
  describe('list endpoint', () => {
    it('should forward the current user as a jwt caller, with the sharing gate', async () => {
      const { controller, consultationService } = buildController();
      consultationService.listConsultations.mockResolvedValue({
        data: [],
        count: 0,
        page: 1,
        limit: 10,
      });

      await controller.list({ page: 1, limit: 10 } as any);

      expect(consultationService.listConsultations).toHaveBeenCalledWith(
        { page: 1, limit: 10 },
        { caller: { credentialClass: 'jwt', principalId: DOCTOR_A }, sharingEnabled: true },
      );
    });

    it('should pass the patientId filter through unchanged', async () => {
      const { controller, consultationService } = buildController({ sharingEnabled: false });
      consultationService.listConsultations.mockResolvedValue({
        data: [],
        count: 0,
        page: 1,
        limit: 10,
      });

      await controller.list({ page: 1, limit: 5, patientId: PATIENT_SHARED } as any);

      expect(consultationService.listConsultations).toHaveBeenCalledWith(
        expect.objectContaining({ patientId: PATIENT_SHARED, limit: 5 }),
        expect.objectContaining({ sharingEnabled: false }),
      );
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // Summary provenance read route (citationsMap + sensor scores)
  // ═══════════════════════════════════════════════════════════════════════

  describe('getSummaryProvenance (provenance read)', () => {
    it('delegates to summaryService with the contextItemId for an authorized reader', async () => {
      const { controller, consultationService, summaryService } = buildController();
      consultationService.getById.mockResolvedValue(makeConsultation({ doctorId: DOCTOR_A }));
      const provenance = {
        contextItemId: 'ctx-1',
        modelName: 'gpt-x',
        coverageScore: 0.9,
        entityFaithfulnessScore: 0.95,
        ragTriadScore: 0.92,
        sensorScores: { coverage: 0.9 },
        citationsMap: { claims: [{ id: 'claim-1', text: 'lisinopril', status: 'verified' }] },
        generatedAt: '2026-06-06T00:00:00.000Z',
      };
      summaryService.getSummaryProvenance.mockResolvedValue(provenance);

      const result = await controller.getSummaryProvenance(CONSULTATION_OWN, 'ctx-1');

      expect(result).toEqual(provenance);
      expect(summaryService.getSummaryProvenance).toHaveBeenCalledWith('ctx-1');
    });
  });

  // ═══════════════════════════════════════════════════════════════════════
  // EU-06: POST /consultations/open must be gated to create:Consultation
  // ═══════════════════════════════════════════════════════════════════════

  describe('open endpoint role gate (EU-06)', () => {
    it('requires @Authorize(["create","Consultation"]) so read-only roles cannot open consultations', () => {
      const meta = Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, ConsultationController.prototype.open) as
        Array<{ action: string; subject: string }> | undefined;
      expect(meta).toEqual([{ action: 'create', subject: 'Consultation' }]);
    });
  });
});
