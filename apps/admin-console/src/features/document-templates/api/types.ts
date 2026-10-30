/**
 * Types for the clinical-document SHAPE catalog (`/admin/document-templates`).
 *
 * Mirrors the response/request DTOs in
 * `packages/applications/src/services/document-template/dto/` and the shape
 * document in `document-template-shape.ts` — hand-written rather than
 * imported, because `apps/admin-console` does not depend on
 * `@arcaai/applications` (a server-side package). Same posture as
 * `features/context-schemas/api/types.ts`.
 *
 * The closed sets below (`DOCUMENT_SECTION_FORMS`, the status list, the shape
 * version, the key grammar) are copies of platform constants. Extending any of
 * them is a platform change, never a tenant one — the console must never let an
 * author type a value outside them.
 */

import type { UsageAgentRef, UsageWorkflowRef } from '@/shared/where-used';

export type DocumentTemplateStatus = 'DRAFT' | 'PUBLISHED' | 'APPROVED';

/**
 * GET :id/usage (TASK-1081) — what still depends on the template. `count` counts agent and workflow
 * LINEAGES, plus one when it is the tenant default; the arrays are version rows.
 */
export interface DocumentTemplateUsage {
  count: number;
  isTenantDefault: boolean;
  agents: UsageAgentRef[];
  workflows: UsageWorkflowRef[];
}

