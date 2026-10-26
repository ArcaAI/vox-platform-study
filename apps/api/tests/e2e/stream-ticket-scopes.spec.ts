/**
 * Stream-ticket scopes on the two SSE routes the Admin
 * Console consumes:
 *
 *   GET /api/v1/admin/dna-writing-styles/jobs/:jobId/stream
 *     `@StreamScope({ namespace: 'dna_job', param: 'jobId' })`
 *   GET /api/v1/audio/transcription-jobs/:id/stream
 *     `@StreamScope({ namespace: 'transcription_job', param: 'id' })`
 *
 * Contract (mirrors consultation-jobs.spec.ts): no credential → 401; a
 * single-use ticket minted by POST /auth/stream-ticket with the matching
 * `<namespace>:<resourceId>` scope must pass the auth guard (anything but
 * 401 — unknown ids may still 404 from the pre-stream ownership guard or
 * terminate the stream immediately); a ticket for a DIFFERENT resource id
 * must be rejected with 401.
 *
 * NOTE (C-01/H-02): `dna_job:` mint is now ownership-asserted. It used to
 * accept ANY job id from any caller, which is the cross-tenant hole those
 * findings closed — a synthetic id like `e2e-dna-job-419` minted a usable
 * ticket for a job the caller did not own. This spec therefore enqueues a
 * REAL job owned by the caller's tenant instead of inventing an id. Do not
 * "fix" a 404 here by loosening the mint.
 */
import { test, expect } from '@playwright/test';
import { SEEDED_USERS } from '../../../../tests/helpers';

async function login(request: any) {
  const response = await request.post('/api/v1/auth/login', {
    data: {
      username: SEEDED_USERS.admin.username,
      password: SEEDED_USERS.admin.password,
      tenantKey: '__GLOBAL__',
    },
  });
  expect(response.status(), 'login failed').toBe(200);
  return (await response.json()).token as string;
}

const API_ORIGIN = (process.env.API_URL || 'http://localhost:8968/api/v1').replace(/\/api\/v1\/?$/, '');

/**
 * The status of an SSE route, read off the response HEADERS, with the stream then abandoned.
 *
 * `APIRequestContext.get` buffers the whole body, and a ticket that PASSES auth opens a stream
 * that stays open until its job is terminal. For a real DNA job that is an LLM generation, so
 * the read lasted as long as the model did — seconds alone, past the test timeout once the
 * local model was shared with the rest of the suite. These tests assert the auth decision,
 * which is complete the moment the status line arrives.
 */
async function sseStatus(path: string): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, { headers: { Accept: 'text/event-stream' }, signal: controller.signal });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  } finally {
    clearTimeout(timer);
  }
}

async function mintTicket(request: any, token: string, scope: string): Promise<string> {
  const response = await request.post('/api/v1/auth/stream-ticket', {
    headers: { Authorization: `Bearer ${token}` },
    data: { scope },
  });
  expect(response.status(), `stream-ticket mint failed for ${scope}`).toBe(200);
  const body = await response.json();
  expect(body.scope).toBe(scope);
  return body.ticket as string;
}

test.describe('stream-ticket scopes', () => {
  test.describe('GET /admin/dna-writing-styles/jobs/:jobId/stream', () => {
    // A REAL job, owned by a clinician in the same tenant as the admin below.
    let realJobId: string;

    test.beforeAll(async ({ request }) => {
      const doctorLogin = await request.post('/api/v1/auth/login', {
        data: {
          username: SEEDED_USERS.doctor.username,
          password: SEEDED_USERS.doctor.password,
          tenantKey: '__GLOBAL__',
        },
      });
      expect(doctorLogin.status(), 'doctor login failed').toBe(200);
      const doctorToken = (await doctorLogin.json()).token as string;

      const generated = await request.post('/api/v1/dna-writing-styles/generate', {
        headers: { Authorization: `Bearer ${doctorToken}` },
        data: {},
      });
      expect(generated.status(), 'DNA generate must enqueue a job').toBeLessThan(300);
      realJobId = (await generated.json()).jobId as string;
      expect(realJobId, 'a real jobId is required — mint is ownership-asserted').toBeTruthy();
    });

    test('returns 401 without authentication or ticket', async ({ request }) => {
      const response = await request.get('/api/v1/admin/dna-writing-styles/jobs/some-job/stream');
      expect(response.status()).toBe(401);
    });

    test('accepts a single-use ticket scoped dna_job:<jobId>', async ({ request }) => {
      const token = await login(request);
      const ticket = await mintTicket(request, token, `dna_job:${realJobId}`);

      const status = await sseStatus(`/api/v1/admin/dna-writing-styles/jobs/${realJobId}/stream?ticket=${encodeURIComponent(ticket)}`);
      expect(status).not.toBe(401);
    });

    test('rejects a ticket minted for a different job id', async ({ request }) => {
      const token = await login(request);
      // Bound to the real job, then presented on a different job's stream.
      const ticket = await mintTicket(request, token, `dna_job:${realJobId}`);

      const sseResponse = await request.get(`/api/v1/admin/dna-writing-styles/jobs/e2e-dna-job-419/stream?ticket=${encodeURIComponent(ticket)}`);
      expect(sseResponse.status()).toBe(401);
    });

    test('C-01: minting a dna_job ticket for a job you do NOT own is refused', async ({ request }) => {
      const token = await login(request);
      const response = await request.post('/api/v1/auth/stream-ticket', {
        headers: { Authorization: `Bearer ${token}` },
        data: { scope: 'dna_job:e2e-dna-job-419' },
      });
      // 404-over-403: indistinguishable from a job that does not exist.
      expect(response.status()).toBe(404);
    });
  });

  test.describe('GET /audio/transcription-jobs/:id/stream', () => {
    test('returns 401 without authentication or ticket', async ({ request }) => {
      const response = await request.get('/api/v1/audio/transcription-jobs/some-job/stream');
      expect(response.status()).toBe(401);
    });

    test('accepts a single-use ticket scoped transcription_job:<id>', async ({ request }) => {
      const token = await login(request);
      const ticket = await mintTicket(request, token, 'transcription_job:e2e-stt-job-419');

      const sseResponse = await request.get(`/api/v1/audio/transcription-jobs/e2e-stt-job-419/stream?ticket=${encodeURIComponent(ticket)}`);
      // Ticket auth must pass; the unknown id then 404s in the pre-stream
      // @TenantOwnedResource ownership guard — that is the accepted contract.
      expect(sseResponse.status()).not.toBe(401);
    });

    test('rejects a ticket minted for a different job id', async ({ request }) => {
      const token = await login(request);
      const ticket = await mintTicket(request, token, 'transcription_job:other-job');

      const sseResponse = await request.get(`/api/v1/audio/transcription-jobs/e2e-stt-job-419/stream?ticket=${encodeURIComponent(ticket)}`);
      expect(sseResponse.status()).toBe(401);
    });
  });
});
