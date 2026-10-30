/**
 * `hope.documentTemplates` — which document template a note is written in (TASK-1102).
 *
 * Two surfaces, both business-plane and reachable by a user, an API key and a service account:
 *
 * ```
 * GET    /api/v1/tenants/me/document-templates                          -> listSelectable()
 * GET    /api/v1/users/me/document-template-assignments                 -> preferences.list()
 * GET    /api/v1/users/me/document-template-assignments/{visitType}     -> preferences.get()
 * PUT    /api/v1/users/me/document-template-assignments/{visitType}     -> preferences.set()
 * DELETE /api/v1/users/me/document-template-assignments/{visitType}     -> preferences.clear()
 * ```
 *
 * A clinician's bindings are the DOCTOR tier of the resolution chain (explicit choice -> doctor
 * (department, then general) -> department -> department workflow -> tenant -> tenant workflow ->
 * tenant default -> built-in SOAP). Once a consultation exists, read what it resolved to with
 * {@link ConsultationHandle.documentTemplate} and what it may choose with
 * {@link ConsultationHandle.selectableDocumentTemplates}.
 *
 * **Machine callers.** A service account has no clinician identity, so it MUST pass
 * `clinicianUserId` on every `preferences.*` call ({@link ClinicianRequiredError} locally, before
 * any request — the gateway's 400 `CLINICIAN_REQUIRED`). An API key acts for its bound user and may
 * name another clinician only when that user administers the tenant. The working tenant of a
 * service account binds at token exchange, so no `X-Tenant-Id` is ever sent.
 */

import { ClinicianRequiredError, NotFoundError } from '../core/errors';
import { toStrongValidator } from '../core/if-match';
import type { Transport } from '../core/transport';
import { encodePathSegment } from '../core/url';
import type { DocumentTemplateVisitTypeKey, MyDocumentTemplateAssignment, SelectableDocumentTemplateList } from '../types/personalization';

const ASSIGNMENTS_PATH = 'users/me/document-template-assignments';

/** Per-call options shared by every method here. */
export interface DocumentTemplateRequestOptions {
  signal?: AbortSignal;
}

/** Which clinician and department a `preferences.*` call is about. */
export interface DocumentTemplatePreferenceScope extends DocumentTemplateRequestOptions {
  /**
   * The clinician the binding belongs to. REQUIRED for a service-account client; an API key may
   * name only its bound user unless that user administers the tenant; a user JWT acts as itself.
   */
  clinicianUserId?: string;
  /** The department of the binding. Absent = the clinician's general binding (every department without its own). */
  departmentId?: string;
}

/** Names one binding: the scope plus its visit type. */
export interface DocumentTemplatePreferenceKey extends DocumentTemplatePreferenceScope {
  visitTypeKey: DocumentTemplateVisitTypeKey;
}

export interface SetDocumentTemplatePreferenceRequest extends DocumentTemplatePreferenceKey {
  /** Slug of a servable document template of this tenant (`listSelectable()`). */
  documentTemplateSlug: string;
  /**
   * `If-Match` — the binding's `version`, or `0` to assert "create". Omitted: read the binding first
   * and derive it (one extra round trip; `"0"` when there is none).
   */
  ifMatch?: string | number;
}

export interface ClearDocumentTemplatePreferenceRequest extends DocumentTemplatePreferenceKey {
  /** `If-Match` — the binding's `version`. Omitted: read the binding first and use its version. */
  ifMatch?: string | number;
}

function pathKey(visitTypeKey: DocumentTemplateVisitTypeKey): string {
  return encodePathSegment(visitTypeKey === '' ? 'any' : visitTypeKey);
}

export class DocumentTemplatePreferencesResource {
  constructor(
    private readonly transport: Transport,
    private readonly isServiceAccount: boolean,
  ) {}

  private query(scope: DocumentTemplatePreferenceScope, surface: string): Record<string, string | undefined> {
    if (this.isServiceAccount && !scope.clinicianUserId) throw new ClinicianRequiredError(surface);
    return { departmentId: scope.departmentId, clinicianUserId: scope.clinicianUserId };
  }

