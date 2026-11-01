import { ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import type { ClinicalCaller } from '../summary/clinician-attribution';
import type { StartCaptureGroup } from '../lifecycle/IConsultationLifecycleService';
import type { CapturePrincipal } from '../capture-lock/consultation-capture-lock.interface';
import {
  OpenConsultationRequest,
  UpdateConsultationRequest,
  ConsultationResponse,
  ConsultationAggregateResponse,
  ConsultationWorkflowResponse,
  PaginatedConsultationResponse,
  ConsultationSort,
  ListConsultationsQuery,
  PatientHistoryQuery,
} from './dto';
import { SelectableConsultationWorkflowListResponse } from '../workflow-dispatch/dto';

/** What `startRecording` is told about the capture it is starting; passed to `IConsultationLifecycleService.start`. */
export interface StartRecordingOptions {
  /** The STT streaming session the recording binds to (`StartRecordingRequest.sessionId`). */
  sttSessionId?: string;
  /**
   * Supersede, by the DURABLE binding, any older STT session of this consultation that is still
   * live. Set by a caller that holds no in-process binding to replace.
   */
  supersedeByDurableBinding?: boolean;
  /** TASK-1100 — the capture group the session belongs to, when it declared one: the supersede then spares its siblings. */
  captureGroup?: StartCaptureGroup;
  /**
   * TASK-1105 (OD-4) — the credential principal starting the capture, for the exclusive-capture
   * guard. The deprecated alias carries no `takeover`: a held capture answers it 409.
   */
  capturePrincipal?: CapturePrincipal;
}

/**
 * Consultation Service Interface
 *
 * A consultation is an episode of one patient with one clinician (and department), made of
 * encounters (visits).
 */
export abstract class IConsultationService {
  /**
   * Get or create the consultation for one ENCOUNTER — the only entry. An `externalRef` selects
   * the encounter carrying it (closed or not; another patient's ref is 409
   * `EXTERNAL_REF_CONFLICT`); otherwise the non-closed consultation of (doctor, patient,
   * department) is returned, with an encounter appended for a new ref or an ended-encounter
   * revisit (409 `ENCOUNTER_CAPTURE_ACTIVE` / `CONSULTATION_APPROVED` when it cannot take one);
   * otherwise a new consultation is created, chained to the latest closed one of the key. The
   * response says whether an encounter was appended (`encounterAppended`).
   */
  abstract getOrCreate(request: OpenConsultationRequest, doctorId: string): Promise<ConsultationResponse>;

  /**
   * Get consultation by ID with context
   */
  abstract getById(id: string): Promise<ConsultationResponse | null>;

  /**
   * which engine governs this consultation, and the identity of the
   * tenant-authored graph when one does. `NotFoundException` for an unknown or
   * cross-tenant id (404-over-403).
   */
  abstract getGoverningWorkflow(consultationId: string): Promise<ConsultationWorkflowResponse>;

  /**
   * the workflows the CLS-resolved tenant may name in
   * `OpenConsultationRequest.workflowDefinitionSlug`. Same predicate as the
   * selection gate, so the list and the gate cannot disagree. An empty set is a
   * real answer; a deployment with no dispatcher raises `ServiceUnavailable`
   * rather than reporting one.
   *
   * TASK-1102 (OD-12) — with `departmentId` (tenant-checked, 404 when foreign) the answer is that
   * department's workflow set plus the tenant's, each entry carrying `tier` + `isDefault`.
   */
  abstract listSelectableWorkflows(departmentId?: string | null): Promise<SelectableConsultationWorkflowListResponse>;

  /**
   * Get consultation by ID with all relations (Doctor, Department, Context)
   */
  abstract getByIdWithRelations(id: string): Promise<ConsultationResponse | null>;

  /**
   * Get all consultations for a patient (across all dates and doctors)
   */
  abstract getPatientHistory(patientId: string): Promise<ConsultationResponse[]>;

  /**
   * Get all consultations for a patient on a specific date (all doctors)
   */
  abstract getByPatientAndDate(patientId: string, date: string): Promise<ConsultationResponse[]>;

  /**
   * Get consultation chain (parent + all children)
   */
  abstract getConsultationChain(consultationId: string): Promise<ConsultationResponse[]>;

  /**
   * Paginated consultation history for a patient (TASK-1103: filtered and sorted), gated by the
   * ACTING clinician's relationship with the patient (403 without one). The acting clinician is
   * resolved from `options.caller` + `query.clinicianUserId`, exactly as for the list.
   */
  abstract getPatientHistoryPaginated(
    patientId: string,
    query: PatientHistoryQuery,
    options?: { caller?: ClinicalCaller },
  ): Promise<PaginatedConsultationResponse>;

  /**
   * Get paginated consultations for a patient on a specific date.
   * Returns a page of consultations with total count.
   */
  abstract getByPatientAndDatePaginated(patientId: string, date: string, page: number, limit: number): Promise<PaginatedConsultationResponse>;

  /**
   * TASK-1103 — the clinician list: the ACTING clinician's own consultations plus, when the tenant's
   * sharing gate is on, those of the patients that clinician has seen; filtered, sorted, paginated.
   * The acting clinician is resolved from `caller` + `query.clinicianUserId` (`resolveListClinician`).
   */
  abstract listConsultations(
    query: ListConsultationsQuery,
    options: { caller?: ClinicalCaller; sharingEnabled: boolean },
  ): Promise<PaginatedConsultationResponse>;

  /**
   * Tenant-wide (admin) listing.
   * Lists EVERY consultation in the caller's tenant with no owner/shared-patient
   * scoping. Intended for the admin surface gated by `@CanManage('Consultation')`.
   */
  abstract listConsultationsForTenant(params: {
    page: number;
    pageSize: number;
    patientId?: string;
    doctorId?: string;
    departmentId?: string;
    status?: ConsultationStatus;
    /** Optional processing-axis filter (e.g. AWAITING_REVIEW = needs a human because of gaps or an escalation, FAILED). A written note is IDLE + processingReason NOTE_READY. */
    processing?: ConsultationProcessing;
    /** Pre-validated by the controller (`parseConsultationSort`); absent → `DEFAULT_CONSULTATION_SORT`. */
    sort?: ConsultationSort;
  }): Promise<PaginatedConsultationResponse>;

  /**
   * Zero-filled, server-side date-range aggregation of
   * new vs. revisit consultation counts (day/month buckets). SUPER_ADMIN with
   * no working tenant aggregates cross-tenant; everyone else is pinned to their
   * CLS tenant.
   */
  abstract aggregateConsultationsForTenant(params: {
    from: string | Date;
    to: string | Date;
    granularity?: 'day' | 'month';
  }): Promise<ConsultationAggregateResponse>;

  /**
   * Check whether a doctor has any consultation with a given patient
   * within the same tenant. Used for patient-scoped access control:
   * doctors who share a patient can see each other's consultations.
   */
  abstract doctorHasPatientRelationship(doctorId: string, patientId: string, tenantId: string): Promise<boolean>;

  /**
   * Deprecated: there is no PRIMED state any more. A no-op that answers the consultation as it is.
   */
  abstract primeConsultation(id: string, expectedVersion?: number): Promise<ConsultationResponse>;

  /**
   * Close a consultation — delegates to `IConsultationLifecycleService.close` (CLOSED_COMPLETE
   * when APPROVED, else CLOSED_INCOMPLETE; idempotent on a closed row). `clinicianUserId` / `caller`
   * attribute the close the same way the sign-off is attributed.
   */
  abstract closeConsultation(
    id: string,
    expectedVersion?: number,
    options?: { clinicianUserId?: string; caller?: ClinicalCaller },
  ): Promise<ConsultationResponse>;

  /**
   * Reopen a consultation — delegates to `IConsultationLifecycleService.reopen`. Without
   * `expectedVersion` the CAS runs on the version just read. `clinicianUserId` + `caller` follow
   * the attribution rule of `closeConsultation`.
   */
  abstract reopenConsultation(
    id: string,
    expectedVersion?: number,
    options?: { reason?: string; clinicianUserId?: string; caller?: ClinicalCaller },
  ): Promise<ConsultationResponse>;

  /**
   * Update safely-mutable fields of an existing consultation
   * (appointmentDate / departmentId / metadata-merge). The typed `status`
   * COLUMN is NOT settable here — the lifecycle commands own it.
   */
  abstract updateConsultation(id: string, request: UpdateConsultationRequest, expectedVersion?: number): Promise<ConsultationResponse>;

  /**
   * Deprecated alias of `POST :id/start` — delegates to `IConsultationLifecycleService.start`
   * and answers with the consultation.
   */
  abstract startRecording(id: string, options?: StartRecordingOptions): Promise<ConsultationResponse>;

  /**
   * Deprecated alias of `POST :id/stop` — delegates to `IConsultationLifecycleService.stop`
   * without waiting for the final transcript, and answers with the consultation.
   */
  abstract stopRecording(id: string): Promise<ConsultationResponse>;
}

export const IConsultationServiceToken = Symbol('IConsultationService');
