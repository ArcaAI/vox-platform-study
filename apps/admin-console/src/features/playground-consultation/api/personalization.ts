/**
 * TASK-1102 — the clinician's personalization reads and writes on the consultation plane: the
 * department-aware workflow picker, the template picker, the provenance of the template and the
 * writing style a note was written with, and the department change while a consultation is OPEN.
 *
 * Every shape is mirrored from the gateway DTOs (`SelectableConsultationWorkflowResponse`,
 * `SelectableDocumentTemplateListResponse`, `ConsultationDocumentTemplateResponse`,
 * `ConsultationWritingStyleResponse`); the console cannot import the server packages.
 */

import { GatewayError, getJson, getWithEtag, patchWithEtag } from '@/shared/api';
import type { WithEtag } from '@/shared/api';
import type { PlaygroundConsultation } from './types';

const BASE = 'consultations';

/** Refusal codes the personalization routes answer with (`PersonalizationErrorCode` + the open/choice ones). */
export const PERSONALIZATION_ERROR_CODES = [
  'DEPARTMENT_NOT_ASSIGNED',
  'DEPARTMENT_REQUIRED',
  'DEPARTMENT_FIXED_AT_OPEN',
  'WORKFLOW_NOT_IN_DEPARTMENT',
  'TEMPLATE_NOT_SELECTABLE',
  'TEMPLATE_CHOICE_NOT_ALLOWED',
  'CONSULTATION_APPROVED',
  'VISIT_TYPE_INVALID',
  'CLINICIAN_REQUIRED',
  'TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE',
] as const;
export type PersonalizationErrorCode = (typeof PERSONALIZATION_ERROR_CODES)[number];

/**
 * The refusal code behind an error, whichever transport raised it: the BFF client (`details.code`),
 * the browser SDK (`code` / `body.code` / `details.code`), or — last resort — the code quoted in the
 * message.
 */
export function personalizationErrorCode(error: unknown): PersonalizationErrorCode | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as { code?: unknown; details?: { code?: unknown }; body?: { code?: unknown }; response?: { code?: unknown }; message?: unknown };
  const direct = [candidate.details?.code, candidate.body?.code, candidate.response?.code, candidate.code];
  for (const value of direct) {
    if (typeof value === 'string' && (PERSONALIZATION_ERROR_CODES as readonly string[]).includes(value)) return value as PersonalizationErrorCode;
  }
  const message = typeof candidate.message === 'string' ? candidate.message : '';
  return PERSONALIZATION_ERROR_CODES.find((code) => message.includes(code)) ?? null;
}

export function isGatewayStatus(error: unknown, status: number): boolean {
  return error instanceof GatewayError && error.status === status;
}

// ─── workflows ───

export type WorkflowTier = 'department' | 'tenant';

/** One entry of `GET consultations/workflows`. `isDefault` marks the default of its own set. */
export interface SelectableWorkflow {
  slug: string;
  name: string;
  description?: string | null;
  tier: WorkflowTier;
  isDefault: boolean;
  /** Deprecated on the wire — read `tier` + `isDefault`. */
  isTenantDefault: boolean;
}

/** The department's set plus the tenant's. Absent department = the caller's default department. */
export async function listSelectableWorkflows(departmentId?: string): Promise<SelectableWorkflow[]> {
  const result = await getJson<{ data: SelectableWorkflow[] }>(`${BASE}/workflows`, departmentId ? { departmentId } : undefined);
  return result.data;
}

// ─── templates and writing style ───

/** `resolvedFrom` of both resolvers. */
export type PersonalizationTier = 'explicit' | 'doctor' | 'department' | 'tenant' | 'default' | 'none';
export type PersonalizationVia = 'choice' | 'binding' | 'workflow' | 'tenant-default' | 'builtin' | 'profile';

/** `GET consultations/:id/document-template`. */
export interface ConsultationDocumentTemplate {
  slug: string;
  name: string | null;
  versionNumber: number | null;
  documentTemplateVersionId: string | null;
  resolvedFrom: PersonalizationTier;
  resolvedVia: PersonalizationVia;
  matchedVisitTypeKey: string | null;
  visitTypeKey: string;
  /** The sticky explicit choice, even when it no longer resolves. */
  overrideSlug: string | null;
  enforced: boolean;
}

export type SelectableTemplateTier = 'department' | 'tenant' | 'catalog' | 'default';

export interface SelectableTemplate {
  slug: string;
  name: string | null;
  tier: SelectableTemplateTier;
  visitTypeKeys: string[];
  isTenantDefault: boolean;
}

/** `GET consultations/:id/document-templates/selectable`. */
export interface SelectableTemplateList {
  data: SelectableTemplate[];
  departmentId: string | null;
  overrideSlug: string | null;
}

/** `GET consultations/:id/writing-style` — provenance and booleans only, never the style text. */
export interface ConsultationWritingStyle {
  resolvedFrom: PersonalizationTier;
  profileKind: 'doctor' | 'house' | null;
  profileId: string | null;
  styleApplied: boolean;
  rulesApplied: boolean;
}

function consultationPath(consultationId: string, suffix: string): string {
  return `${BASE}/${encodeURIComponent(consultationId)}/${suffix}`;
}

export function getConsultationDocumentTemplate(consultationId: string): Promise<ConsultationDocumentTemplate> {
  return getJson(consultationPath(consultationId, 'document-template'));
}

export function listSelectableDocumentTemplates(consultationId: string): Promise<SelectableTemplateList> {
  return getJson(consultationPath(consultationId, 'document-templates/selectable'));
}

export function getConsultationWritingStyle(consultationId: string): Promise<ConsultationWritingStyle> {
  return getJson(consultationPath(consultationId, 'writing-style'));
}

// ─── department while OPEN ───

/** The consultation row with its ETag — the If-Match for the department PATCH. */
export function getConsultationDetail(consultationId: string): Promise<WithEtag<PlaygroundConsultation>> {
  return getWithEtag(`${BASE}/${encodeURIComponent(consultationId)}`);
}

/** 409 `DEPARTMENT_FIXED_AT_OPEN` once the consultation has left OPEN; 400 `DEPARTMENT_NOT_ASSIGNED` for a foreign department. */
export async function changeConsultationDepartment(consultationId: string, departmentId: string, etag: string): Promise<WithEtag<PlaygroundConsultation>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(consultationId)}`, { departmentId }, etag);
}
