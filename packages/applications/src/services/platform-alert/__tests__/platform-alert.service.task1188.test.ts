/**
 * TASK-1188 G1 (P1-OD-4) — Alertmanager webhook → platform-admin inbox.
 *
 * - `page` and `ticket` alerts reach every platform admin (ENABLED built-in SUPER_ADMIN assignment in SYSTEM);
 *   `info` and unknown severities create nothing.
 * - Grouped by `fingerprint` + `startsAt`: a repeat of the same firing episode is the same dedupe key, so it
 *   writes nothing new; a re-fire after resolution is a new episode and a new item.
 * - `resolved` updates the item of that episode (`data.status = 'resolved'`) and creates nothing.
 * - Only alertname / severity / summary / namespace / service leave the payload; every other label and
 *   annotation is dropped.
 */
import { ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationCategory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { PlatformAlertService } from '../platform-alert.service';
import type { AlertmanagerWebhookRequest } from '../dto';

const ADMINS = ['admin-1', 'admin-2'];

function alert(overrides: Partial<AlertmanagerWebhookRequest['alerts'][number]> & { severity?: string } = {}) {
  const { severity = 'page', ...rest } = overrides;
  return {
    status: 'firing',
    labels: { alertname: 'SttDown', severity, namespace: 'hope-dev', service: 'hope-stt', pod: 'hope-stt-abc', patient: 'Jane Roe' },
    annotations: { summary: 'STT has no ready replica', description: 'free text that is not forwarded', runbook_url: 'https://x' },
    startsAt: '2026-11-23T10:00:00.123456789Z',
    endsAt: '0001-01-01T00:00:00Z',
    generatorURL: 'http://prometheus/graph',
    fingerprint: 'abc123def4567890',
    ...rest,
  };
}

function payload(alerts: ReturnType<typeof alert>[], status = 'firing'): AlertmanagerWebhookRequest {
  return {
    version: '4',
    groupKey: '{}:{alertname="SttDown"}',
    truncatedAlerts: 0,
    status,
    receiver: 'platform-page',
    groupLabels: { alertname: 'SttDown' },
    commonLabels: {},
    commonAnnotations: {},
    externalURL: 'http://alertmanager',
    alerts,
  } as AlertmanagerWebhookRequest;
}

function build(options: { admins?: string[]; failFor?: string } = {}) {
  const store = new Map<string, Record<string, unknown>>();
  const inbox = {
    createSystem: vi.fn(async (input: { targetUserId: string; dedupeKey: string; data: Record<string, unknown> }) => {
      if (input.targetUserId === options.failFor) throw new Error('boom');
      const key = `${input.targetUserId}|${input.dedupeKey}`;
      if (store.has(key)) return { id: key, created: false };
      store.set(key, { ...input.data });
      return { id: key, created: true };
    }),
    updateSystemData: vi.fn(async (input: { targetUserId: string; dedupeKey: string; data: Record<string, unknown> }) => {
      const key = `${input.targetUserId}|${input.dedupeKey}`;
      const row = store.get(key);
      if (!row) return null;
      const changed = Object.entries(input.data).some(([k, v]) => row[k] !== v);
      Object.assign(row, input.data);
      return { id: key, updated: changed };
    }),
  };
  const assignments = {
    findAll: vi.fn(async () => (options.admins ?? ADMINS).map((userId) => ({ userId }))),
  };
  const clsState: Record<string, unknown> = {};
  const cls = {
    run: vi.fn(async (fn: () => unknown) => fn()),
    set: vi.fn((key: string, value: unknown) => {
      clsState[key] = value;
    }),
    get: vi.fn((key: string) => clsState[key]),
  };
  const eventEmitter = { emit: vi.fn() };
  const service = new PlatformAlertService(assignments as never, inbox as never, eventEmitter as never, cls as never);
  return { service, inbox, assignments, cls, clsState, store };
}

describe('PlatformAlertService.ingestAlertmanager', () => {
  let h: ReturnType<typeof build>;
  beforeEach(() => {
    h = build();
  });

  it('a `page` alert creates one PLATFORM_ALERT item per platform admin, in the SYSTEM tier', async () => {
    const result = await h.service.ingestAlertmanager(payload([alert()]));

    expect(result).toEqual({ received: 1, created: 2, resolved: 0, ignored: 0 });
    expect(h.inbox.createSystem).toHaveBeenCalledTimes(2);
    const input = h.inbox.createSystem.mock.calls[0][0] as unknown as Record<string, unknown>;
    expect(input).toMatchObject({
      tenantId: SYSTEM_TENANT_ID,
      targetUserId: 'admin-1',
      category: NotificationCategory.PLATFORM_ALERT,
      dedupeKey: 'alertmanager:abc123def4567890:2026-11-23T10:00:00.123456789Z',
      subject: { type: 'AlertmanagerAlert', id: 'abc123def4567890' },
    });
    expect(h.clsState.tenantId).toBe(SYSTEM_TENANT_ID);
  });

  it('addresses ENABLED built-in SUPER_ADMIN assignments of the SYSTEM tier only', async () => {
    await h.service.ingestAlertmanager(payload([alert()]));

    expect(h.assignments.findAll).toHaveBeenCalledTimes(1);
    expect(h.assignments.findAll.mock.calls[0]).toEqual([
      { where: { tenantId: SYSTEM_TENANT_ID, resourceStatus: 'ENABLED', Role: { name: 'SUPER_ADMIN', tenantId: SYSTEM_TENANT_ID } } },
    ]);
  });

  it('a `ticket` alert is delivered like a page', async () => {
    const result = await h.service.ingestAlertmanager(payload([alert({ severity: 'ticket' })]));
    expect(result.created).toBe(2);
  });

  it('`info` and unknown or missing severities create nothing (and read no admins)', async () => {
    const result = await h.service.ingestAlertmanager(
      payload([alert({ severity: 'info' }), alert({ severity: 'critical' }), alert({ labels: { alertname: 'NoSeverity' } } as never)]),
    );

    expect(result).toEqual({ received: 3, created: 0, resolved: 0, ignored: 3 });
    expect(h.inbox.createSystem).not.toHaveBeenCalled();
    expect(h.assignments.findAll).not.toHaveBeenCalled();
  });

  it('a repeat of the same firing episode (same fingerprint + startsAt) creates no duplicate', async () => {
    await h.service.ingestAlertmanager(payload([alert()]));
    const repeat = await h.service.ingestAlertmanager(payload([alert()]));

    expect(repeat).toEqual({ received: 1, created: 0, resolved: 0, ignored: 0 });
    expect(h.store.size).toBe(2);
  });

  it('`resolved` marks the episode item resolved and creates nothing', async () => {
    await h.service.ingestAlertmanager(payload([alert()]));
    const result = await h.service.ingestAlertmanager(
      payload([alert({ status: 'resolved', endsAt: '2026-11-23T11:00:00Z' })], 'resolved'),
    );

    expect(result).toEqual({ received: 1, created: 0, resolved: 2, ignored: 0 });
    expect(h.inbox.createSystem).toHaveBeenCalledTimes(2);
    expect(h.inbox.updateSystemData.mock.calls[0][0]).toEqual({
      tenantId: SYSTEM_TENANT_ID,
      targetUserId: 'admin-1',
      dedupeKey: 'alertmanager:abc123def4567890:2026-11-23T10:00:00.123456789Z',
      data: { status: 'resolved', endsAt: '2026-11-23T11:00:00Z' },
    });
    for (const row of h.store.values()) expect(row.status).toBe('resolved');
  });

  it('a resolved alert never seen firing creates nothing', async () => {
    const result = await h.service.ingestAlertmanager(payload([alert({ status: 'resolved' })], 'resolved'));
    expect(result).toEqual({ received: 1, created: 0, resolved: 0, ignored: 0 });
    expect(h.inbox.createSystem).not.toHaveBeenCalled();
  });

  it('a re-fire after resolution (new startsAt) is a new item', async () => {
    await h.service.ingestAlertmanager(payload([alert()]));
    await h.service.ingestAlertmanager(payload([alert({ status: 'resolved' })], 'resolved'));
    const refire = await h.service.ingestAlertmanager(payload([alert({ startsAt: '2026-11-23T12:00:00Z' })]));

    expect(refire.created).toBe(2);
  });

  it('forwards only alertname / severity / summary / namespace / service (+ status, fingerprint, startsAt)', async () => {
    await h.service.ingestAlertmanager(payload([alert()]));

    const data = (h.inbox.createSystem.mock.calls[0][0] as unknown as { data: Record<string, unknown> }).data;
    expect(data).toEqual({
      alertname: 'SttDown',
      severity: 'page',
      summary: 'STT has no ready replica',
      namespace: 'hope-dev',
      service: 'hope-stt',
      status: 'firing',
      fingerprint: 'abc123def4567890',
      startsAt: '2026-11-23T10:00:00.123456789Z',
    });
    expect(JSON.stringify(data)).not.toContain('Jane Roe');
    expect(JSON.stringify(data)).not.toContain('free text');
  });

  it('an alert without a fingerprint is ignored', async () => {
    const result = await h.service.ingestAlertmanager(payload([alert({ fingerprint: '' })]));
    expect(result).toEqual({ received: 1, created: 0, resolved: 0, ignored: 1 });
  });

  it('a failed write is retried by Alertmanager: the call fails with 503 after attempting every admin', async () => {
    const failing = build({ failFor: 'admin-1' });

    await expect(failing.service.ingestAlertmanager(payload([alert()]))).rejects.toThrow(ServiceUnavailableException);
    expect(failing.inbox.createSystem).toHaveBeenCalledTimes(2);
    expect(failing.store.size).toBe(1);
  });
});
