/**
 * TASK-1104 L4 — `hope.notifications`: the clinician inbox over HTTP + SSE.
 * Pins method, path, query, body, the service-account `clinicianUserId` rule, the cursor iterator
 * and both stream subscriptions. Hermetic: a `fetch` double, no gateway.
 */

import { describe, expect, it, vi } from 'vitest';

import { HopeClient } from '../../client';
import { ClinicianRequiredError } from '../../core/errors';
import { Transport } from '../../core/transport';
import { NotificationsResource } from '../notifications';

const BASE = 'http://localhost:8868';
const CLINICIAN = '0199aaaa-0000-7000-8000-000000000001';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function sse(frames: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const ITEM = (id: string) => ({
  id,
  category: 'NOTE_READY',
  type: 'NOTE_READY',
  title: 'Note ready',
  read: false,
  readAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  data: { consultationId: 'c1', encounterSeq: 1, patientId: 'p1', lifecycleVersion: 2, processingReason: 'FIRST_FINAL' },
});

function apiKey(impl: typeof fetch) {
  const fetchImpl = vi.fn<typeof fetch>(impl);
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, maxRetries: 0 });
  return { resource: new NotificationsResource(transport, false), fetchImpl };
}

function serviceAccount(impl: typeof fetch) {
  const fetchImpl = vi.fn<typeof fetch>(impl);
  const transport = new Transport({ baseUrl: BASE, getServiceAccountToken: () => 'sa-token', fetch: fetchImpl, maxRetries: 0 });
  return { resource: new NotificationsResource(transport, true), fetchImpl };
}

const urlOf = (f: ReturnType<typeof vi.fn>, n = 0): string => String(f.mock.calls[n]?.[0]);
const initOf = (f: ReturnType<typeof vi.fn>, n = 0): RequestInit => (f.mock.calls[n]?.[1] ?? {}) as RequestInit;
const headerOf = (f: ReturnType<typeof vi.fn>, name: string, n = 0): string | null => new Headers(initOf(f, n).headers).get(name);
const tick = () => new Promise((r) => setTimeout(r, 10));

