/**
 * TASK-1102 e2e fixtures shared by `task-1102-personalization.spec.ts` (T12, depth) and
 * `task-1102-personalization-cross-tenant.spec.ts` (T13, 404-over-403).
 *
 * Everything here goes through the public HTTP surface. Credentials come only from
 * `tests/helpers/e2e.helper.ts` (rule 05 §API Test Standard); nothing in the seed is edited —
 * a fixture the seed does not ship (a department admin, a doctor with two departments, an
 * isolated department) is CREATED through the admin API and removed again by the caller.
 */
import { expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import {
  DEFAULT_TENANT_KEY,
  SEEDED_SERVICE_ACCOUNT_CLIENT_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET,
  createTenantUser,
  loginUser,
} from '../../../../../tests/helpers';

// ─── Seeded identities (packages/database/src/prisma/db_main/seed/00-constants.ts) ─────────────

export const TENANT_GLOBAL = '50000000-0000-0000-0000-000000000000';
export const TENANT_ARCAAI = '50000000-0000-0000-0000-000000000001';

/** `SEED_ROLE_IDS` — SYSTEM-tenant roles every tenant reads. */
export const ROLE_DOCTOR = '00000000-0000-0000-0000-000000000010';
export const ROLE_DEPARTMENT_ADMIN = '00000000-0000-0000-0000-000000000013';

/** Global care-setting department the seeded Global clinicians belong to. */
export const GLOBAL_OPD = '70000000-0000-0000-0003-000000000001';

/** ArcaAI clinical departments (`SEED_DEPARTMENT_IDS.*_ARCAAI`). */
export const ARCAAI_GEN = '70000000-0000-0000-0001-000000000001';
export const ARCAAI_SURG = '70000000-0000-0000-0001-000000000010';
export const ARCAAI_ORTH = '70000000-0000-0000-0001-000000000013';

/** ArcaAI clinicians (`SEED_USER_IDS`). */
export const ARCAAI_DOCTOR = '70000000-0000-0000-0000-000000000040';
export const ARCAAI_DOCTOR_SURG = '70000000-0000-0000-0000-000000000042';

/** Seeded consultations (`09-consultation.ts`) used as cross-tenant probes. */
export const CONSULTATION_GLOBAL = '90000000-0000-0000-0000-000000000001';
export const CONSULTATION_ARCAAI = '90000000-0000-0000-0001-000000000001';

/** A well-formed id that names nothing: the "unknown" half of every 404-over-403 parity check. */
export const UNKNOWN_ID = '01960000-0000-7000-8000-00000000f102';

/** A slug no tenant serves (matches the `[a-z0-9_]{2,48}` slug grammar, so it passes the pipe). */
export const UNSERVABLE_SLUG = 'no_such_template_t1102';

/** The core palette — the only palette a consultation workflow set lives on. */
export const CORE_PALETTE = 'core';

export const TEST_PASSWORD = 'Password123!';

// ─── Header builders ───────────────────────────────────────────────────────────────────────────

export type Headers = Record<string, string>;

export const bearer = (token: string): Headers => ({ Authorization: `Bearer ${token}` });
export const svc = (token: string): Headers => ({ 'X-Service-Account-Token': token });
export const apiKey = (key: string): Headers => ({ 'X-API-Key': key });
/** RFC 7232 strong validator for a row version. */
export const ifMatch = (headers: Headers, version: number): Headers => ({ ...headers, 'If-Match': `"${version}"` });

// ─── Credentials ─────────────────────────────────────────────────────────────────────────────

/** Exchange the seeded ArcaAI service account for an opaque token (tenant bound at exchange). */
export async function serviceAccountToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/service-token', {
    data: { clientId: SEEDED_SERVICE_ACCOUNT_CLIENT_ID, clientSecret: SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET },
  });
  expect(res.status(), 'service-token exchange').toBe(200);
  return (await res.json()).accessToken as string;
}

/** Login into `__GLOBAL__` (or another tenant key) and return the bearer token. */
export async function login(
  request: APIRequestContext,
  username: string,
  password: string,
  tenantKey: string | undefined = DEFAULT_TENANT_KEY,
): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `login ${username}`).not.toBeNull();
  return session!.token;
}

// ─── Response helpers ──────────────────────────────────────────────────────────────────────────

export function listOf<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  const data = (body as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? (data as T[]) : [];
}

/** The coded error a refusal carries (`body.code`), or `undefined` for a body without one. */
export async function codeOf(res: APIResponse): Promise<string | undefined> {
  try {
    return ((await res.json()) as { code?: string }).code;
  } catch {
    return undefined;
  }
}

