/**
 * Department administration client (frame 30, capabilities-matrix row 23).
 * Envelope note: the list/roots/children reads return PLAIN ARRAYS (the
 * controller's `@ApiEndpoint(multi: true)` is Swagger-only sugar); only
 * :id/users answers with the house `Paginated` envelope.
 */

import { deleteJson, getJson, getWithEtag, patchWithEtag, postJson, versionFromEtag } from '@/shared/api';
import type { ListParams, Paginated, WithEtag } from '@/shared/api';
import { CORE_PALETTE_KEY } from '@arcaai/workflow-contract';
import type {
  CreateDepartmentRequest,
  DepartmentHouseStyleSummary,
  DepartmentWorkflowAssignment,
  Department,
  DepartmentMember,
  ListDepartmentsParams,
  PromptTemplateOption,
  UpdateDepartmentPromptConfigRequest,
  UpdateDepartmentRequest,
  UpdateDepartmentSummaryTriggerRequest,
} from './types';

const BASE = 'admin/departments';

export function listDepartments(params?: ListDepartmentsParams): Promise<Department[]> {
  return getJson(BASE, params);
}

export function listRootDepartments(): Promise<Department[]> {
  return getJson(`${BASE}/roots`);
}

export function listDepartmentChildren(id: string): Promise<Department[]> {
  return getJson(`${BASE}/${encodeURIComponent(id)}/children`);
}

/** Detail read keeping the ETag for the later If-Match PATCH. */
export function getDepartment(id: string): Promise<WithEtag<Department>> {
  return getWithEtag(`${BASE}/${encodeURIComponent(id)}`);
}

export function getDepartmentByCode(code: string): Promise<WithEtag<Department>> {
  return getWithEtag(`${BASE}/code/${encodeURIComponent(code)}`);
}

export function listDepartmentUsers(id: string, params?: ListParams): Promise<Paginated<DepartmentMember>> {
  return getJson(`${BASE}/${encodeURIComponent(id)}/users`, params);
}

/**
 * Select catalog for the prompt-config pane: id + name of the working tenant's
 * prompt templates. A read of the EXISTING admin/prompt-templates route (the
 * paginated envelope, 1-based page) — no backend change, just consumed here so
 * the department feature stays self-contained (features can't import each other).
 */
export function listPromptTemplateOptions(): Promise<PromptTemplateOption[]> {
  return getJson<Paginated<PromptTemplateOption>>('admin/prompt-templates', { page: 1, limit: 100 }).then((res) =>
    res.data.map((template) => ({ id: template.id, name: template.name })),
  );
}

/**
 * TASK-1102 — the tenant's consultation workflow assignments (every tier, default flagged). A READ
 * of `admin/workflow-assignments` for the department summary; the write belongs to Workflow
 * assignments. The consultation palette is the core palette.
 */
export function listConsultationWorkflowAssignments(): Promise<DepartmentWorkflowAssignment[]> {
  return getJson('admin/workflow-assignments', { paletteKey: CORE_PALETTE_KEY });
}

/** TASK-1102 — house styles (metadata only) for the department summary; the editor is DNA › House styles. */
export function listHouseStyleSummaries(): Promise<DepartmentHouseStyleSummary[]> {
  return getJson('admin/dna-writing-styles/house-styles');
}

export function createDepartment(body: CreateDepartmentRequest): Promise<Department> {
  return postJson(BASE, body);
}

/** OCC PATCH: If-Match header + body expectedVersion derived from the ETag. */
export function updateDepartment(id: string, patch: UpdateDepartmentRequest, etag: string): Promise<WithEtag<Department>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(id)}`, { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/** OCC PATCH of the prompt slots (bridges to Agents & Prompt Templates). */
export function updateDepartmentPromptConfig(id: string, patch: UpdateDepartmentPromptConfigRequest, etag: string): Promise<WithEtag<Department>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(id)}/prompt-config`, { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/** TASK-1101 — OCC PATCH of the note-generation trigger (narrow route; null = inherit). */
export function updateDepartmentSummaryTrigger(id: string, patch: UpdateDepartmentSummaryTriggerRequest, etag: string): Promise<WithEtag<Department>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(id)}/summary-trigger`, { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/** Soft delete (400 when the department still has children). */
export function deleteDepartment(id: string): Promise<Department> {
  return deleteJson(`${BASE}/${encodeURIComponent(id)}`);
}
