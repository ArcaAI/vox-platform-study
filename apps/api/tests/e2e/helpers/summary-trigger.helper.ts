/**
 * TASK-1101 e2e fixtures: the note-generation trigger is `manual` by default (SYSTEM row), so a spec
 * that needs the note to be written on stop, or a note requested on a live row, must either stop the
 * consultation first (`startAndStop`) or open it in a spec-owned `AUTO_ON_STOP` department
 * (`createAutoOnStopDepartment`).
 *
 * Why a DEPARTMENT fixture and not a tenant switch: e2e runs `fullyParallel`, so a tenant-wide
 * `auto_on_stop` written by one spec would race every spec that relies on the default. A department
 * the spec creates and owns changes nothing for anyone else (department beats tenant), and its
 * doctor gets a (non-primary) membership so `consultations/open` may name it.
 *
 * Everything goes through the public HTTP surface.
 */
import { expect, type APIRequestContext } from '@playwright/test';
import { addDepartmentMembership, createDepartment, deleteDepartment, ifMatch, type Headers } from './task-1102.helper';

export const SUMMARY_TRIGGER_SETTING = '/api/v1/admin/settings/summary-trigger';
export const departmentSummaryTrigger = (departmentId: string): string => `/api/v1/admin/departments/${departmentId}/summary-trigger`;

export type DepartmentSummaryTrigger = 'MANUAL' | 'AUTO_ON_STOP' | null;

/** Read a department's current version (the `If-Match` of its next write). */
export async function departmentVersion(request: APIRequestContext, headers: Headers, departmentId: string): Promise<number> {
  const res = await request.get(`/api/v1/admin/departments/${departmentId}`, { headers });
  expect(res.status(), `read department ${departmentId}: ${await res.text()}`).toBe(200);
  return ((await res.json()) as { version: number }).version;
}

/** `PATCH admin/departments/:id/summary-trigger` at the department's current version. */
export async function setDepartmentSummaryTrigger(
  request: APIRequestContext,
  headers: Headers,
  departmentId: string,
  summaryTrigger: DepartmentSummaryTrigger,
) {
  const version = await departmentVersion(request, headers, departmentId);
  return request.patch(departmentSummaryTrigger(departmentId), { headers: ifMatch(headers, version), data: { summaryTrigger } });
}

/**
 * A fresh department of the caller's tenant set to `AUTO_ON_STOP`, with `doctorUserId` as a member.
 * `adminHeaders` is a tenant admin (or the tenant's service account). Remove it with `dropDepartment`.
 */
export async function createAutoOnStopDepartment(
  request: APIRequestContext,
  adminHeaders: Headers,
  doctorUserId: string,
  tag: string,
): Promise<string> {
  const departmentId = await createDepartment(request, adminHeaders, `t1101-${tag}`);
  const set = await setDepartmentSummaryTrigger(request, adminHeaders, departmentId, 'AUTO_ON_STOP');
  expect(set.status(), `set AUTO_ON_STOP on ${departmentId}: ${await set.text()}`).toBe(200);
  await addDepartmentMembership(request, adminHeaders, doctorUserId, departmentId);
  return departmentId;
}

export const dropDepartment = deleteDepartment;

/** Start capture and stop it again: the cheapest way to a STOPPED row (no STT session is bound, so the stop completes). */
export async function startAndStop(request: APIRequestContext, headers: Headers, consultationId: string): Promise<void> {
  const started = await request.post(`/api/v1/consultations/${consultationId}/recording/start`, { headers, data: {} });
  expect(started.status(), `recording/start: ${await started.text()}`).toBe(200);
  const stopped = await request.post(`/api/v1/consultations/${consultationId}/stop`, { headers, data: {} });
  expect(stopped.status(), `stop: ${await stopped.text()}`).toBe(200);
}

/**
 * Give an OPEN or live consultation the encounter input a `manual` note request needs: a STOPPED row with no transcript,
 * work note, case note or attachment for its encounter is 409 CONSULTATION_NO_ENCOUNTER_INPUT. Call it BEFORE `startAndStop`.
 */
export async function addCaseNote(
  request: APIRequestContext,
  headers: Headers,
  consultationId: string,
  content = 'Reports a dry cough for three days. No fever.',
): Promise<void> {
  const res = await request.post(`/api/v1/consultations/${consultationId}/context`, { headers, data: { type: 'CASE_NOTE', content } });
  expect([200, 201], `POST context: ${await res.text()}`).toContain(res.status());
}
