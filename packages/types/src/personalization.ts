/**
 * TASK-1102 — tiered personalization vocabulary shared by the gateway, both SDKs and the console.
 *
 * Mirrors `packages/applications/src/services/personalization/contracts/` (the backend is the
 * source of truth; `personalization.task1102.test.ts` pins the parity). Types and string
 * constants only — no behaviour.
 */

/** The tier that supplied a document template or a writing-style profile. */
export type TierResolvedFrom = 'explicit' | 'doctor' | 'department' | 'tenant' | 'default' | 'none';

/** How that tier supplied it. */
export type TierResolvedVia = 'choice' | 'binding' | 'workflow' | 'tenant-default' | 'builtin' | 'profile';

/**
 * Every error `code` the personalization routes answer with: the frozen `PersonalizationErrorCode`
 * contract plus the sibling 400/403/409 codes of the binding, workflow-set and choice routes.
 */
export const PERSONALIZATION_ERROR_CODES = [
  // PersonalizationErrorCode (contracts/personalization.contract.ts)
  'DEPARTMENT_NOT_ASSIGNED',
  'DEPARTMENT_REQUIRED',
  'DEPARTMENT_FIXED_AT_OPEN',
  'WORKFLOW_NOT_IN_DEPARTMENT',
  'TEMPLATE_NOT_SELECTABLE',
  'DOCUMENT_TEMPLATE_NOT_SERVABLE',
  'TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE',
  'DEPARTMENT_ADMIN_SCOPE',
  // Sibling codes
  'WORKFLOW_ASSIGNMENT_DUPLICATE',
  'WORKFLOW_DEFAULT_IN_USE',
  'DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS',
  'VISIT_TYPE_INVALID',
  'ASSIGNMENT_KEY_INVALID',
  'CLINICIAN_REQUIRED',
  'CLINICIAN_NOT_ALLOWED',
  'CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER',
  'CLINICIAN_ROLE_REQUIRED',
  'TEMPLATE_CHOICE_NOT_ALLOWED',
  'CONSULTATION_APPROVED',
] as const;

export type PersonalizationErrorCode = (typeof PERSONALIZATION_ERROR_CODES)[number];

const CODE_SET: ReadonlySet<string> = new Set(PERSONALIZATION_ERROR_CODES);

/** Narrow an error `code` string (e.g. `HopeAPIError.code`) to the personalization vocabulary. */
export function isPersonalizationErrorCode(code: unknown): code is PersonalizationErrorCode {
  return typeof code === 'string' && CODE_SET.has(code);
}

/** `GET consultations/:id/document-template` — which template a write would use now, and why. */
export interface ResolvedConsultationTemplateView {
  slug: string;
  name: string | null;
  /** Pinned version served; null for the built-in default. */
  versionNumber: number | null;
  documentTemplateVersionId: string | null;
  resolvedFrom: TierResolvedFrom;
  resolvedVia: TierResolvedVia;
  /** The binding's visit type that matched (`''` = any); null for non-binding sources. */
  matchedVisitTypeKey: string | null;
  visitTypeKey: string;
  /** The sticky explicit choice, even when it no longer resolves. */
  overrideSlug: string | null;
  /** Whether conformance is enforced for this source. */
  enforced: boolean;
}

/** `GET consultations/:id/writing-style` — provenance and booleans only; never the style text. */
export interface WritingStyleProvenance {
  resolvedFrom: TierResolvedFrom;
  profileKind: 'doctor' | 'house' | null;
  profileId: string | null;
  styleApplied: boolean;
  rulesApplied: boolean;
}

/** Where an entry of the selectable set comes from. */
export type SelectableDocumentTemplateTier = 'department' | 'tenant' | 'catalog' | 'default';

/** One template a caller may pick as the explicit choice. */
export interface SelectableDocumentTemplate {
  slug: string;
  name: string | null;
  tier: SelectableDocumentTemplateTier;
  /** Visit types the tier's bindings name it for (`''` = any). Empty for `catalog` and `default`. */
  visitTypeKeys: string[];
  isTenantDefault: boolean;
}

/** The allowed set, for one consultation or for the caller's tenant. */
export interface SelectableDocumentTemplateList {
  data: SelectableDocumentTemplate[];
  /** The department whose bindings were considered; null = tenant tier only. */
  departmentId: string | null;
  /** The consultation's current sticky choice; null for the tenant list. */
  overrideSlug: string | null;
}

/** One of a clinician's own DOCTOR-tier template bindings. */
export interface MyDocumentTemplateAssignment {
  id: string;
  clinicianUserId: string;
  /** null = the general binding. */
  departmentId: string | null;
  /** `''` = any visit type. */
  visitTypeKey: string;
  documentTemplateSlug: string;
  /** OCC version — the `If-Match` value for PUT and DELETE. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** One workflow of the picker (`GET consultations/workflows`). */
export interface SelectableConsultationWorkflow {
  slug: string;
  name: string;
  description: string | null;
  /** @deprecated Read `tier` + `isDefault`. */
  isTenantDefault: boolean;
  tier: 'department' | 'tenant';
  isDefault: boolean;
}
