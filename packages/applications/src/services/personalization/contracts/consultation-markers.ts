/**
 * TASK-1102 stage C — the two `Consultation.metadata` markers the personalization
 * lanes share. Same shape as `workflow-selection.ts`: a namespaced key, a reader
 * that treats anything malformed as absent, and a writer that preserves every
 * other key (client-supplied metadata from `OpenConsultationRequest` survives).
 *
 *  - `departmentSource` (D-W0-2 a′): the effective department itself lives in
 *    `Consultation.departmentId`; this records only where it came from.
 *  - `documentTemplateOverride` (OD-5 a): the sticky explicit template choice.
 */
import type { JsonObject } from '@arcaai/domains';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const DEPARTMENT_SOURCE_METADATA_KEY = 'departmentSource';

/** `request` = the client sent it; `default` = the doctor's default department; `none` = no membership. */
export type DepartmentSource = 'request' | 'default' | 'none';

const DEPARTMENT_SOURCES: readonly DepartmentSource[] = ['request', 'default', 'none'];

export function readDepartmentSource(metadata: unknown): DepartmentSource | null {
  if (!isPlainObject(metadata)) return null;
  const value = metadata[DEPARTMENT_SOURCE_METADATA_KEY];
  return DEPARTMENT_SOURCES.includes(value as DepartmentSource) ? (value as DepartmentSource) : null;
}

export function withDepartmentSource(metadata: unknown, source: DepartmentSource): JsonObject {
  return { ...(isPlainObject(metadata) ? metadata : {}), [DEPARTMENT_SOURCE_METADATA_KEY]: source };
}

export const DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY = 'documentTemplateOverride';

export interface DocumentTemplateOverrideMarker {
  readonly slug: string;
  /** The principal that set it (user id, or the service account acting for a clinician). */
  readonly setBy?: string;
  /** ISO-8601. */
  readonly setAt?: string;
}

/** The sticky choice, or `null`. Callers must still re-verify the slug is selectable (it may have rotted). */
export function readDocumentTemplateOverride(metadata: unknown): DocumentTemplateOverrideMarker | null {
  if (!isPlainObject(metadata)) return null;
  const marker = metadata[DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY];
  if (!isPlainObject(marker)) return null;
  if (typeof marker.slug !== 'string' || marker.slug.length === 0) return null;
  return {
    slug: marker.slug,
    setBy: typeof marker.setBy === 'string' ? marker.setBy : undefined,
    setAt: typeof marker.setAt === 'string' ? marker.setAt : undefined,
  };
}

/** Sets the choice, or clears it when `slug` is `null`; every other key is preserved. */
export function withDocumentTemplateOverride(metadata: unknown, slug: string | null, setBy: string, setAt?: string): JsonObject {
  const base: Record<string, unknown> = { ...(isPlainObject(metadata) ? metadata : {}) };
  if (slug === null) {
    delete base[DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY];
    return base as JsonObject;
  }
  return {
    ...base,
    [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug, setBy, setAt: setAt ?? new Date().toISOString() },
  } as JsonObject;
}
