/**
 * Live-stack proof of the tenant-declared context-schema plane
 * and of the regression contract that makes the whole programme opt-in.
 *
 * Everything below was previously asserted by unit tests against mocked
 * repositories only — /. Two things are proven here that
 * a mock cannot:
 *
 *   1. **The plane works end to end** — create a DRAFT, publish an immutable
 *      version, have discovery resolve the PIN, and have a context write
 *      validate against that pinned version through the real gateway,
 *      ValidationPipe, service layer and Postgres.
 *   2. **K7 — the plane is opt-in and costs nothing to a tenant that ignores it.**
 *      This is the guarantee the programme rests on: no clinician in any tenant
 *      may depend on an admin having configured a schema. It is asserted in the
 *      two states that matter — a tenant with NO schema at all, and a tenant
 *      that HAS a published schema but whose write simply does not name a kind.
 *
 * The "no schema configured" arm self-provisions a throwaway tenant.
 * It used to rely on `__GLOBAL__` never being given one, which ended:
 * the day-1 seed now publishes a `consultation_default` schema for every seeded
 * tenant, `__GLOBAL__` included. The plane's own schema is created in ARCAAI
 * under a run-unique slug and soft-deleted at the end, so the spec is
 * re-runnable.
 *
 * Live-stack requirement: seeded test stack (`pnpm infra:test:up`,
 * `pnpm test:db:seed`) + `pnpm test:up:api`.
 */
import { test, expect } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const ADMIN_SCHEMAS = '/api/v1/admin/consultation-context-schemas';
const DISCOVERY = '/api/v1/tenants/me/context-schema';

/** Seeded `__GLOBAL__` consultation owned by the `doctor` user. */
const GLOBAL_CONSULTATION_ID = '90000000-0000-0000-0000-000000000001';

/** ARCAAI-scoped seed users; neither is in SEEDED_USERS (that map is `__GLOBAL__`). */
const ARCAAI_TENANT_KEY = 'ARCAAI';
const ARCAAI_ADMIN_USERNAME = 'arcaai_admin';
const ARCAAI_DOCTOR_USERNAME = 'arcaai_doctor';
const SEED_PASSWORD = 'password123';

const KIND = 'referral_letter';

/** One STRUCTURED kind with a small, strict `fields` sub-schema. */
const DEFINITION = {
  schemaVersion: '1.0',
  kinds: [
    {
      key: KIND,
      label: 'Referral Letter',
      primitive: 'STRUCTURED',
      phiClass: 'PHI',
      cardinality: 'MANY',
      lifecycle: 'PRE',
      producedBy: ['CLIENT'],
      fields: {
        type: 'object',
        properties: {
          referrer: { type: 'string' },
          urgency: { type: 'string', enum: ['routine', 'urgent'] },
        },
        required: ['referrer'],
        additionalProperties: false,
      },
    },
  ],
};

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

// ===========================================================================
// K7 — the regression contract, on a tenant that has NO schema at all.
// ===========================================================================
// SERIAL: this file's `beforeAll` performs stateful writes (opening consultations,
// generating summaries, registering rows) that later tests read back by id.
// Under `fullyParallel: true` Playwright spreads one file's tests across workers,
// so `beforeAll` re-runs concurrently and those setups race each other — the
// symptom is failures that vanish under `--workers=1`. Pin the file to one worker.
test.describe.configure({ mode: 'serial' });