export interface DocumentTemplate {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  description: string | null;
  status: DocumentTemplateStatus;
  /** The version generation serves. Null until the first publish. */
  pinnedVersionNumber: number | null;
  isDefault: boolean;
  sourceTemplateSlug: string | null;
  templateLocked: boolean;
  /** Optimistic-concurrency counter; rendered as the strong `ETag` by the global interceptor. */
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** Compatibility judgement of an older version against the CURRENT pin. */
export type DocumentTemplateVersionSkew = 'IDENTICAL' | 'ADDITIVE' | 'BREAKING';

export interface DocumentTemplateVersion {
  id: string;
  templateId: string;
  versionNumber: number;
  /** The AUTHORED shape. */
  shape: DocumentTemplateShape;
  /** The DERIVED artifacts frozen with it — `responseFormat`, `checklist`, `sectionStates`, `promptInstruction`. */
  compiled: Record<string, unknown>;
  compilerVersion: string;
  /** sha256 over the canonical JSON of `shape`. */
  checksum: string;
  changeReason: string | null;
  createdBy: string | null;
  createdAt: string;
  /** Absent for the pinned version itself, and for a template with no pin yet. */
  versionSkew?: DocumentTemplateVersionSkew;
}

/** `POST :id/preview` (TASK-1082) — a dry run: nothing is written and no model is called. */
export interface DocumentTemplatePreviewField {
  /** Dotted path from the section key; `[]` marks an array element. */
  path: string;
  type: string;
  required: boolean;
  description?: string;
}

export interface DocumentTemplatePreviewSection {
  key: string;
  title: string;
  required: boolean;
  fields: DocumentTemplatePreviewField[];
}

export interface DocumentTemplatePreview {
  versionNumber: number;
  /** The strict json_schema the publish compiler produces for the version's shape. */
  compiledSchema: Record<string, unknown>;
  sections: DocumentTemplatePreviewSection[];
  /** Deterministic placeholder document built from the schema. */
  example: Record<string, unknown>;
}

/**
 * `GET tenants/me/document-template` — what the SERVER resolves for the caller's tenant right now
 * (TASK-1080 F31). Every field is null for a tenant with nothing servable: that is a 200, not a 404.
 */
export interface EffectiveDocumentTemplateBundle {
  templateId: string | null;
  slug: string | null;
  name: string | null;
  versionNumber: number | null;
  documentTemplateVersionId: string | null;
  checksum: string | null;
  shape: Record<string, unknown> | null;
  compiled: Record<string, unknown> | null;
  etag: string;
}

// ---------------------------------------------------------------------------
// The `shape` document
// ---------------------------------------------------------------------------

/** The CLOSED set of section forms. */
export const DOCUMENT_SECTION_FORMS = ['PROSE', 'BULLETS', 'STRUCTURED'] as const;
export type DocumentSectionForm = (typeof DOCUMENT_SECTION_FORMS)[number];

/** The only `schemaVersion` the platform understands. */
export const DOCUMENT_TEMPLATE_SHAPE_VERSION = '1.0';

/** Grammar for `sections[].key` and the template `slug`. */
export const DOCUMENT_SECTION_KEY_PATTERN = /^[a-z0-9_]{2,48}$/;

/** Hard ceiling on the number of sections in one document. */
export const MAX_DOCUMENT_SECTIONS = 64;

export interface DocumentSectionDeclaration {
  key: string;
  title: string;
  form: DocumentSectionForm;
  /** What THIS section is for. Compiled into the section's schema `description`. */
  instruction?: string;
  /**
   * Whether the model MUST produce content for this section. Defaults to
   * FALSE, and that default is the whole of D-21: an optional section compiles
   * to a NULLABLE property, so `null` is the "not discussed" sentinel instead
   * of an invitation to invent content to fill the heading.
   */
  required?: boolean;
  description?: string;
  /** Required for a STRUCTURED section; an authorable JSON Schema subset document. */
  fields?: Record<string, unknown>;
  /** Advisory ceiling surfaced to the model in the compiled instruction. */
  maxChars?: number;
}

export interface DocumentTemplateShape {
  schemaVersion: string;
  title: string;
  /** How the WHOLE document should be written — kept separate from per-section instructions on purpose. */
  globalInstruction?: string;
  /** ORDERED. Array order is authorial intent, not formatting. */
  sections: DocumentSectionDeclaration[];
}

/** A fresh, unpublished draft — the Shape tab's starting point for a brand-new template. */
export function emptyShape(): DocumentTemplateShape {
  return { schemaVersion: DOCUMENT_TEMPLATE_SHAPE_VERSION, title: '', sections: [] };
}

/**
 * The platform's SOAP shape, as an authoring STARTING POINT.
 *
 * A verbatim copy of `SOAP_NOTE_SHAPE` (`platform-document-shapes.ts`), which
 * is what generation falls open to when a tenant has configured nothing. Note
 * that not one section is `required` — that is D-21, not an oversight: under
 * the old `strict: true` + all-`required` format the decoder could not
 * represent "nobody examined this patient", so it invented findings.
 */
export function soapStarterShape(): DocumentTemplateShape {
  return {
    schemaVersion: DOCUMENT_TEMPLATE_SHAPE_VERSION,
    title: 'SOAP Note',
    globalInstruction: 'Be concise and faithful to the transcript; never fabricate findings.',
    sections: [
      { key: 'subjective', title: 'Subjective', form: 'PROSE', instruction: 'Patient-reported history and symptoms.' },
      { key: 'objective', title: 'Objective', form: 'PROSE', instruction: 'Exam findings, vitals, labs.' },
      { key: 'assessment', title: 'Assessment', form: 'PROSE', instruction: 'Clinical impressions and diagnoses.' },
      { key: 'plan', title: 'Plan', form: 'PROSE', instruction: 'Next steps, medications, follow-up.' },
    ],
  };
}

/** The section list the platform fallback produces, for the "what is served today" banner. */
export const PLATFORM_FALLBACK_SECTION_TITLES = ['Subjective', 'Objective', 'Assessment', 'Plan'] as const;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface CreateDocumentTemplateRequest {
  slug: string;
  name: string;
  description?: string;
  isDefault?: boolean;
  sourceTemplateSlug?: string;
  templateLocked?: boolean;
}

export interface UpdateDocumentTemplateRequest {
  name?: string;
  description?: string;
  isDefault?: boolean;
  status?: DocumentTemplateStatus;
  expectedVersion?: number;
  templateLocked?: boolean;
}

export interface PublishDocumentTemplateRequest {
  shape: DocumentTemplateShape;
  changeReason?: string;
  /** Acknowledges a breaking change; without it a breaking publish is refused with 400. */
  allowBreakingChange?: boolean;
}

export interface PinDocumentTemplateVersionRequest {
  versionNumber: number;
}

// ---------------------------------------------------------------------------
// TASK-1102 — visit-typed template assignments (`/admin/document-template-assignments`).
// Mirrors `packages/applications/src/services/document-template-assignment/dto/`.
// ---------------------------------------------------------------------------

export type AssignmentScope = 'TENANT' | 'DEPARTMENT' | 'DOCTOR';

/** `''` = "any visit type"; the other two are the platform's visit-type catalogue keys. */
export type AssignmentVisitTypeKey = '' | 'new-visit' | 'revisit';

export interface DocumentTemplateAssignment {
  id: string;
  tenantId: string;
  scope: AssignmentScope;
  /** DEPARTMENT: the department id. DOCTOR: the user id. TENANT: null. */
  scopeId: string | null;
  /** DOCTOR rows only; null = the doctor's general row. */
  departmentId: string | null;
  visitTypeKey: string;
  documentTemplateSlug: string;
  createdAt: string;
  updatedAt: string;
  /** Optimistic-concurrency counter; sent back as `If-Match` on PATCH and DELETE. */
  version: number;
}

export interface CreateDocumentTemplateAssignmentRequest {
  scope: AssignmentScope;
  scopeId?: string | null;
  departmentId?: string | null;
  visitTypeKey?: string;
  documentTemplateSlug: string;
}

/** Only the slug is editable; the key fields are the row's identity. No `expectedVersion` (the DTO forbids it). */
export interface UpdateDocumentTemplateAssignmentRequest {
  documentTemplateSlug: string;
}

export interface ListDocumentTemplateAssignmentsParams {
  scope?: AssignmentScope;
  scopeId?: string;
  departmentId?: string;
  visitTypeKey?: string;
}

export interface ResolveDocumentTemplateParams {
  doctorId?: string;
  departmentId?: string;
  visitTypeKey?: string;
}

export type ResolvedFrom = 'explicit' | 'doctor' | 'department' | 'tenant' | 'default' | 'none';
export type ResolvedVia = 'choice' | 'binding' | 'workflow' | 'tenant-default' | 'builtin' | 'profile';

export interface DocumentTemplateAssignmentResolution {
  slug: string;
  name?: string | null;
  /** Null when the built-in SOAP floor answered. */
  templateId?: string | null;
  versionNumber?: number | null;
  resolvedFrom: ResolvedFrom;
  resolvedVia: ResolvedVia;
  /** `''` when an "any visit type" row matched; null for non-row sources. */
  matchedVisitTypeKey?: string | null;
  /** The department the matched row was bound to: set for the doctor's department binding and the department row; null otherwise. */
  matchedDepartmentId?: string | null;
  visitTypeKey: string;
  /** Conformance would be enforced for this source. */
  enforced: boolean;
}

/** Row source for the matrix — a read of the existing `admin/departments` route. */
export interface AssignmentDepartment {
  id: string;
  name?: string;
  code?: string;
}

/** Row source for doctor labels — a read of the existing `admin/users` route. */
export interface AssignmentUser {
  id: string;
  username: string;
}
