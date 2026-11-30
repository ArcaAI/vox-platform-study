/**
 * TASK-1188 G1 (P1-OD-3, P1-OD-4) — `POST /internal/alerts/alertmanager`.
 *
 * - A missing or wrong bearer, and the shared `INTERNAL_ACCESS_TOKEN`, are 401: the route accepts only the
 *   dedicated vault-kv secret `alertmanager-webhook`.
 * - With that token: a `page` alert creates one inbox item per platform admin (the seeded `super_admin`
 *   is one); a repeat of the same episode creates none; `resolved` resolves them; `info` creates nothing.
 *
 * The positive cases need the token the running gateway holds. Like `E2E_INTERNAL_ACCESS_TOKEN`
 * (model-retention-settings.spec.ts), it is handed to the spec as `E2E_ALERTMANAGER_WEBHOOK_TOKEN`; without
 * it those cases are skipped and say so. The 401 cases always run.
 */
import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';

const ROUTE = '/api/v1/internal/alerts/alertmanager';
const WEBHOOK_TOKEN = process.env.E2E_ALERTMANAGER_WEBHOOK_TOKEN ?? '';
const SHARED_TOKEN = process.env.E2E_INTERNAL_ACCESS_TOKEN ?? '';

function body(options: { fingerprint: string; severity: string; status?: 'firing' | 'resolved'; startsAt?: string }) {
  const status = options.status ?? 'firing';
  return {
    version: '4',
    groupKey: `{}:{alertname="Task1188E2E"}`,
    truncatedAlerts: 0,
    status,
    receiver: 'platform-page',
    groupLabels: { alertname: 'Task1188E2E' },
    commonLabels: { alertname: 'Task1188E2E', severity: options.severity },
    commonAnnotations: { summary: 'TASK-1188 e2e probe' },
    externalURL: 'http://alertmanager.local',
    alerts: [
      {
        status,
        labels: { alertname: 'Task1188E2E', severity: options.severity, namespace: 'hope-test', service: 'e2e' },
        annotations: { summary: 'TASK-1188 e2e probe' },
        startsAt: options.startsAt ?? '2026-11-23T10:00:00Z',
        endsAt: status === 'resolved' ? '2026-11-23T10:05:00Z' : '0001-01-01T00:00:00Z',
        generatorURL: 'http://prometheus.local/graph',
        fingerprint: options.fingerprint,
      },
    ],
  };
}

test.describe('TASK-1188 — Alertmanager webhook authentication', () => {
  const probe = body({ fingerprint: 'e2e-auth-probe', severity: 'page' });

  test('401 without an Authorization header', async ({ request }) => {
    const response = await request.post(ROUTE, { data: probe });
    expect(response.status()).toBe(401);
  });

  test('401 with a wrong bearer token', async ({ request }) => {
    const response = await request.post(ROUTE, { data: probe, headers: { Authorization: 'Bearer not-the-webhook-token' } });
    expect(response.status()).toBe(401);
  });

  test('401 with the shared INTERNAL_ACCESS_TOKEN, as a bearer or as X-Service-Token', async ({ request }) => {
    test.skip(!SHARED_TOKEN, 'E2E_INTERNAL_ACCESS_TOKEN is not set');
    const asBearer = await request.post(ROUTE, { data: probe, headers: { Authorization: `Bearer ${SHARED_TOKEN}` } });
    expect(asBearer.status()).toBe(401);
    const asServiceToken = await request.post(ROUTE, { data: probe, headers: { 'X-Service-Token': SHARED_TOKEN } });
    expect(asServiceToken.status()).toBe(401);
  });
});

test.describe('TASK-1188 — Alertmanager alerts reach the platform-admin inbox', () => {
  test.skip(!WEBHOOK_TOKEN, 'E2E_ALERTMANAGER_WEBHOOK_TOKEN is not set (the gateway secret `alertmanager-webhook`)');
  const auth = () => ({ Authorization: `Bearer ${WEBHOOK_TOKEN}` });

  test('page → created per admin; repeat → none; resolved → resolved', async ({ request }) => {
    const fingerprint = `e2e${randomBytes(6).toString('hex')}`;

    const first = await request.post(ROUTE, { data: body({ fingerprint, severity: 'page' }), headers: auth() });
    expect(first.status()).toBe(200);
    const created = (await first.json()) as { received: number; created: number; resolved: number; ignored: number };
    expect(created.received).toBe(1);
    expect(created.ignored).toBe(0);
    expect(created.created).toBeGreaterThanOrEqual(1);

    const repeat = await request.post(ROUTE, { data: body({ fingerprint, severity: 'page' }), headers: auth() });
    expect(repeat.status()).toBe(200);
    expect(await repeat.json()).toEqual({ received: 1, created: 0, resolved: 0, ignored: 0 });

    const resolved = await request.post(ROUTE, { data: body({ fingerprint, severity: 'page', status: 'resolved' }), headers: auth() });
    expect(resolved.status()).toBe(200);
    expect(((await resolved.json()) as { resolved: number }).resolved).toBe(created.created);
  });

  test('ticket is delivered like page', async ({ request }) => {
    const response = await request.post(ROUTE, {
      data: body({ fingerprint: `e2e${randomBytes(6).toString('hex')}`, severity: 'ticket' }),
      headers: auth(),
    });
    expect(response.status()).toBe(200);
    expect(((await response.json()) as { created: number }).created).toBeGreaterThanOrEqual(1);
  });

  test('info creates nothing', async ({ request }) => {
    const response = await request.post(ROUTE, {
      data: body({ fingerprint: `e2e${randomBytes(6).toString('hex')}`, severity: 'info' }),
      headers: auth(),
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toEqual({ received: 1, created: 0, resolved: 0, ignored: 1 });
  });
});
