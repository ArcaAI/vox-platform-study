/**
 * TASK-1115 (T8) — the clinician's NAME, captured from the consultation context payload.
 *
 * Builds on TASK-950: a service account opens a consultation naming the clinician by STAFF ID;
 * HOPE resolves or provisions the user. TASK-1115 adds two optional marker fields
 * (`firstNameField` / `lastNameField`) whose values land on the `UserProfile`, with the owner
 * rule "set on provisioning, later fill ONLY while blank, never overwrite".
 *
 * Cases: (1) provision with name; (2) a later different name is ignored; (3) an admin-set name
 * is kept; (4) a bad name is 400 USER_IDENTITY_NAME_INVALID and is not echoed; (5) a Malayalam
 * chillu written with ZWJ is accepted; (6) another tenant's user with the same staff id is not
 * touched; plus (7) a blank profile IS filled on a later open.
 *
 * --- Fixtures -------------------------------------------------------------------------------------
 * A spec-created schema is NOT consulted (the open is governed by workflow `arcaai-gen-consultation`,
 * bound to ArcaAI's effective schema). So, like TASK-950/951, it publishes a version with its own kind +
 * marker and pins it; afterAll pins the original back. It also gives a Global-tenant user a staff id for
 * case 6 and restores it. Staff ids are unique per run. It shares the ArcaAI schema pin with the
 * task-950/951 specs: do not run those concurrently with this one.
 *
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1115-clinician-name-capture
 */

import { test, expect, type APIRequestContext } from '@playwright/test';
import { SEEDED_USERS, loginUser } from '../../../../tests/helpers';

test.describe.configure({ mode: 'serial' });

const SVC_CLIENT_ID = 'hope_svc_a4ca1a11ad3141b0c0de0001';
const SVC_CLIENT_SECRET = 'hope_svcsec_test_4f0b1d7a2e6c48b39a15d0c7e2f83b6104d9a7c5e18f2b6039d4c8a71e0b5f2d';

const ARCAAI_TENANT = '50000000-0000-0000-0000-000000000001';
const GLOBAL_TENANT = '50000000-0000-0000-0000-000000000000';

const GEN_ARCAAI = '70000000-0000-0000-0001-000000000001';
const OPEN = '/api/v1/consultations/open';
const SCHEMAS = '/api/v1/admin/consultation-context-schemas';
const USERS = '/api/v1/admin/users';

const KIND_KEY = 'clinician';
const ID_FIELD = 'staff_id';
const FIRST_FIELD = 'given_name';
const LAST_FIELD = 'family_name';

