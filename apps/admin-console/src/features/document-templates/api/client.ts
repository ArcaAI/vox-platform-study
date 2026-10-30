/**
 * `DocumentTemplate` administration. All paths are gateway-relative
 * under the `/api/hope` BFF proxy, mirroring
 * `apps/api/src/modules/document-template/document-template.controller.ts`.
 *
 * `tenantId` is never sent: the controller reads it off CLS, so there is
 * nothing here for a caller to forge. Cross-tenant ids answer 404, never 403.
 *
 * OCC: only `PATCH :id` (metadata) requires If-Match. `publish` and `pin` are
 * NOT If-Match gated — the server validates the target shape/version itself,
 * exactly as on the context-schema surface.
 */

import { deleteJson, getJson, getWithEtag, patchWithEtag, postJson, request, versionFromEtag } from '@/shared/api';
import type { WithEtag } from '@/shared/api';
import type {
  AssignmentDepartment,
  AssignmentUser,
  CreateDocumentTemplateAssignmentRequest,
  CreateDocumentTemplateRequest,
  DocumentTemplateAssignment,
  DocumentTemplateAssignmentResolution,
  ListDocumentTemplateAssignmentsParams,
  ResolveDocumentTemplateParams,
  UpdateDocumentTemplateAssignmentRequest,
  DocumentTemplate,
  DocumentTemplatePreview,
  DocumentTemplateUsage,
  DocumentTemplateVersion,
  EffectiveDocumentTemplateBundle,
  PinDocumentTemplateVersionRequest,
  PublishDocumentTemplateRequest,
  UpdateDocumentTemplateRequest,
} from './types';

const BASE = 'admin/document-templates';

const templatePath = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

/** No query filters — the controller reads only the caller's tenant off CLS. */
export function listDocumentTemplates(): Promise<DocumentTemplate[]> {
  return getJson(BASE);
}

/** Detail read keeping the ETag for the later Settings PATCH. */
export function getDocumentTemplate(id: string): Promise<WithEtag<DocumentTemplate>> {
  return getWithEtag(templatePath(id));
}

export function createDocumentTemplate(body: CreateDocumentTemplateRequest): Promise<DocumentTemplate> {
  return postJson(BASE, body);
}

/** OCC PATCH: If-Match header + body `expectedVersion` derived from the ETag. Metadata only — the shape is never edited in place. */
export function updateDocumentTemplate(id: string, patch: UpdateDocumentTemplateRequest, etag: string): Promise<WithEtag<DocumentTemplate>> {
  return patchWithEtag(templatePath(id), { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/** Soft delete. Published versions are NOT removed — a document generated against one must resolve it forever. */
export function deleteDocumentTemplate(id: string): Promise<DocumentTemplate> {
  return deleteJson(templatePath(id));
}

/** TASK-1081 — the agents and workflows that produce this document, and whether it is the tenant default. */
export function getDocumentTemplateUsage(id: string): Promise<DocumentTemplateUsage> {
  return getJson(`${templatePath(id)}/usage`);
}

/** TASK-1082 — dry-run preview of one version (default: the pin). POST only because it takes a body; it writes nothing. */
export function previewDocumentTemplate(id: string, versionNumber?: number): Promise<DocumentTemplatePreview> {
  return postJson(`${templatePath(id)}/preview`, versionNumber === undefined ? {} : { versionNumber });
}

/** Immutable published versions, newest first. */
export function listDocumentTemplateVersions(id: string): Promise<DocumentTemplateVersion[]> {
  return getJson(`${templatePath(id)}/versions`);
}

/**
 * Validate a shape, COMPILE it, publish both as a new immutable version, and
 * pin it. Not If-Match gated; a 400 carries `problems` (structural) or
 * `breakingChanges` (refused break) on the body, surfaced via
 * `GatewayError.details`.
 */
export function publishDocumentTemplate(id: string, body: PublishDocumentTemplateRequest): Promise<DocumentTemplate> {
  return postJson(`${templatePath(id)}/publish`, body);
}

/** Move the pin to an already-published version — the rollback path. */
export function pinDocumentTemplateVersion(id: string, versionNumber: number): Promise<DocumentTemplate> {
  const body: PinDocumentTemplateVersionRequest = { versionNumber };
  return postJson(`${templatePath(id)}/pin`, body);
}

/**
 * What the server actually resolves for this tenant (`tenants/me/document-template`). The console's own
 * derivation (`lib/effective-template.ts`) is an estimate; this is the answer (TASK-1080 F31). An
 * unconfigured tenant gets a 200 with null fields.
 */
export function getEffectiveDocumentTemplate(): Promise<EffectiveDocumentTemplateBundle> {
  return getJson('tenants/me/document-template');
}

// ---------------------------------------------------------------------------
// TASK-1102 — visit-typed assignments. PATCH and DELETE require If-Match (428 without, 412 on drift).
// ---------------------------------------------------------------------------

const ASSIGNMENTS_BASE = 'admin/document-template-assignments';

const assignmentPath = (id: string) => `${ASSIGNMENTS_BASE}/${encodeURIComponent(id)}`;

/** Strong validator for a row version, as the gateway mints it (`"7"`). */
export function etagFromAssignmentVersion(version: number): string {
  return `"${version}"`;
}

export function listDocumentTemplateAssignments(params?: ListDocumentTemplateAssignmentsParams): Promise<DocumentTemplateAssignment[]> {
  return getJson(ASSIGNMENTS_BASE, { ...params });
}

export function createDocumentTemplateAssignment(body: CreateDocumentTemplateAssignmentRequest): Promise<DocumentTemplateAssignment> {
  return postJson(ASSIGNMENTS_BASE, body);
}

/** Re-point one row at another template. The body carries ONLY the slug — the DTO whitelist rejects `expectedVersion`. */
export function updateDocumentTemplateAssignment(
  id: string,
  body: UpdateDocumentTemplateAssignmentRequest,
  etag: string,
): Promise<DocumentTemplateAssignment> {
  return patchWithEtag<DocumentTemplateAssignment>(assignmentPath(id), body, etag).then((res) => res.data);
}

/** Soft delete: the tier falls through to the next step of the chain. */
export function deleteDocumentTemplateAssignment(id: string, etag: string): Promise<DocumentTemplateAssignment> {
  return request<DocumentTemplateAssignment>(assignmentPath(id), { method: 'DELETE', etag }).then((res) => res.data);
}

/** Dry-run of the tier chain for a synthetic consultation. Writes nothing. */
export function resolveDocumentTemplate(params: ResolveDocumentTemplateParams): Promise<DocumentTemplateAssignmentResolution> {
  return getJson(`${ASSIGNMENTS_BASE}/resolve`, { ...params });
}

/**
 * Matrix rows — a read of the EXISTING `admin/departments` route, re-implemented here because features never
 * import each other (rule 13). It answers a plain array.
 */
export function listAssignmentDepartments(): Promise<AssignmentDepartment[]> {
  return getJson('admin/departments', { includeDisabled: false });
}

/** Doctor labels — the existing `admin/users` list (offset-paginated envelope). */
export function listAssignmentUsers(): Promise<AssignmentUser[]> {
  return getJson<{ data: AssignmentUser[] }>('admin/users', { limit: 500 }).then((page) => page.data);
}
