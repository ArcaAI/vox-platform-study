/**
 * TASK-1151 — a streamed consultation's audio becomes the recording an admin plays, and a tenant's
 * capture mode decides whether it is stored at all.
 *
 * Needs the live gateway only. `apps/stt` is played by the two internal routes it calls at finalize,
 * so the spec stays hermetic; the real audio path is proved against the deployed stack
 * (`docs/implementation/TASK-1151-Consultation-Recording-Capture/README.md`).
 */
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY_SERVICE_ACCOUNT, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function tenantOf(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { tenantId?: string };
  return payload.tenantId ?? '';
}

test.describe('TASK-1151 consultation recording capture', () => {
  test.describe.configure({ mode: 'serial' });

  let adminToken: string;
  let doctorToken: string;
  let tenantId: string;
  const internal = (): Record<string, string> => ({
    'X-API-Key': SEEDED_API_KEY_SERVICE_ACCOUNT,
    'X-Internal-Service-Key': SEEDED_API_KEY_SERVICE_ACCOUNT,
    'X-Internal-Tenant-Id': tenantId,
  });
  const serviceToken = (): Record<string, string> => ({
    'X-Service-Token': process.env.INTERNAL_ACCESS_TOKEN ?? '',
    'X-Tenant-Id': tenantId,
  });

  async function readCapture(request: APIRequestContext): Promise<unknown> {
    const response = await request.get('/api/v1/internal/agents/asr-spec?service=vllm', { headers: serviceToken() });
    expect(response.status(), `GET internal/agents/asr-spec: ${await response.text()}`).toBe(200);
    return ((await response.json()) as { capture?: unknown }).capture;
  }

  async function setCaptureMode(request: APIRequestContext, captureMode: string | null): Promise<void> {
    const current = await request.get('/api/v1/admin/tenant-frontend-config', { headers: bearer(adminToken) });
    const headers: Record<string, string> = bearer(adminToken);
    if (current.status() === 200) {
      const text = await current.text();
      if (text) {
        const row = JSON.parse(text) as { version?: number; _version?: number } | null;
        const version = row?.version ?? row?._version;
        if (version !== undefined) headers['If-Match'] = `"${version}"`;
      }
    }
    const response = await request.put('/api/v1/admin/tenant-frontend-config', { headers, data: { captureMode } });
    expect(response.status(), `PUT tenant-frontend-config: ${await response.text()}`).toBe(200);
  }

  test.beforeAll(async ({ request }) => {
    const admin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    expect(admin && doctor, 'seeded logins').toBeTruthy();
    adminToken = admin!.token;
    doctorToken = doctor!.token;
    tenantId = tenantOf(adminToken);
  });

  test.afterAll(async ({ request }) => {
    await setCaptureMode(request, null);
  });

  test('a tenant with no opinion takes the platform default', async ({ request }) => {
    await setCaptureMode(request, null);
    expect(await readCapture(request)).toEqual({ raw: true, processed: true });
  });

  test('a tenant on NONE stores nothing, whatever the platform default says', async ({ request }) => {
    await setCaptureMode(request, 'NONE');
    expect(await readCapture(request)).toEqual({ raw: false, processed: false });
  });

  test('a changed capture mode applies to the next session', async ({ request }) => {
    await setCaptureMode(request, 'RAW_ONLY');
    expect(await readCapture(request)).toEqual({ raw: true, processed: false });
    await setCaptureMode(request, 'PROCESSED_ONLY');
    expect(await readCapture(request)).toEqual({ raw: false, processed: true });
  });

  test('a tenant admin cannot write the platform default', async ({ request }) => {
    const response = await request.put('/api/v1/admin/settings/registry/stt.recording.defaultCaptureMode', {
      headers: bearer(adminToken),
      data: { value: 'NONE' },
    });
    expect([403, 404]).toContain(response.status());
  });

  test('what STT registers at finalize is what the admin plays', async ({ request }) => {
    const opened = await request.post('/api/v1/consultations/open', {
      headers: { ...bearer(doctorToken), 'X-Hope-Lifecycle': '2' },
      data: { patientId: `e2e-1151-${randomUUID()}` },
    });
    expect([200, 201], `POST consultations/open: ${await opened.text()}`).toContain(opened.status());
    const consultationId = ((await opened.json()) as { id: string }).id;

    const before = await request.get(`/api/v1/admin/consultations/${consultationId}/recording`, { headers: bearer(adminToken) });
    expect(before.status()).toBe(404);
    expect(await before.text()).toContain('RECORDING_NOT_READY');

    const sessionId = randomUUID();
    const media = await request.post('/api/v1/internal/stt/media', {
      headers: internal(),
      data: {
        tenantId,
        name: `${sessionId}-raw.ogg`,
        uri: `s3://hope-e2e/streams/${sessionId}/${sessionId}-raw.ogg`,
        extension: 'ogg',
        mimeType: 'audio/ogg',
        size: 1024,
        hash: '',
      },
    });
    expect([200, 201], `POST internal/stt/media: ${await media.text()}`).toContain(media.status());
    const mediaId = ((await media.json()) as { id: string }).id;

    const record = await request.post('/api/v1/internal/stt/audio-records', {
      headers: internal(),
      data: { tenantId, consultationId, mediaId, rawMediaId: mediaId, durationMs: 5000, sampleRate: 16000, sttSessionId: sessionId, codec: 'opus' },
    });
    expect([200, 201], `POST internal/stt/audio-records: ${await record.text()}`).toContain(record.status());
    const audioRecordingId = ((await record.json()) as { audioRecordingId: string }).audioRecordingId;

    const after = await request.get(`/api/v1/admin/consultations/${consultationId}/recording`, { headers: bearer(adminToken) });
    expect(after.status(), await after.text()).toBe(200);
    const recording = (await after.json()) as {
      codec: string;
      totalMs: number;
      parts: Array<{ audioRecordingId: string; durationMs: number; url: string | null }>;
    };
    expect(recording.codec).toBe('opus');
    expect(recording.totalMs).toBe(5000);
    expect(recording.parts).toHaveLength(1);
    expect(recording.parts[0]).toMatchObject({ audioRecordingId, durationMs: 5000 });
    expect(recording.parts[0].url).toContain(sessionId);
  });
});