  /** Every DOCTOR-tier binding of the clinician (general and per-department); narrow with `departmentId`. */
  async list(scope: DocumentTemplatePreferenceScope = {}): Promise<MyDocumentTemplateAssignment[]> {
    const query = this.query(scope, 'documentTemplates.preferences.list');
    return this.transport.request<MyDocumentTemplateAssignment[]>({ path: ASSIGNMENTS_PATH, query, signal: scope.signal });
  }

  /** One binding. {@link NotFoundError} when there is none (or the named clinician is not in this tenant). */
  async get(key: DocumentTemplatePreferenceKey): Promise<MyDocumentTemplateAssignment> {
    const query = this.query(key, 'documentTemplates.preferences.get');
    return this.transport.request<MyDocumentTemplateAssignment>({
      path: `${ASSIGNMENTS_PATH}/${pathKey(key.visitTypeKey)}`,
      query,
      signal: key.signal,
    });
  }

  /**
   * Create or replace the binding. Replacing needs the current version as `If-Match`; this reads it
   * unless you pass `ifMatch`. A stale version is a {@link VersionConflictError} (412).
   *
   * @throws ClinicianRequiredError — service-account client without `clinicianUserId`.
   * @throws BadRequestError — 400 `DOCUMENT_TEMPLATE_NOT_SERVABLE`, `DEPARTMENT_NOT_ASSIGNED`, `VISIT_TYPE_INVALID`.
   */
  async set(request: SetDocumentTemplatePreferenceRequest): Promise<MyDocumentTemplateAssignment> {
    const query = this.query(request, 'documentTemplates.preferences.set');
    const ifMatch = request.ifMatch ?? (await this.currentVersion(request, 0));
    return this.transport.request<MyDocumentTemplateAssignment>({
      method: 'PUT',
      path: `${ASSIGNMENTS_PATH}/${pathKey(request.visitTypeKey)}`,
      query,
      body: { documentTemplateSlug: request.documentTemplateSlug },
      headers: { 'If-Match': toStrongValidator(ifMatch) },
      signal: request.signal,
    });
  }

  /** Soft-delete the binding; resolution then falls through to the next tier. */
  async clear(request: ClearDocumentTemplatePreferenceRequest): Promise<MyDocumentTemplateAssignment> {
    const query = this.query(request, 'documentTemplates.preferences.clear');
    const ifMatch = request.ifMatch ?? (await this.currentVersion(request));
    return this.transport.request<MyDocumentTemplateAssignment>({
      method: 'DELETE',
      path: `${ASSIGNMENTS_PATH}/${pathKey(request.visitTypeKey)}`,
      query,
      headers: { 'If-Match': toStrongValidator(ifMatch) },
      signal: request.signal,
    });
  }

  /** The binding's version; `whenMissing` (create intent) when `set` finds none, a NotFoundError otherwise. */
  private async currentVersion(key: DocumentTemplatePreferenceKey, whenMissing?: number): Promise<number> {
    try {
      return (await this.get(key)).version;
    } catch (error) {
      if (whenMissing !== undefined && error instanceof NotFoundError) return whenMissing;
      throw error;
    }
  }
}

export class DocumentTemplatesResource {
  /** The clinician's own bindings — the DOCTOR tier. */
  readonly preferences: DocumentTemplatePreferencesResource;

  constructor(
    private readonly transport: Transport,
    isServiceAccount = false,
  ) {
    this.preferences = new DocumentTemplatePreferencesResource(transport, isServiceAccount);
  }

  /**
   * `GET /api/v1/tenants/me/document-templates` — every template the caller's tenant may select as an
   * explicit choice before a consultation exists: tenant-bound templates, the rest of the servable
   * catalog and the built-in default, each with its `tier`. A department narrows it once a
   * consultation exists ({@link ConsultationHandle.selectableDocumentTemplates}).
   */
  async listSelectable(options: DocumentTemplateRequestOptions = {}): Promise<SelectableDocumentTemplateList> {
    return this.transport.request<SelectableDocumentTemplateList>({ path: 'tenants/me/document-templates', signal: options.signal });
  }
}