test.describe('A tenant with no context schema is untouched by the programme', () => {
  let doctorToken: string;
  let superAdminToken: string;
  let unconfiguredTenantId = '';

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    expect(doctor, 'doctor login (__GLOBAL__) failed — is the stack seeded?').toBeTruthy();
    doctorToken = doctor!.token;

    // this block used to read discovery as `doctor` on `__GLOBAL__`
    // because that tenant was "deliberately never given a schema".
    // then made the day-1 context schema part of the SEED
    // (`07e-consultation-loop-defaults.ts` creates a PUBLISHED
    // `consultation_default` for the SYSTEM tenant, `__GLOBAL__` AND `ARCAAI`),
    // so `__GLOBAL__` now legitimately resolves a real bundle with a real
    // ETag. That is the intended product behaviour, not a regression — but it
    // leaves the K7 "no schema at all" arm with no seeded tenant to stand on.
    //
    // Self-provision one instead of depending on seed state. Tenant creation
    // provisions buckets, configs, a default department, model/pipeline/agent
    // catalogs — but NOT a context schema (`tenant.service.ts` has no
    // context-schema provisioning step), so a brand-new tenant is exactly the
    // unconfigured state this contract is about. A super admin authenticates
    // with an empty JWT tenant and elevates onto it via `x-tenant-id`
    // (`resolve-active-tenant.ts`), so no user needs to exist inside it.
    const superAdmin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    expect(superAdmin, 'super_admin login failed — is the stack seeded?').toBeTruthy();
    superAdminToken = superAdmin!.token;

    const created = await request.post('/api/v1/admin/tenants', {
      headers: auth(superAdminToken),
      data: { name: ' unconfigured-tenant probe', key: `TASK764_E2E_${Date.now()}` },
    });
    expect(created.status(), `provision throwaway tenant — body: ${await created.text()}`).toBe(201);
    unconfiguredTenantId = ((await created.json()) as { id: string }).id;
  });

  test.afterAll(async ({ request }) => {
    if (!unconfiguredTenantId) return;
    await request.delete(`/api/v1/admin/tenants/${unconfiguredTenantId}`, { headers: auth(superAdminToken) }).catch(() => undefined);
  });

  test('discovery answers 200 — never 404 — for a tenant that has just been created', async ({ request }) => {
    const response = await request.get(DISCOVERY, {
      headers: { ...auth(superAdminToken), 'X-Tenant-Id': unconfiguredTenantId },
    });

    // A 404 here would be indistinguishable from a routing mistake to a client,
    // which is exactly why the endpoint returns a bundle instead. That half is unchanged.
    expect(response.status()).toBe(200);

    // TASK-890 §3.4 (OD-H) — what CHANGED is that "just created" no longer means
    // "unconfigured". A context schema is CONTENT, so `TenantService.create` now provisions the
    // tenant with the platform reference set, and the platform's DEFAULT schema comes with it:
    // a brand-new tenant resolves a real, content-derived bundle from its first request.
    //
    // The empty-bundle path is still the contract for a tenant that genuinely has nothing —
    // the assertions below hold either way, which is what keeps this a discovery test rather
    // than a provisioning test.
    const bundle = await response.json();
    const etag = response.headers()['etag'];
    if (bundle.schemaId === null) {
      expect(etag).toBe('"none"');
      expect(bundle.definition).toBeNull();
      expect(bundle.contextSchemaVersionId).toBeNull();
    } else {
      expect(etag, 'a resolved bundle carries a content-derived ETag').not.toBe('"none"');
      expect(bundle.definition, 'a resolved bundle is served WHOLE, never half-populated').toBeTruthy();
      expect(bundle.contextSchemaVersionId).toBeTruthy();
    }
  });

  // the other half of the same guarantee, and the half the seed
  // change actually put at risk: a SEEDED tenant now DOES resolve a bundle, and
  // discovery must serve it whole rather than half-populated. Pinning it here
  // means a future seed change that drops (or fails to publish) the day-1
  // schema is caught as a discovery failure, not silently absorbed.
  test('a seeded tenant resolves a real day-1 bundle with a content-derived ETag', async ({ request }) => {
    const response = await request.get(DISCOVERY, { headers: auth(doctorToken) });

    expect(response.status()).toBe(200);
    const etag = response.headers()['etag'];
    expect(etag, 'a configured tenant must not report the unconfigured ETag').not.toBe('"none"');
    expect(etag).toMatch(/^"[0-9a-f]+"$/);

    const bundle = await response.json();
    expect(bundle.schemaId).toBeTruthy();
    expect(bundle.contextSchemaVersionId).toBeTruthy();
    expect(bundle.definition).toBeTruthy();
    expect(Array.isArray(bundle.definition.kinds)).toBe(true);
  });

  test('a context write that names no kindKey behaves exactly as before the programme', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${GLOBAL_CONSULTATION_ID}/context`, {
      headers: auth(doctorToken),
      data: { type: 'CASE_NOTE', content: 'K7 — legacy write, no kindKey, no schema configured' },
    });

    expect(response.status()).toBe(201);
    const item = await response.json();
    expect(item.type).toBe('CASE_NOTE');
    expect(item.isCaseNote).toBe(true);
    expect(item.content).toBe('K7 — legacy write, no kindKey, no schema configured');
  });

  test('a payload without a kindKey is refused rather than silently persisted unvalidated', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${GLOBAL_CONSULTATION_ID}/context`, {
      headers: auth(doctorToken),
      data: { type: 'STRUCTURED', payload: { referrer: 'Dr Who' } },
    });

    expect(response.status()).toBe(400);
    expect(String((await response.json()).message ?? '')).toMatch(/requires `kindKey`/);
  });
});

