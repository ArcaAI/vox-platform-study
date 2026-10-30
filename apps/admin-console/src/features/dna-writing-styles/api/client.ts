/**
 * DNA writing-style administration client (frame 33, capabilities-matrix row
 * 26). All paths are gateway-relative; the shared core prepends the BFF proxy
 * mount. List pagination is ONE-based on this controller (see types.ts).
 */

import { getJson, getWithEtag, patchWithEtag, postJson, putJson, request, versionFromEtag, deleteJson } from '@/shared/api';
import type { Paginated, WithEtag } from '@/shared/api';
import type {
  CreateDnaHouseStyleRequest,
  DnaDepartmentOption,
  DnaHouseStyle,
  DnaHouseStyleContent,
  UpdateDnaHouseStyleRequest,
  DnaDashboard,
  DnaErasureResult,
  DnaIngestJobStatus,
  DnaIngestRequest,
  DnaIngestResponse,
  DnaMemorySample,
  DnaMemorySummaryRow,
  DnaSchedule,
  DnaScheduleRunResult,
  ListDnaMemoryParams,
  UpdateDnaScheduleRequest,
  DnaJob,
  DnaJobStatus,
  DnaReport,
  DnaVersion,
  GenerateDnaReportRequest,
  ListDnaReportsParams,
  UpdateDnaReportRequest,
} from './types';

const BASE = 'admin/dna-writing-styles';

export function listDnaReports(params?: ListDnaReportsParams): Promise<Paginated<DnaReport>> {
  return getJson(BASE, params);
}

export function getDnaDashboard(): Promise<DnaDashboard> {
  return getJson(`${BASE}/dashboard`);
}

/**
 * Latest report for a doctor, keeping the ETag for the later PATCH. PHI-gated:
 * doctor reads stay tenant-pinned even for super admins (404 across tenants).
 */
export function getDoctorReport(doctorId: string): Promise<WithEtag<DnaReport>> {
  return getWithEtag(`${BASE}/doctor/${encodeURIComponent(doctorId)}`);
}

/** OCC PATCH: If-Match header + body expectedVersion derived from the ETag. */
export async function updateDnaReport(reportId: string, patch: UpdateDnaReportRequest, etag: string): Promise<WithEtag<DnaReport>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(reportId)}`, { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/** Queues a generation job; progress is tracked via jobs/:jobId (+ stream). */
export function generateDnaReport(doctorId: string, body: GenerateDnaReportRequest = {}): Promise<DnaJob> {
  return postJson(`${BASE}/generate/${encodeURIComponent(doctorId)}`, body);
}

/**
 * Erases a doctor's ENTIRE learned DNA writing-style profile (every owned report + its
 * versions) — the admin half of INV-240's "deletable by the clinician" requirement, for
 * offboarding or a compliance request without impersonating the doctor. Soft delete only;
 * idempotent (a doctor with no profile answers zero counts, not a 404).
 */
export function resetDoctorDnaProfile(doctorId: string): Promise<DnaErasureResult> {
  return deleteJson(`${BASE}/doctor/${encodeURIComponent(doctorId)}`);
}

export function listDnaVersions(reportId: string): Promise<DnaVersion[]> {
  return getJson(`${BASE}/${encodeURIComponent(reportId)}/versions`);
}

export function getDnaJobStatus(jobId: string): Promise<DnaJobStatus> {
  return getJson(`${BASE}/jobs/${encodeURIComponent(jobId)}`);
}

/** Gateway-relative SSE path for a job — pair with scope `dna_job:<jobId>`. */
export function dnaJobStreamPath(jobId: string): string {
  return `${BASE}/jobs/${encodeURIComponent(jobId)}/stream`;
}

/* TASK-1034 — memory (samples), ingest, schedule. */

export function listDnaMemorySummary(): Promise<DnaMemorySummaryRow[]> {
  return getJson(`${BASE}/memory/summary`);
}

export function listDnaMemory(params: ListDnaMemoryParams): Promise<Paginated<DnaMemorySample>> {
  return getJson(`${BASE}/memory`, params);
}

/** Soft delete (204). */
export function deleteDnaMemorySample(sampleId: string): Promise<void> {
  return deleteJson(`${BASE}/memory/${encodeURIComponent(sampleId)}`);
}

/** Business-plane ingest route (not under `admin/`); a tenant admin names the clinician. */
export function ingestDnaSamples(body: DnaIngestRequest): Promise<DnaIngestResponse> {
  return postJson('dna-writing-styles/ingest', body);
}

export function getDnaIngestJobStatus(jobId: string): Promise<DnaIngestJobStatus> {
  return getJson(`dna-writing-styles/ingest/jobs/${encodeURIComponent(jobId)}`);
}

export function getDnaSchedule(): Promise<DnaSchedule> {
  return getJson(`${BASE}/schedule`);
}

export function updateDnaSchedule(body: UpdateDnaScheduleRequest): Promise<DnaSchedule> {
  return putJson(`${BASE}/schedule`, body);
}

export function runDnaSchedule(): Promise<DnaScheduleRunResult> {
  return postJson(`${BASE}/schedule/run`, {});
}

/* TASK-1102 — house styles (hospital + department). Metadata lists; content only on request. */

const HOUSE_STYLES = `${BASE}/house-styles`;

export function listHouseStyles(): Promise<DnaHouseStyle[]> {
  return getJson(HOUSE_STYLES);
}

/** The decrypted style text + rules — read only when the editor opens; keeps the ETag for the PATCH. */
export function getHouseStyleContent(id: string): Promise<WithEtag<DnaHouseStyleContent>> {
  return getWithEtag(`${HOUSE_STYLES}/${encodeURIComponent(id)}`, { include: 'content' });
}

/** Created inactive; no If-Match (nothing to compare against yet). */
export function createHouseStyle(body: CreateDnaHouseStyleRequest): Promise<DnaHouseStyle> {
  return postJson(HOUSE_STYLES, body);
}

/** OCC PATCH: If-Match header + body expectedVersion derived from the ETag. */
export function updateHouseStyle(id: string, patch: UpdateDnaHouseStyleRequest, etag: string): Promise<WithEtag<DnaHouseStyle>> {
  return patchWithEtag(`${HOUSE_STYLES}/${encodeURIComponent(id)}`, { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/** Makes this the one active profile of its owner (department or tenant). If-Match required. */
export function activateHouseStyle(id: string, etag: string): Promise<WithEtag<DnaHouseStyle>> {
  return request<DnaHouseStyle>(`${HOUSE_STYLES}/${encodeURIComponent(id)}/activate`, { method: 'POST', etag });
}

/** Soft delete. If-Match required. */
export function deleteHouseStyle(id: string, etag: string): Promise<DnaHouseStyle> {
  return request<DnaHouseStyle>(`${HOUSE_STYLES}/${encodeURIComponent(id)}`, { method: 'DELETE', etag }).then((res) => res.data);
}

/**
 * The tenant's departments for the owner picker — a read of the EXISTING `admin/departments` route,
 * re-implemented here because features never import each other (rule 13). Answers a plain array.
 */
export function listDepartmentOptions(): Promise<DnaDepartmentOption[]> {
  return getJson('admin/departments', { includeDisabled: false });
}
