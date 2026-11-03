/**
 * TASK-1124 AC-7 — `GET consultations/:id/notes/:noteId/critical-term-flags`: authentication, and
 * 404-over-403 for an unknown or foreign consultation.
 *
 * Prerequisites: API on the test DB (`pnpm test:up:api`), seeded. NOT executed by the lane that wrote
 * it: the orchestrator runs the e2e suite after the merge. No seeded row carries flag rules, so the
 * flag content itself is covered by unit tests, not here.
 */
import { test, expect } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const UNKNOWN = '00000000-0000-0000-0000-000000000000';
const route = (id: string) => `/api/v1/consultations/${id}/notes/${UNKNOWN}/critical-term-flags`;

test.describe('TASK-1124 — note critical-term flags read', () => {
  let doctorToken: string;
  let ownerAdminToken: string;
  let foreignAdminToken: string;

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    expect(doctor?.token, 'doctor login failed').toBeTruthy();
    doctorToken = doctor!.token as string;
    const owner = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(owner?.token, 'owner-tenant admin login failed').toBeTruthy();
    ownerAdminToken = owner!.token as string;
    const foreign = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    expect(foreign?.token, 'foreign-tenant login failed').toBeTruthy();
    foreignAdminToken = foreign!.token as string;
  });

  test('an anonymous caller is refused', async ({ request }) => {
    expect((await request.get(route(UNKNOWN))).status()).toBe(401);
  });

  test('an unknown consultation is 404', async ({ request }) => {
    const response = await request.get(route(UNKNOWN), { headers: { Authorization: `Bearer ${doctorToken}` } });
    expect(response.status()).toBe(404);
  });

  test('a consultation of another tenant is 404, the same answer as an unknown id', async ({ request }) => {
    const list = await request.get('/api/v1/admin/consultations?limit=1', { headers: { Authorization: `Bearer ${ownerAdminToken}` } });
    expect(list.status()).toBe(200);
    const body = (await list.json()) as { data?: Array<{ id: string }>; items?: Array<{ id: string }> };
    const real = (body.data ?? body.items ?? [])[0]?.id;
    test.skip(!real, 'the seed carries no consultation in the owner tenant');

    const response = await request.get(route(real as string), { headers: { Authorization: `Bearer ${foreignAdminToken}` } });
    expect(response.status()).not.toBe(403);
    expect(response.status()).toBe(404);
  });
});
