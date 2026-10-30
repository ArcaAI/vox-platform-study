import type { ConsultationDocumentTemplateResponse, ConsultationWritingStyleResponse, SelectableDocumentTemplateListResponse } from './dto';

export const IDocumentTemplateOverrideService = Symbol('IDocumentTemplateOverrideService');

/** 403 — someone other than the consultation's doctor tried to choose its template (OD-3). */
export const TEMPLATE_CHOICE_NOT_ALLOWED = 'TEMPLATE_CHOICE_NOT_ALLOWED';

export interface DocumentTemplateChoiceOptions {
  /** The principal recorded on the marker (user id, or the service account acting for the doctor). */
  setBy: string;
  /** `summary/async`'s partial regenerate: the template must then stay the note's own. */
  sectionKeys?: readonly string[];
  /**
   * The HUMAN making the choice (a JWT user, or an API key's bound user). When set it must be the
   * consultation's doctor (403 `TEMPLATE_CHOICE_NOT_ALLOWED`). Omit for a service account, which
   * acts as the row's doctor, and on `open`, where the caller IS the doctor.
   */
  actingUserId?: string;
}

/** What {@link IDocumentTemplateOverrideService.applyChoice} did. `version`/`metadata` only when it wrote. */
export interface DocumentTemplateChoiceResult {
  changed: boolean;
  version?: number;
  metadata?: Record<string, unknown>;
}

/**
 * TASK-1102 (L-AUTHZ) — the sticky explicit document-template choice (AC-7, OD-5) and the
 * consultation read routes' service half (AC-14).
 *
 * Consultation ACCESS (owner / CASL / shared-patient, 404-over-403) is the controller's
 * `verifyConsultationAccess` / `verifyConsultationOwnership`, exactly as on every other
 * consultation route; this service still refuses a cross-tenant id with 404.
 */
export interface IDocumentTemplateOverrideService {
  /** The tenant-wide allowed set (no department): `GET tenants/me/document-templates`. */
  listTenantSelectable(): Promise<SelectableDocumentTemplateListResponse>;

  /** The allowed set for one consultation's effective department: `GET consultations/:id/document-templates/selectable`. */
  listSelectable(consultationId: string): Promise<SelectableDocumentTemplateListResponse>;

  /**
   * Open-time check, run BEFORE the consultation is created. `doctorId` null = a machine that
   * identified the clinician by staff id (only the open can resolve them); the requested
   * department is used as-is and the post-open {@link applyChoice} re-checks against the row.
   * @throws 400 `TEMPLATE_NOT_SELECTABLE`; the department refusals of `IEffectiveDepartmentService`.
   */
  assertSelectableAtOpen(input: { doctorId: string | null; requestedDepartmentId: string | null; slug: string }): Promise<void>;

  /**
   * `slug`: string = set, null = clear, undefined = leave (no read, no write).
   * Re-sending the current value is a no-op (never a conflict).
   * @throws 404 unknown/cross-tenant; 403 `TEMPLATE_CHOICE_NOT_ALLOWED` (not the doctor); 409 `CONSULTATION_APPROVED` while approved; 400
   *   `TEMPLATE_NOT_SELECTABLE`; 409 `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE` when `sectionKeys`
   *   is sent and the template would differ from the latest note's stamped one.
   */
  applyChoice(consultationId: string, slug: string | null | undefined, options: DocumentTemplateChoiceOptions): Promise<DocumentTemplateChoiceResult>;

  getResolvedTemplate(consultationId: string): Promise<ConsultationDocumentTemplateResponse>;

  /** Never returns style text or redaction rules. */
  getWritingStyle(consultationId: string): Promise<ConsultationWritingStyleResponse>;
}
