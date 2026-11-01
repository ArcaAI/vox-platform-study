/**
 * TASK-1105 e2e fixture: a SPEC-OWNED tenant with the capture-lock settings switched on.
 *
 * Why a tenant and not a department: `consultation.capture.exclusive` and
 * `consultation.capture.stopIsFinal` are `maxScope: 'tenant'`, and e2e runs `fullyParallel` — a
 * tenant-wide switch on a seeded tenant would race every other spec that posts `/start` (and
 * `stopIsFinal` would break any that starts after a stop). A throwaway tenant changes nothing for
 * anyone else. It is created by the platform super admin through the public API, carries one
 * department and one throwaway DOCTOR, and is removed (settings reset first) by `dropCaptureTenant`.
 *
 * ASSUMPTIONS for the orchestrator to verify at run time:
 *   - `POST admin/tenants` provisions the reference set (TASK-890), so the new tenant resolves the
 *     realtime ASR agent a stream session names.
 *   - the seeded DOCTOR role (`ROLE_DOCTOR`) is assignable in a new tenant by the super admin
 *     acting with `X-Tenant-Id`.
 *   - the super admin with `X-Tenant-Id` writes the tenant row of a registry key
 *     (`PUT admin/settings/registry/:key { scope: 'tenant' }`) and grants consent in that tenant.
 */
import { expect, type APIRequestContext } from '@playwright/test';
import { SEEDED_USERS, loginUser } from '../../../../../tests/helpers';
import { ROLE_DOCTOR, TEST_PASSWORD, bearer, ifMatch, uniqueSuffix, type Headers } from './task-1102.helper';

export const REGISTRY = '/api/v1/admin/settings/registry';
export const CAPTURE_EXCLUSIVE_KEY = 'consultation.capture.exclusive';
export const CAPTURE_STOP_IS_FINAL_KEY = 'consultation.capture.stopIsFinal';
export const LIFECYCLE_V2: Headers = { 'X-Hope-Lifecycle': '2' };

/** The `holder` of a 409 `CONSULTATION_CAPTURE_HELD`: exactly these keys, never a session / user id (AC-3). */
export const CAPTURE_HELD_HOLDER_KEYS = ['credentialClass', 'heldByCaller', 'heldSince', 'leaseExpiresAt', 'status'];

export interface CaptureTenant {
  tenantId: string;
  tenantKey: string;
  /** The platform super admin, acting in the spec tenant (`X-Tenant-Id`). */
  admin: Headers;
  /** The super admin's own headers, without the tenant (for the tenant delete). */
  platform: Headers;
  doctorId: string;
  doctorUsername: string;
  /** The throwaway doctor's JWT, logged into the spec tenant. */
  doctor: Headers;
}

/** A fresh tenant + department + DOCTOR. Remove it with {@link dropCaptureTenant}. */
export async function provisionCaptureTenant(request: APIRequestContext, tag: string): Promise<CaptureTenant> {
  const login = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
  expect(login, 'super_admin login failed — is the stack seeded?').toBeTruthy();
  const platform = bearer(login!.token);

  const suffix = uniqueSuffix().toUpperCase();
  const tenantKey = `T1105_${tag.toUpperCase()}_${suffix}`;
  const created = await request.post('/api/v1/admin/tenants', { headers: platform, data: { name: `TASK-1105 ${tag} ${suffix}`, key: tenantKey } });
  expect(created.status(), `create spec tenant: ${await created.text()}`).toBe(201);
  const tenantId = ((await created.json()) as { id: string }).id;
  const admin: Headers = { ...platform, 'X-Tenant-Id': tenantId };

  const department = await request.post('/api/v1/admin/departments', { headers: admin, data: { name: `t1105-${tag}-${suffix}` } });
  expect(department.status(), `create department: ${await department.text()}`).toBe(201);
  const departmentId = ((await department.json()) as { id: string }).id;

  const doctorUsername = `t1105_${tag}_${suffix}`.toLowerCase();
  const user = await request.post('/api/v1/admin/users', {
    headers: admin,
    data: {
      username: doctorUsername,
      password: TEST_PASSWORD,
      email: `${doctorUsername}@example.com`,
      isServiceAccount: false,
      roleId: ROLE_DOCTOR,
      departmentId,
      isPrimaryDepartment: true,
    },
  });
  expect(user.status(), `create doctor: ${await user.text()}`).toBeLessThan(300);
  const doctorId = ((await user.json()) as { id: string }).id;

  const doctorLogin = await loginUser(request, doctorUsername, TEST_PASSWORD, tenantKey);
  expect(doctorLogin, `login ${doctorUsername} into ${tenantKey}`).toBeTruthy();

  return { tenantId, tenantKey, admin, platform, doctorId, doctorUsername, doctor: bearer(doctorLogin!.token) };
}

