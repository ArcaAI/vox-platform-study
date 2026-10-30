/**
 * TASK-1102 stage C — the frozen contract the W2 lanes code against.
 *
 * Changing anything here after W2 has branched is an orchestrator decision: every
 * lane builds on these names. Implementations:
 *   IDocumentTemplateResolutionService  → L-RES   (services/document-template/resolution/)
 *   IWritingStyleResolutionService      → L-DNA   (services/dna-writing-style/resolution/)
 *   IEffectiveDepartmentService         → L-WF    (consultation open / PATCH)
 *   IDepartmentAdminGuard               → L-ROLE  (stub below until then)
 */
import type { ResolvedDocumentTemplate } from '../../document-template/IDocumentTemplateService';
import type { DepartmentSource } from './consultation-markers';
import type { TierResolvedFrom, TierResolvedVia } from './tier-walk';

/** Error codes the lanes return. One vocabulary, so the SDKs and e2e specs can pin them. */
export const PersonalizationErrorCode = {
  /** 400 — a sent department is not one of the doctor's (OD-11 i). */
  DEPARTMENT_NOT_ASSIGNED: 'DEPARTMENT_NOT_ASSIGNED',
  /** 400 — no department sent, and the doctor has memberships but no default (OD-11 ii). */
  DEPARTMENT_REQUIRED: 'DEPARTMENT_REQUIRED',
  /** 409 — department change after the consultation left OPEN (D-W0-2 a′). */
  DEPARTMENT_FIXED_AT_OPEN: 'DEPARTMENT_FIXED_AT_OPEN',
  /** 400 — workflow slug outside the department set and the tenant set (OD-12 b). */
  WORKFLOW_NOT_IN_DEPARTMENT: 'WORKFLOW_NOT_IN_DEPARTMENT',
  /** 400 — explicit template outside the doctor's allowed set (OD-5 a). */
  TEMPLATE_NOT_SELECTABLE: 'TEMPLATE_NOT_SELECTABLE',
  /** 400 — a binding names a template that is not servable at write time (AC-1). */
  DOCUMENT_TEMPLATE_NOT_SERVABLE: 'DOCUMENT_TEMPLATE_NOT_SERVABLE',
  /** 409 — `sectionKeys` with a template different from the note's stamped one (AC-7). */
  TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE: 'TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE',
  /** 403 — a department admin acting outside the departments they administer (AC-12). */
  DEPARTMENT_ADMIN_SCOPE: 'DEPARTMENT_ADMIN_SCOPE',
} as const;
export type PersonalizationErrorCode = (typeof PersonalizationErrorCode)[keyof typeof PersonalizationErrorCode];

/** The tier the governing workflow came from (OD-1 D places its template at that tier). */
export type WorkflowTier = 'explicit-department' | 'explicit-tenant' | 'department' | 'tenant' | 'platform';

/** Everything both resolvers need about one consultation. Built once per call by the caller. */
export interface PersonalizationSubject {
  consultationId: string;
  tenantId: string;
  doctorId: string | null;
  /** `Consultation.departmentId` — the effective department since D-W0-2 a′. */
  departmentId: string | null;
  /** Effective visit-type catalogue key (`new-visit` | `revisit`). */
  visitTypeKey: string;
  /** Null when no workflow governs the consultation. */
  workflowTier: WorkflowTier | null;
  /** `Consultation.metadata`, for the sticky choice marker. */
  metadata?: unknown;
}

// ── Document templates (L-RES) ───────────────────────────────────────────────

export interface ResolvedConsultationTemplate extends ResolvedDocumentTemplate {
  resolvedFrom: TierResolvedFrom;
  resolvedVia: TierResolvedVia;
  /** `''` when an "any visit type" row matched; null for non-row sources. */
  matchedVisitTypeKey: string | null;
  /**
   * The department of the row that matched: the doctor's department binding or the department
   * row → the subject's department; a doctor's general row, a tenant row or a non-row source → null.
   * Added at TASK-1102 W3 integration (console resolve preview).
   */
  matchedDepartmentId: string | null;
  visitTypeKey: string;
  name: string | null;
  /** The sticky choice on the consultation, if any (even when it rotted and the chain was used). */
  overrideSlug: string | null;
  /** AC-6: conformance is enforced only for `choice | binding | workflow`. */
  enforced: boolean;
}