describe('hope.notifications.list', () => {
  it('GETs notifications with every filter in the query', async () => {
    const page = { data: [ITEM('n1')], nextCursor: null, hasMore: false };
    const { resource, fetchImpl } = apiKey(async () => json(200, page));
    await expect(
      resource.list({ read: false, category: 'NOTE_READY', consultationId: 'c1', since: '2026-11-01T00:00:00Z', cursor: 'cur', limit: 20 }),
    ).resolves.toEqual(page);
    const url = new URL(urlOf(fetchImpl));
    expect(url.pathname).toBe('/api/v1/notifications');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      read: 'false',
      category: 'NOTE_READY',
      consultationId: 'c1',
      since: '2026-11-01T00:00:00Z',
      cursor: 'cur',
      limit: '20',
    });
  });

  it('a service account without clinicianUserId fails locally with ClinicianRequiredError', async () => {
    const { resource, fetchImpl } = serviceAccount(async () => json(200, {}));
    await expect(resource.list()).rejects.toBeInstanceOf(ClinicianRequiredError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a service account sends clinicianUserId and the token, never X-Tenant-Id', async () => {
    const { resource, fetchImpl } = serviceAccount(async () => json(200, { data: [], nextCursor: null, hasMore: false }));
    await resource.list({ clinicianUserId: CLINICIAN });
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications?clinicianUserId=${CLINICIAN}`);
    expect(headerOf(fetchImpl, 'X-Service-Account-Token')).toBe('sa-token');
    expect(headerOf(fetchImpl, 'X-Tenant-Id')).toBeNull();
  });
});

describe('hope.notifications.iterate', () => {
  it('walks cursor pages until hasMore is false and yields items in order', async () => {
    const { resource, fetchImpl } = apiKey(async (input) => {
      const cursor = new URL(String(input)).searchParams.get('cursor');
      return cursor === null
        ? json(200, { data: [ITEM('n1'), ITEM('n2')], nextCursor: 'c2', hasMore: true })
        : json(200, { data: [ITEM('n3')], nextCursor: null, hasMore: false });
    });
    const ids: string[] = [];
    for await (const item of resource.iterate({ read: false, limit: 2 })) ids.push(item.id);
    expect(ids).toEqual(['n1', 'n2', 'n3']);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(urlOf(fetchImpl, 1)).toContain('cursor=c2');
    expect(urlOf(fetchImpl, 1)).toContain('read=false');
  });

  it('stops requesting when the consumer breaks out', async () => {
    const { resource, fetchImpl } = apiKey(async () => json(200, { data: [ITEM('n1')], nextCursor: 'more', hasMore: true }));
    for await (const item of resource.iterate()) {
      expect(item.id).toBe('n1');
      break;
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('hope.notifications.unreadCount / markRead / markAllRead', () => {
  it('unreadCount: GET notifications/unread-count -> number', async () => {
    const { resource, fetchImpl } = apiKey(async () => json(200, { unread: 7 }));
    await expect(resource.unreadCount()).resolves.toBe(7);
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications/unread-count`);
  });

  it('markRead: PATCH notifications/:id with {read}, defaulting to true', async () => {
    const { resource, fetchImpl } = apiKey(async () => json(200, { ...ITEM('n 1'), read: true }));
    await resource.markRead('n 1');
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications/n%201`);
    expect(initOf(fetchImpl).method).toBe('PATCH');
    expect(JSON.parse(String(initOf(fetchImpl).body))).toEqual({ read: true });
    await resource.markRead('n1', { read: false });
    expect(JSON.parse(String(initOf(fetchImpl, 1).body))).toEqual({ read: false });
  });

  it('markRead: a service account names the clinician in the body', async () => {
    const { resource, fetchImpl } = serviceAccount(async () => json(200, ITEM('n1')));
    await expect(resource.markRead('n1')).rejects.toBeInstanceOf(ClinicianRequiredError);
    await resource.markRead('n1', { clinicianUserId: CLINICIAN });
    expect(JSON.parse(String(initOf(fetchImpl).body))).toEqual({ read: true, clinicianUserId: CLINICIAN });
  });

  it('markAllRead: POST notifications/read-all with the filters -> updated', async () => {
    const { resource, fetchImpl } = apiKey(async () => json(200, { updated: 3 }));
    await expect(resource.markAllRead({ before: '2026-11-01T00:00:00Z', category: 'NOTE_FAILED', consultationId: 'c1' })).resolves.toBe(3);
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications/read-all`);
    expect(initOf(fetchImpl).method).toBe('POST');
    expect(JSON.parse(String(initOf(fetchImpl).body))).toEqual({ before: '2026-11-01T00:00:00Z', category: 'NOTE_FAILED', consultationId: 'c1' });
  });
});

describe('hope.notifications.subscribe / subscribeTenant', () => {
  const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

  it('subscribe: opens notifications/stream/:userId and dispatches frames', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => sse([frame({ type: 'created', userId: CLINICIAN, id: 'n1', unread: 1 }), 'data: not-json\n\n']));
    const resource = new NotificationsResource(new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, maxRetries: 0 }), false);
    const events: unknown[] = [];
    const closed = vi.fn();
    resource.subscribe(CLINICIAN, { onEvent: (e) => events.push(e), onError: vi.fn(), onClosed: closed });
    await tick();
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications/stream/${CLINICIAN}`);
    expect(headerOf(fetchImpl, 'Accept')).toBe('text/event-stream');
    expect(events).toEqual([{ type: 'created', userId: CLINICIAN, id: 'n1', unread: 1 }]);
    expect(closed).toHaveBeenCalledWith('end');
  });

  it('subscribe: defaults to the `me` alias', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => sse([]));
    const resource = new NotificationsResource(new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, maxRetries: 0 }), false);
    resource.subscribe({ onEvent: vi.fn(), onError: vi.fn() });
    await tick();
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications/stream/me`);
  });

  it('subscribeTenant: opens notifications/stream and reports a 403 through onError', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json(403, { message: 'forbidden' }));
    const resource = new NotificationsResource(new Transport({ baseUrl: BASE, getServiceAccountToken: () => 't', fetch: fetchImpl, maxRetries: 0 }), true);
    const onError = vi.fn();
    resource.subscribeTenant({ onEvent: vi.fn(), onError });
    await tick();
    expect(urlOf(fetchImpl)).toBe(`${BASE}/api/v1/notifications/stream`);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe('HopeClient wiring', () => {
  it('exposes hope.notifications', () => {
    const hope = new HopeClient({ baseUrl: BASE, apiKey: 'k', fetch: vi.fn<typeof fetch>() });
    expect(hope.notifications).toBeInstanceOf(NotificationsResource);
  });
});