/** Write the TENANT row of a boolean registry key (If-Match when a row exists). */
export async function setTenantSetting(request: APIRequestContext, tenant: CaptureTenant, key: string, value: boolean): Promise<void> {
  const current = await request.get(`${REGISTRY}/${key}?scope=tenant&tenantId=${tenant.tenantId}`, { headers: tenant.admin });
  expect(current.status(), `read ${key}: ${await current.text()}`).toBe(200);
  const version = ((await current.json()) as { version?: number }).version ?? 0;
  const headers = version > 0 ? ifMatch(tenant.admin, version) : tenant.admin;
  const res = await request.put(`${REGISTRY}/${key}`, { headers, data: { value, scope: 'tenant' } });
  // The registry refuses a no-op write (400 "No changes to write to"): the row already holds `value`.
  if (res.status() === 400 && (await res.text()).includes('No changes to write to')) return;
  expect([200, 201], `PUT ${key}=${value}: ${await res.text()}`).toContain(res.status());
}

/** Reset the tenant row of a registry key (back to the SYSTEM default). Never throws. */
export async function resetTenantSetting(request: APIRequestContext, tenant: CaptureTenant, key: string): Promise<void> {
  await request.delete(`${REGISTRY}/${key}?scope=tenant`, { headers: tenant.admin }).catch(() => undefined);
}

/** Reset both capture settings, then delete the user and the tenant. Never throws. */
export async function dropCaptureTenant(request: APIRequestContext, tenant: CaptureTenant | undefined): Promise<void> {
  if (!tenant) return;
  await resetTenantSetting(request, tenant, CAPTURE_EXCLUSIVE_KEY);
  await resetTenantSetting(request, tenant, CAPTURE_STOP_IS_FINAL_KEY);
  await request.delete(`/api/v1/admin/users/${tenant.doctorId}`, { headers: tenant.admin }).catch(() => undefined);
  await request.delete(`/api/v1/admin/tenants/${tenant.tenantId}`, { headers: tenant.platform }).catch(() => undefined);
}

/** Grant AI_DOCUMENTATION consent for a patient of the spec tenant (the `start` consent checkpoint). */
export async function grantConsent(request: APIRequestContext, tenant: CaptureTenant, externalPatientId: string): Promise<void> {
  const res = await request.post('/api/v1/admin/consent-grants', {
    headers: tenant.admin,
    data: { externalPatientId, purpose: 'AI_DOCUMENTATION', grantMethod: 'VERBAL_ATTESTED' },
  });
  expect([200, 201], `POST admin/consent-grants: ${await res.text()}`).toContain(res.status());
}

export const uniquePatient = (tag: string): string => `e2e-1105-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/** Open a consultation for a consented patient; returns its id. */
export async function openConsented(
  request: APIRequestContext,
  tenant: CaptureTenant,
  tag: string,
  headers: Headers = tenant.doctor,
): Promise<{ id: string; patientId: string }> {
  const patientId = uniquePatient(tag);
  const res = await request.post('/api/v1/consultations/open', { headers: { ...headers, ...LIFECYCLE_V2 }, data: { patientId } });
  expect([200, 201], `open: ${await res.text()}`).toContain(res.status());
  await grantConsent(request, tenant, patientId);
  return { id: ((await res.json()) as { id: string }).id, patientId };
}