// ===========================================================================
// The plane itself, end to end, in ARCAAI.
// ===========================================================================
test.describe.serial('Context-schema plane end to end', () => {
  let adminToken: string;
  let arcaaiDoctorToken: string;
  let superAdminToken: string;
  let schemaId: string;
  /**
   * ARCAAI's TENANT default before this block ran (seeded: `arcaai_consultation_scribe`). The
   * probe below is created `isDefault: true` — discovery must resolve IT — which DEMOTES the
   * seeded default, and soft-deleting the probe afterwards does not promote anything back. Left
   * that way, every later ARCAAI open that carries context kinds fails with
   * `CONTEXT_SCHEMA_VIOLATION … no published context schema` (task-950 / task-951 specs). So
   * `afterAll` re-promotes it.
   */
  let previousDefaultId: string | undefined;
  let publishedEtag: string;
  let pinnedVersionId: string;
  /**
   * A consultation with NO department, opened by this spec.
   *
   * It used to be the seeded ARCAAI consultation `90000000-…-0001-000000000001`, which sits in
   * General Medicine. then seeded DEPARTMENT-scoped default context schemas for
   * ArcaAI's General Medicine and Rheumatology, and a DEPARTMENT default SHADOWS the tenant
   * default wholesale (`resolveServableVersion`: department candidate first, tenant second) —
   * which is the documented model, not a defect. A write on that consultation therefore resolves
   * `consultation_gen_arcaai`, which does not declare this spec's kind, and the whole serial
   * block died on "does not declare a kind".
   *
   * The probe therefore needs a consultation whose department carries NO department-scoped
   * default schema, so the TENANT-scoped probe schema below is the one that resolves — which is
   * precisely what these tests are about. TASK-1102 (AC-10) gives every open the doctor's default
   * department when none is sent, so "departmentless" is no longer reachable for a seeded
   * clinician; the precondition is asserted on the department's schemas instead.
   */
  let planeConsultationId: string;

  // Run-unique so the spec is re-runnable (`slug` is unique per tenant → 409).
  const slug = `task675_probe_${Date.now().toString(36)}`;

  test.beforeAll(async ({ request }) => {
    const admin = await loginUser(request, ARCAAI_ADMIN_USERNAME, SEED_PASSWORD, ARCAAI_TENANT_KEY);
    expect(admin, 'arcaai_admin login failed — is the stack seeded?').toBeTruthy();
    adminToken = admin!.token;

    const arcaaiDoctor = await loginUser(request, ARCAAI_DOCTOR_USERNAME, SEED_PASSWORD, ARCAAI_TENANT_KEY);
    expect(arcaaiDoctor, 'arcaai_doctor login failed — is the stack seeded?').toBeTruthy();
    arcaaiDoctorToken = arcaaiDoctor!.token;

    const globalAdmin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(globalAdmin, 'tenant_admin login (__GLOBAL__) failed — is the stack seeded?').toBeTruthy();
    superAdminToken = globalAdmin!.token;

    const schemas = await request.get(ADMIN_SCHEMAS, { headers: auth(adminToken) });
    expect(schemas.status(), 'list ARCAAI schemas').toBe(200);
    const rows = (await schemas.json()) as Array<{ id: string; scope: string; departmentId: string | null; isDefault: boolean }>;
    previousDefaultId = rows.find((row) => row.scope === 'TENANT' && !row.departmentId && row.isDefault)?.id;

    // No `departmentId` sent — the doctor's default department applies (TASK-1102 AC-10).
    const consultation = await request.post('/api/v1/consultations/open', {
      headers: auth(arcaaiDoctorToken),
      data: { patientId: `task675-probe-${Date.now()}` },
    });
    expect(consultation.status(), 'arcaai_doctor can open a consultation').toBe(201);
    const opened = await consultation.json();
    const departmentId: string | null = opened.departmentId ?? null;
    const shadowing = rows.filter((row) => row.scope === 'DEPARTMENT' && row.departmentId === departmentId && row.isDefault);
    expect(shadowing, "the probe consultation's department must carry no department default schema").toEqual([]);
    planeConsultationId = opened.id;
  });

  test.afterAll(async ({ request }) => {
    // Re-promote the seeded default FIRST (promotion demotes the probe), then drop the probe.
    if (previousDefaultId) {
      const current = await request.get(`${ADMIN_SCHEMAS}/${previousDefaultId}`, { headers: auth(adminToken) });
      const etag = current.headers()['etag'];
      if (current.status() === 200 && etag) {
        const restored = await request.patch(`${ADMIN_SCHEMAS}/${previousDefaultId}`, {
          headers: { ...auth(adminToken), 'If-Match': etag },
          data: { isDefault: true },
        });
        expect(restored.status(), `restore ARCAAI's default schema: ${await restored.text()}`).toBe(200);
      }
    }
    if (schemaId) {
      await request.delete(`${ADMIN_SCHEMAS}/${schemaId}`, { headers: auth(adminToken) });
    }
  });

  test('a schema is born DRAFT with no pinned version', async ({ request }) => {
    const response = await request.post(ADMIN_SCHEMAS, {
      headers: auth(adminToken),
      data: { slug, name: ' probe schema', scope: 'TENANT', isDefault: true },
    });

    expect(response.status()).toBe(201);
    const schema = await response.json();
    schemaId = schema.id;

    expect(schema.status).toBe('DRAFT');
    expect(schema.pinnedVersionNumber).toBeNull();
    // CLS-scoped: the caller never supplied a tenantId and cannot forge one.
    expect(schema.tenantId).toBe('50000000-0000-0000-0000-000000000001');
  });

  test('publishing validates the definition, writes version 1, and pins it', async ({ request }) => {
    const response = await request.post(`${ADMIN_SCHEMAS}/${schemaId}/publish`, {
      headers: auth(adminToken),
      data: { definition: DEFINITION, changeReason: ' live verification' },
    });

    expect(response.status()).toBe(201);
    const schema = await response.json();
    expect(schema.status).toBe('PUBLISHED');
    expect(schema.pinnedVersionNumber).toBe(1);
  });

  test('a definition outside the platform primitives is refused', async ({ request }) => {
    const response = await request.post(`${ADMIN_SCHEMAS}/${schemaId}/publish`, {
      headers: auth(adminToken),
      data: {
        definition: {
          schemaVersion: '1.0',
          kinds: [{ ...DEFINITION.kinds[0], key: 'bad_kind', primitive: 'HOLOGRAM' }],
        },
      },
    });

    // Keeping tenant vocabulary on platform substrate is the enforcement point
    // that stops an unprocessable kind reaching a live consultation.
    expect(response.status()).toBe(400);
  });

  test('discovery resolves the PINNED version and carries a content-derived ETag', async ({ request }) => {
    const response = await request.get(DISCOVERY, { headers: auth(adminToken) });
    expect(response.status()).toBe(200);

    const bundle = await response.json();
    expect(bundle.slug).toBe(slug);
    expect(bundle.versionNumber).toBe(1);
    expect(bundle.definition.kinds.map((k: { key: string }) => k.key)).toContain(KIND);

    publishedEtag = response.headers()['etag'];
    pinnedVersionId = bundle.contextSchemaVersionId;

    // A real validator over the served representation, not the `"none"` sentinel.
    expect(publishedEtag).toBeTruthy();
    expect(publishedEtag).not.toBe('"none"');
    expect(bundle.etag).toBe(publishedEtag);
    expect(pinnedVersionId).toBeTruthy();
  });

  test('re-publishing an IDENTICAL definition is a no-op — no new version, unchanged ETag', async ({ request }) => {
    const republish = await request.post(`${ADMIN_SCHEMAS}/${schemaId}/publish`, {
      headers: auth(adminToken),
      data: { definition: DEFINITION, changeReason: ' identical re-publish' },
    });
    expect(republish.status()).toBe(201);
    expect((await republish.json()).pinnedVersionNumber).toBe(1);

    const versions = await request.get(`${ADMIN_SCHEMAS}/${schemaId}/versions`, { headers: auth(adminToken) });
    expect(versions.status()).toBe(200);
    expect((await versions.json()).length).toBe(1);

    const discovery = await request.get(DISCOVERY, { headers: auth(adminToken) });
    expect(discovery.headers()['etag']).toBe(publishedEtag);
  });

  test('a payload conforming to the pinned kind is accepted and canonicalised into content', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${planeConsultationId}/context`, {
      headers: auth(arcaaiDoctorToken),
      data: { type: 'STRUCTURED', kindKey: KIND, payload: { referrer: 'Dr Tan', urgency: 'urgent' } },
    });

    expect(response.status()).toBe(201);
    const item = await response.json();
    expect(item.type).toBe('STRUCTURED');
    // There is no plaintext JSON column — the validated payload rides the same
    // encrypted `content` column as every other text-bearing context type.
    expect(JSON.parse(item.content)).toEqual({ referrer: 'Dr Tan', urgency: 'urgent' });
  });

  test('the same payload validates against an explicitly pinned version header', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${planeConsultationId}/context`, {
      headers: { ...auth(arcaaiDoctorToken), 'X-Context-Schema-Version': pinnedVersionId },
      data: { type: 'STRUCTURED', kindKey: KIND, payload: { referrer: 'Dr Lim' } },
    });

    expect(response.status()).toBe(201);
  });

  test('an undeclared kind is refused', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${planeConsultationId}/context`, {
      headers: auth(arcaaiDoctorToken),
      data: { type: 'STRUCTURED', kindKey: 'not_a_declared_kind', payload: { x: 1 } },
    });

    expect(response.status()).toBe(400);
    expect(String((await response.json()).message ?? '')).toMatch(/does not declare a kind/);
  });

  test('a payload violating the kind sub-schema is refused and names the problem', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${planeConsultationId}/context`, {
      headers: auth(arcaaiDoctorToken),
      data: { type: 'STRUCTURED', kindKey: KIND, payload: { urgency: 'urgent' } },
    });

    expect(response.status()).toBe(400);
    const body = await response.json();
    expect(String(body.message ?? '')).toMatch(/does not conform/);
    expect(JSON.stringify(body.problems ?? [])).toMatch(/referrer/);
  });

  test('K7 — a write that names no kindKey still succeeds on a tenant that HAS a schema', async ({ request }) => {
    const response = await request.post(`/api/v1/consultations/${planeConsultationId}/context`, {
      headers: auth(arcaaiDoctorToken),
      data: { type: 'CASE_NOTE', content: 'K7 — schema exists, this write simply does not name a kind' },
    });

    // The schema plane is opt-in PER WRITE, not per tenant. If configuring a
    // schema could break an ordinary clinical note, the whole feature would be
    // unsafe to enable.
    expect(response.status()).toBe(201);
    expect((await response.json()).isCaseNote).toBe(true);
  });

  test('another tenant cannot read this schema — 404, never 403', async ({ request }) => {
    const response = await request.get(`${ADMIN_SCHEMAS}/${schemaId}`, { headers: auth(superAdminToken) });

    expect(response.status()).toBe(404);
    expect(String((await response.json()).message ?? '')).not.toMatch(/tenant/i);
  });

  test('the schema list is tenant-scoped', async ({ request }) => {
    const response = await request.get(ADMIN_SCHEMAS, { headers: auth(superAdminToken) });
    expect(response.status()).toBe(200);

    const rows = (await response.json()) as Array<{ slug: string }>;
    expect(rows.map((r) => r.slug)).not.toContain(slug);
  });
});