/** A patient id unique to this run, so `open` always takes its create branch. */
export const uniquePatientId = (tag: string): string => `PAT-T1102-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

export const uniqueSuffix = (): string => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// ─── Discovery ───────────────────────────────────────────────────────────────────────────────

/**
 * Slugs of SERVABLE document templates in the caller's tenant: the `tenant` and `catalog` tiers of
 * `GET tenants/me/document-templates` (the `default` tier is the built-in floor, not a row).
 */
export async function servableSlugs(request: APIRequestContext, headers: Headers): Promise<string[]> {
  const res = await request.get('/api/v1/tenants/me/document-templates', { headers });
  expect(res.status(), `tenants/me/document-templates: ${await res.text()}`).toBe(200);
  const body = (await res.json()) as { data: Array<{ slug: string; tier: string }> };
  return [...new Set(body.data.filter((entry) => entry.tier === 'tenant' || entry.tier === 'catalog').map((entry) => entry.slug))];
}

/** Slugs of PUBLISHED, active workflow definitions on the core palette of the caller's tenant. */
export async function publishedCoreWorkflowSlugs(request: APIRequestContext, headers: Headers): Promise<string[]> {
  const res = await request.get('/api/v1/admin/workflow-definitions?limit=100', { headers });
  if (!res.ok()) return [];
  const rows = listOf<{ slug?: string; status?: string; isActive?: boolean; paletteKey?: string }>(await res.json());
  return [
    ...new Set(
      rows
        .filter(
          (row) =>
            row.slug && row.status === 'PUBLISHED' && row.isActive !== false && (row.paletteKey === undefined || row.paletteKey === CORE_PALETTE),
        )
        .map((row) => row.slug as string),
    ),
  ];
}

export interface WorkflowAssignmentRow {
  id: string;
  scope: string;
  scopeId?: string | null;
  paletteKey: string;
  workflowDefinitionSlug: string;
  isDefault: boolean;
  version: number;
}

export async function coreWorkflowAssignments(request: APIRequestContext, headers: Headers): Promise<WorkflowAssignmentRow[]> {
  const res = await request.get(`/api/v1/admin/workflow-assignments?paletteKey=${CORE_PALETTE}`, { headers });
  expect(res.status(), `list workflow assignments: ${await res.text()}`).toBe(200);
  return listOf<WorkflowAssignmentRow>(await res.json()).filter((row) => row.paletteKey === CORE_PALETTE);
}

// ─── Fixture builders (created through the API, removed by the caller) ─────────────────────────

export async function createDepartment(request: APIRequestContext, headers: Headers, prefix: string): Promise<string> {
  const res = await request.post('/api/v1/admin/departments', { headers, data: { name: `${prefix}-${uniqueSuffix()}` } });
  expect(res.status(), `create department ${prefix}: ${await res.text()}`).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

export async function deleteDepartment(request: APIRequestContext, headers: Headers, id: string | undefined): Promise<void> {
  if (!id) return;
  await request.delete(`/api/v1/admin/departments/${id}`, { headers }).catch(() => undefined);
}

/**
 * A throwaway DOCTOR of `__GLOBAL__` whose PRIMARY department is `departmentId` (TASK-983 R6: role
 * and department ride on the create). Returns its id and username.
 */
export async function createDoctor(
  request: APIRequestContext,
  superAdminGlobalToken: string,
  departmentId: string,
  tag: string,
): Promise<{ id: string; username: string }> {
  const username = `t1102_${tag}_${uniqueSuffix()}`;
  const res = await createTenantUser(request, superAdminGlobalToken, {
    username,
    password: TEST_PASSWORD,
    email: `${username}@example.com`,
    roleId: ROLE_DOCTOR,
    departmentId,
    isPrimaryDepartment: true,
  });
  expect(res.status(), `create throwaway doctor ${username}: ${await res.text()}`).toBeLessThan(300);
  return { id: ((await res.json()) as { id: string }).id, username };
}

export async function addDepartmentMembership(request: APIRequestContext, headers: Headers, userId: string, departmentId: string): Promise<void> {
  const res = await request.post(`/api/v1/admin/users/${userId}/departments`, { headers, data: { departmentId, isPrimary: false } });
  expect(res.status(), `add membership: ${await res.text()}`).toBeLessThan(300);
}

/** Grant `DEPARTMENT_ADMIN` administering `departmentIds` (AC-12, D-W0-1 c). Returns the assignment id. */
export async function grantDepartmentAdmin(request: APIRequestContext, headers: Headers, userId: string, departmentIds: string[]): Promise<string> {
  const res = await request.post(`/api/v1/admin/users/${userId}/roles`, {
    headers,
    data: { roleId: ROLE_DEPARTMENT_ADMIN, scopeOverrides: { departmentIds } },
  });
  expect([200, 201], `grant DEPARTMENT_ADMIN: ${await res.text()}`).toContain(res.status());
  return ((await res.json()) as { id: string }).id;
}

export async function deleteUser(request: APIRequestContext, headers: Headers, userId: string | undefined, roleAssignmentId?: string): Promise<void> {
  if (!userId) return;
  if (roleAssignmentId) {
    await request.delete(`/api/v1/admin/users/${userId}/roles/${roleAssignmentId}`, { headers }).catch(() => undefined);
  }
  await request.delete(`/api/v1/admin/users/${userId}`, { headers }).catch(() => undefined);
}

/** Soft-delete a versioned row at its CURRENT version (re-read first), ignoring failures. */
export async function deleteVersioned(request: APIRequestContext, headers: Headers, path: string): Promise<void> {
  const current = await request.get(path, { headers }).catch(() => undefined);
  if (!current || current.status() !== 200) return;
  const { version } = (await current.json()) as { version: number };
  await request.delete(path, { headers: ifMatch(headers, version) }).catch(() => undefined);
}

/** Open a consultation and return its body; asserts 201. */
export async function openConsultation(
  request: APIRequestContext,
  headers: Headers,
  data: Record<string, unknown>,
): Promise<{ id: string; departmentId: string | null; doctorId: string; version: number }> {
  const res = await request.post('/api/v1/consultations/open', { headers, data });
  expect(res.status(), `open: ${await res.text()}`).toBe(201);
  return (await res.json()) as { id: string; departmentId: string | null; doctorId: string; version: number };
}

/** The exact key set `GET consultations/:id/writing-style` may return — provenance only, never text (AC-14). */
export const WRITING_STYLE_KEYS = ['profileId', 'profileKind', 'resolvedFrom', 'rulesApplied', 'styleApplied'];

export const RESOLVED_FROM = ['explicit', 'doctor', 'department', 'tenant', 'default', 'none'];
export const RESOLVED_VIA = ['choice', 'binding', 'workflow', 'tenant-default', 'builtin', 'profile'];