export abstract class IDocumentTemplateResolutionService {
  /** AC-2 order. Never throws: the floor is `PLATFORM_FALLBACK`. */
  abstract resolveForConsultation(subject: PersonalizationSubject, options?: { laneSlug?: string | null }): Promise<ResolvedConsultationTemplate>;
}

// ── Writing style (L-DNA) ────────────────────────────────────────────────────

/** The two OD-13 gates, evaluated by the caller (`ConfigResolver`) before resolution. */
export interface WritingStyleGates {
  styleOn: boolean;
  redactionOn: boolean;
}

export interface ResolvedWritingStyle {
  /** `none` = nothing resolved, or both gates off: apply nothing. */
  resolvedFrom: TierResolvedFrom;
  profileKind: 'doctor' | 'house' | null;
  profileId: string | null;
  /** Null unless the style gate is on and the profile has style text. Never log it. */
  styleText: string | null;
  /** Null unless the redaction gate is on and the profile has rules. Never log it. */
  rulesText: string | null;
  /** OD-13 S4: redaction forced while the doctor opted out of style. */
  rulesOnly: boolean;
}

export abstract class IWritingStyleResolutionService {
  /** AC-9 chain: doctor+department → doctor general → department house → tenant → none. Never throws. */
  abstract resolveWritingStyle(subject: PersonalizationSubject, gates: WritingStyleGates): Promise<ResolvedWritingStyle>;
}

// ── Effective department (L-WF) ──────────────────────────────────────────────

export interface EffectiveDepartment {
  id: string | null;
  source: DepartmentSource;
}

export abstract class IEffectiveDepartmentService {
  /**
   * AC-10. `requested` comes from `departmentId` or the context-schema marker.
   * Throws 400 `DEPARTMENT_NOT_ASSIGNED` / `DEPARTMENT_REQUIRED`; a doctor with no
   * membership resolves `{ id: null, source: 'none' }`.
   */
  abstract resolve(tenantId: string, doctorId: string, requested: string | null): Promise<EffectiveDepartment>;
}

// ── Department admin guard (L-ROLE) ──────────────────────────────────────────

export abstract class IDepartmentAdminGuard {
  /**
   * Row-DEPENDENT: call it after the row lookup, never before (existence first).
   * Throws 403 `DEPARTMENT_ADMIN_SCOPE` when the caller's abilities are limited to
   * departments (`DEPARTMENT_ADMIN`) and `departmentId` is not one of them.
   * Callers with tenant-wide abilities pass; the route decorator still gates them.
   */
  abstract assertMayManageDepartment(tenantId: string, departmentId: string): Promise<void>;

  /**
   * Row-INDEPENDENT (may run first). Throws 403 `DEPARTMENT_ADMIN_SCOPE` when the caller's
   * abilities are department-limited: such a caller may never write a TENANT-tier row, nor a
   * doctor's general (no-department) row, which applies in every department. Added at integration.
   */
  abstract assertMayManageTenantTier(tenantId: string): Promise<void>;

  /**
   * The departments a department-limited caller may see and manage in `tenantId`, or `null` when
   * the caller is NOT department-limited (tenant-wide role, service account, no department-admin
   * policy). Read paths filter their rows with it (W4 R-2: department-admin reads were tenant-wide).
   * Fails closed: an unreadable role list throws 403 `DEPARTMENT_ADMIN_SCOPE`. Added in the W4 fix wave.
   */
  abstract managedDepartmentIds(tenantId: string): Promise<string[] | null>;
}