const RUN = `${Date.now()}`;
const staffId = (tag: string) => `DR-1115-${tag}-${RUN}`;
const patientId = () => `PAT-T1115-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

const svcHeaders = (token: string) => ({ 'X-Service-Account-Token': token, 'Content-Type': 'application/json' });
const adminHeaders = (jwt: string, tenant = ARCAAI_TENANT) => ({
  Authorization: `Bearer ${jwt}`,
  'X-Tenant-Id': tenant,
  'Content-Type': 'application/json',
});

const ctx = (id: string, first?: string, last?: string) => ({
  [KIND_KEY]: {
    [ID_FIELD]: id,
    ...(first !== undefined ? { [FIRST_FIELD]: first } : {}),
    ...(last !== undefined ? { [LAST_FIELD]: last } : {}),
  },
});

test.describe('TASK-1115 — clinician name capture from the context payload', () => {
  let svcToken: string;
  let adminJwt: string;
  let schemaId: string;
  let originalPinnedVersion: number;
  let globalDoctorOriginalStaffId: string | null | undefined;

  const open = (request: APIRequestContext, context: unknown) =>
    request.post(OPEN, { headers: svcHeaders(svcToken), data: { patientId: patientId(), departmentId: GEN_ARCAAI, language: 'en', context } });

  const profileOf = async (request: APIRequestContext, userId: string, tenant = ARCAAI_TENANT) => {
    const res = await request.get(`${USERS}/${userId}/profile`, { headers: adminHeaders(adminJwt, tenant) });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as { firstName: string | null; lastName: string | null; staffId: string | null; version?: number; _version?: number };
  };

  test.beforeAll(async ({ request }) => {
    const token = await request.post('/api/v1/auth/service-token', { data: { clientId: SVC_CLIENT_ID, clientSecret: SVC_CLIENT_SECRET } });
    expect(token.status(), 'service-token exchange').toBe(200);
    svcToken = (await token.json()).accessToken;

    const superAdmin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    expect(superAdmin, 'super-admin login').not.toBeNull();
    adminJwt = superAdmin!.token;

    // The schema an open for GEN_ARCAAI resolves to. A spec-created schema is NOT consulted (the workflow
    // `arcaai-gen-consultation` is bound to ArcaAI's effective schema; seen live as 400 WORKFLOW_CONTEXT_INCOMPATIBLE).
    // Same fixture pattern as TASK-950/951: publish a version with our kind + marker, pin it, pin the original back in afterAll.
    const list = await request.get(SCHEMAS, { headers: adminHeaders(adminJwt) });
    expect(list.status(), await list.text()).toBe(200);
    const rows = (await list.json()) as Array<{ id: string; slug: string; scope: string; isDefault: boolean; pinnedVersionNumber: number | null }>;
    const schema =
      rows.find((row) => row.slug === 'consultation_gen_arcaai') ??
      rows.find((row) => row.slug === 'arcaai_consultation_scribe') ??
      rows.find((row) => row.scope === 'TENANT' && row.isDefault);
    expect(schema, "ArcaAI's effective context schema").toBeTruthy();
    schemaId = schema!.id;
    expect(schema!.pinnedVersionNumber, 'the seeded schema is published and pinned').toBeTruthy();
    originalPinnedVersion = schema!.pinnedVersionNumber!;

    const versions = await request.get(`${SCHEMAS}/${schemaId}/versions`, { headers: adminHeaders(adminJwt) });
    expect(versions.status(), await versions.text()).toBe(200);
    const pinned = ((await versions.json()) as Array<{ versionNumber: number; definition: Record<string, unknown> }>).find(
      (version) => version.versionNumber === originalPinnedVersion,
    );
    expect(pinned, 'the pinned version row').toBeTruthy();

    const definition = JSON.parse(JSON.stringify(pinned!.definition)) as { kinds: Array<Record<string, unknown> & { key: string }> };
    // One identity marker per schema: move it onto our kind.
    for (const declared of definition.kinds) delete declared.userIdentity;
    definition.kinds = definition.kinds.filter((declared) => declared.key !== KIND_KEY);
    definition.kinds.push({
      key: KIND_KEY,
      label: 'Clinician',
      primitive: 'STRUCTURED',
      phiClass: 'NON_PHI',
      cardinality: 'ONE',
      lifecycle: 'PRE',
      producedBy: ['CLIENT'],
      fields: {
        type: 'object',
        properties: {
          [ID_FIELD]: { type: 'string', minLength: 1 },
          [FIRST_FIELD]: { type: 'string' },
          [LAST_FIELD]: { type: 'string' },
        },
      },
      userIdentity: { field: ID_FIELD, firstNameField: FIRST_FIELD, lastNameField: LAST_FIELD },
    });

    const publish = await request.post(`${SCHEMAS}/${schemaId}/publish`, {
      headers: adminHeaders(adminJwt),
      data: { definition, changeReason: 'TASK-1115 e2e', allowBreakingChange: true },
    });
    expect(publish.status(), await publish.text()).toBe(201);

    // Re-runnable: an identical republish is a checksum no-op, so find the version carrying our marker and pin it.
    const after = await request.get(`${SCHEMAS}/${schemaId}/versions`, { headers: adminHeaders(adminJwt) });
    const marked = ((await after.json()) as Array<{ versionNumber: number; definition: { kinds?: Array<Record<string, unknown>> } }>)
      .filter((version) =>
        (version.definition.kinds ?? []).some(
          (declared) => (declared.userIdentity as { firstNameField?: string } | undefined)?.firstNameField === FIRST_FIELD,
        ),
      )
      .sort((a, b) => b.versionNumber - a.versionNumber)[0];
    expect(marked, 'a version carrying the name marker').toBeTruthy();
    if ((await publish.json()).pinnedVersionNumber !== marked!.versionNumber) {
      const pin = await request.post(`${SCHEMAS}/${schemaId}/pin`, {
        headers: adminHeaders(adminJwt),
        data: { versionNumber: marked!.versionNumber },
      });
      expect(pin.status(), await pin.text()).toBe(201);
    }
  });

  test.afterAll(async ({ request }) => {
    if (globalDoctorOriginalStaffId !== undefined) {
      await request.patch(`${USERS}/${SEEDED_USERS.doctor.id}/profile`, {
        headers: adminHeaders(adminJwt, GLOBAL_TENANT),
        data: { staffId: globalDoctorOriginalStaffId },
      });
    }
    if (schemaId && originalPinnedVersion) {
      const pin = await request.post(`${SCHEMAS}/${schemaId}/pin`, {
        headers: adminHeaders(adminJwt),
        data: { versionNumber: originalPinnedVersion },
      });
      expect(pin.status(), await pin.text()).toBe(201);
    }
  });

  // -- 1 + 2 -------------------------------------------------------------------------------------

  const SID_A = staffId('A');
  let userA: string;

  test('1. an open with staff id + first/last name on a NEW staff id provisions a user whose profile has that name', async ({ request }) => {
    const res = await open(request, ctx(SID_A, 'Priya', 'Nair'));
    expect(res.status(), await res.text()).toBe(201);
    userA = (await res.json()).doctorId;

    const profile = await profileOf(request, userA);
    expect(profile.staffId).toBe(SID_A);
    expect(profile.firstName).toBe('Priya');
    expect(profile.lastName).toBe('Nair');
  });

  test('2. a second open with a DIFFERENT name keeps the first (fill-blank-only)', async ({ request }) => {
    const res = await open(request, ctx(SID_A, 'Someone', 'Else'));
    expect(res.status(), await res.text()).toBe(201);
    expect((await res.json()).doctorId).toBe(userA);

    const profile = await profileOf(request, userA);
    expect(profile.firstName).toBe('Priya');
    expect(profile.lastName).toBe('Nair');
  });

  // -- 3 + 7 -------------------------------------------------------------------------------------

  const SID_B = staffId('B');
  let userB: string;

  test('7. a profile with a blank name IS filled by a later open that carries one', async ({ request }) => {
    const first = await open(request, ctx(SID_B));
    expect(first.status(), await first.text()).toBe(201);
    userB = (await first.json()).doctorId;
    const blank = await profileOf(request, userB);
    expect(blank.firstName ?? '').toBe('');
    expect(blank.lastName ?? '').toBe('');

    const second = await open(request, ctx(SID_B, 'Late', 'Arrival'));
    expect(second.status(), await second.text()).toBe(201);
    expect((await second.json()).doctorId).toBe(userB);
    const filled = await profileOf(request, userB);
    expect(filled.firstName).toBe('Late');
    expect(filled.lastName).toBe('Arrival');
  });

  const SID_C = staffId('C');

  test('3. a profile name set by an admin (PATCH) is kept on a later open', async ({ request }) => {
    const first = await open(request, ctx(SID_C));
    expect(first.status(), await first.text()).toBe(201);
    const userC = (await first.json()).doctorId;

    const patch = await request.patch(`${USERS}/${userC}/profile`, {
      headers: adminHeaders(adminJwt),
      data: { firstName: 'Admin', lastName: 'Chosen' },
    });
    expect(patch.status(), await patch.text()).toBe(200);

    const again = await open(request, ctx(SID_C, 'From', 'Payload'));
    expect(again.status(), await again.text()).toBe(201);
    expect((await again.json()).doctorId).toBe(userC);
    const profile = await profileOf(request, userC);
    expect(profile.firstName).toBe('Admin');
    expect(profile.lastName).toBe('Chosen');
  });

  // -- 4 -----------------------------------------------------------------------------------------

  for (const [label, value] of [
    ['a zero-width space (U+200B)', 'Ana​nd'],
    ['a bidi override (U+202E)', 'Ana‮nil'],
    ['more than 200 characters', 'x'.repeat(201)],
  ] as const) {
    test(`4. ${label} in the name is 400 USER_IDENTITY_NAME_INVALID and is not echoed`, async ({ request }) => {
      const res = await open(request, ctx(staffId(`BAD${label.length}`), value, 'Valid'));
      const text = await res.text();
      expect(res.status(), text).toBe(400);
      expect(JSON.parse(text).code).toBe('USER_IDENTITY_NAME_INVALID');
      expect(text).not.toContain(value);
      expect(text).not.toContain(value.slice(0, 20));
    });
  }

  // -- 5 -----------------------------------------------------------------------------------------

  test('5. a Malayalam name with a chillu ZWJ is ACCEPTED (owner decision)', async ({ request }) => {
    const first = 'അനിൽ'.normalize('NFC');
    // "അനിൽ" spelled with the explicit ZWJ form: ന + ് + ZWJ + ല്
    const withZwj = 'അനില്‍';
    const res = await open(request, ctx(staffId('ML'), withZwj, first));
    expect(res.status(), await res.text()).toBe(201);
    const profile = await profileOf(request, (await res.json()).doctorId);
    expect(profile.firstName).toBeTruthy();
    expect(profile.firstName).toContain('‍');
  });

  // -- 6 -----------------------------------------------------------------------------------------

  test("6. a staff id also held by ANOTHER tenant's user does not touch that user", async ({ request }) => {
    const SID_X = staffId('X');
    const before = await profileOf(request, SEEDED_USERS.doctor.id, GLOBAL_TENANT);
    globalDoctorOriginalStaffId = before.staffId ?? null;
    const patch = await request.patch(`${USERS}/${SEEDED_USERS.doctor.id}/profile`, {
      headers: adminHeaders(adminJwt, GLOBAL_TENANT),
      data: { staffId: SID_X },
    });
    expect(patch.status(), await patch.text()).toBe(200);
    const mid = await profileOf(request, SEEDED_USERS.doctor.id, GLOBAL_TENANT);

    const res = await open(request, ctx(SID_X, 'Leaky', 'Name'));
    expect(res.status(), await res.text()).toBe(201);
    const doctorId = (await res.json()).doctorId;
    // A separate, newly provisioned ArcaAI user — never the Global tenant's doctor.
    expect(doctorId).not.toBe(SEEDED_USERS.doctor.id);
    expect((await profileOf(request, doctorId)).firstName).toBe('Leaky');

    const after = await profileOf(request, SEEDED_USERS.doctor.id, GLOBAL_TENANT);
    expect(after.firstName).toBe(mid.firstName);
    expect(after.lastName).toBe(mid.lastName);
    expect(after.version ?? after._version).toBe(mid.version ?? mid._version);
  });
});
