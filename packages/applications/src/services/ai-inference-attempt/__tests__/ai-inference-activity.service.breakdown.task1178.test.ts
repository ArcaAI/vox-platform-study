/**
 * TASK-1178 C-3 — the workload breakdown: top 8 + Other, GPU share, remote groups without GPU time,
 * window refusal, bucket size, tenant labels, and the frozen fixture shape. The SQL is mocked.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AiInferenceActivityService } from '../ai-inference-activity.service';
import { InferenceActivityBreakdownQuery } from '../dto/inference-activity-breakdown.dto';

const FROM = '2026-11-02T09:00:00.000Z';
const TO = '2026-11-03T09:00:00.000Z';

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/inference-activity-breakdown.fixture.json'), 'utf8'));

const bucket = (iso: string, requests: number, gpuSeconds: number | null) => ({ bucketStart: new Date(iso), requests, gpuSeconds });

function group(key: string | null, requests: number, gpuSeconds: number | null, extra: Record<string, unknown> = {}) {
  return {
    key,
    requests,
    failedRequests: 1,
    p95LatencyMs: 100.4,
    gpuSeconds,
    remote: gpuSeconds === null,
    buckets: [bucket('2026-11-02T10:00:00.000Z', requests, gpuSeconds)],
    ...extra,
  };
}

describe('AiInferenceActivityService.breakdown (TASK-1178 C-3)', () => {
  let attempts: { breakdownRequests: ReturnType<typeof vi.fn> };
  let tenants: { findByIdOrNull: ReturnType<typeof vi.fn>; findAll: ReturnType<typeof vi.fn> };
  let service: AiInferenceActivityService;

  const totals = { requests: 100, failedRequests: 4, p95LatencyMs: 2800.2, gpuSeconds: 200 };

  beforeEach(() => {
    attempts = { breakdownRequests: vi.fn().mockResolvedValue({ totals, groups: [], other: null }) };
    tenants = { findByIdOrNull: vi.fn().mockResolvedValue({ id: 't' }), findAll: vi.fn().mockResolvedValue([]) };
    service = new AiInferenceActivityService(attempts as never, tenants as never);
  });

  it('asks for the top 8, the measure (default requests) and 3600 s buckets for a 24 h window', async () => {
    await service.breakdown(undefined, { from: FROM, to: TO, groupBy: 'model' });
    expect(attempts.breakdownRequests).toHaveBeenCalledWith({ from: new Date(FROM), to: new Date(TO) }, 'model', 3600, 'requests', 8);

    await service.breakdown('t', { from: FROM, to: TO, groupBy: 'service', measure: 'gpuSeconds', model: 'm', operation: 'o', service: 's' });
    expect(attempts.breakdownRequests).toHaveBeenLastCalledWith(
      { from: new Date(FROM), to: new Date(TO), tenantId: 't', model: 'm', operation: 'o', service: 's' },
      'service',
      3600,
      'gpuSeconds',
      8,
    );
  });

  it('uses 6 h buckets past 48 h and accepts exactly 7 days', async () => {
    const res = await service.breakdown(undefined, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:00.000Z', groupBy: 'service' });
    expect(res.bucketSeconds).toBe(21600);
    expect(attempts.breakdownRequests.mock.calls[0][2]).toBe(21600);
    const day2 = await service.breakdown(undefined, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-03T00:00:00.000Z', groupBy: 'service' });
    expect(day2.bucketSeconds).toBe(3600);
  });

  it('refuses a window over 7 days with code WINDOW_TOO_LARGE, before touching the database', async () => {
    const err = await service
      .breakdown(undefined, { from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:01.000Z', groupBy: 'service' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: 'WINDOW_TOO_LARGE' });
    expect(attempts.breakdownRequests).not.toHaveBeenCalled();
  });

  it('is a 404 for an unknown tenant', async () => {
    tenants.findByIdOrNull.mockResolvedValue(null);
    await expect(service.breakdown('nope', { from: FROM, to: TO, groupBy: 'service' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('computes failure %, GPU share, null GPU and remote:true for a remote-only group, and zero-fills buckets', async () => {
    attempts.breakdownRequests.mockResolvedValue({
      totals,
      groups: [group('whisper', 60, 150), group('gpt-4.1', 30, null)],
      other: group(null, 10, 50),
    });

    const res = await service.breakdown(undefined, { from: FROM, to: TO, groupBy: 'model' });

    expect(res.totals).toEqual({ requests: 100, failedRequests: 4, failurePct: 4, p95LatencyMs: 2800, gpuSeconds: 200 });
    expect(res.groups[0]).toMatchObject({ key: 'whisper', label: 'whisper', gpuSeconds: 150, gpuSharePct: 75, remote: false, failurePct: 1.7, p95LatencyMs: 100 });
    expect(res.groups[1]).toMatchObject({ key: 'gpt-4.1', gpuSeconds: null, gpuSharePct: null, remote: true });
    expect(res.other).toMatchObject({ label: 'Other', requests: 10, gpuSeconds: 50, gpuSharePct: 25 });
    expect((res.other as object) && 'key' in (res.other as object)).toBe(false);

    expect(res.groups[0].buckets).toHaveLength(24);
    expect(res.groups[0].buckets.find((b) => b.bucketStart === '2026-11-02T10:00:00.000Z')).toEqual({ bucketStart: '2026-11-02T10:00:00.000Z', requests: 60, gpuSeconds: 150 });
    expect(res.groups[0].buckets[0]).toEqual({ bucketStart: FROM.replace('.000Z', '.000Z'), requests: 0, gpuSeconds: 0 });
    expect(res.groups[1].buckets.every((b) => b.gpuSeconds === null)).toBe(true);
  });

  it('other is null when nothing is left, and shares are 0 (not NaN) when no GPU time was spent', async () => {
    attempts.breakdownRequests.mockResolvedValue({
      totals: { ...totals, gpuSeconds: null },
      groups: [group('a', 5, null)],
      other: null,
    });
    const res = await service.breakdown(undefined, { from: FROM, to: TO, groupBy: 'service' });
    expect(res.other).toBeNull();
    expect(res.totals.gpuSeconds).toBeNull();
    expect(res.groups[0].gpuSharePct).toBeNull();
  });

  it('labels a tenant group with the tenant name from ONE read', async () => {
    attempts.breakdownRequests.mockResolvedValue({ totals, groups: [group('t-1', 60, 10), group('t-2', 40, 5)], other: null });
    tenants.findAll.mockResolvedValue([{ id: 't-1', name: 'Acme Clinic' }]);

    const res = await service.breakdown(undefined, { from: FROM, to: TO, groupBy: 'tenant' });

    expect(tenants.findAll).toHaveBeenCalledTimes(1);
    expect(res.groups.map((g) => [g.key, g.label])).toEqual([
      ['t-1', 'Acme Clinic'],
      ['t-2', 't-2'],
    ]);
  });

  it('answers in the frozen fixture shape', async () => {
    attempts.breakdownRequests.mockResolvedValue({ totals, groups: [group('whisper-large-v3', 60, 150)], other: group(null, 10, 50) });
    const res = await service.breakdown(undefined, { from: FROM, to: TO, groupBy: 'model' });

    const shape = (value: unknown): unknown =>
      Array.isArray(value) ? [value[0] === undefined ? null : shape(value[0])] : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, shape((value as Record<string, unknown>)[k])])) : typeof value;
    const keys = (value: Record<string, unknown>) => Object.keys(value).sort();
    expect(keys(res as never)).toEqual(keys(fixture.response));
    expect(keys(res.totals as never)).toEqual(keys(fixture.response.totals));
    expect(keys(res.groups[0] as never)).toEqual(keys(fixture.response.groups[0]));
    expect(keys(res.groups[0].buckets[0] as never)).toEqual(keys(fixture.response.groups[0].buckets[0]));
    expect(keys(res.other as never)).toEqual(keys(fixture.response.other));
    expect(shape(res.totals)).toEqual(shape(fixture.response.totals));
  });
});

describe('InferenceActivityBreakdownQuery', () => {
  const errorsOf = (plain: Record<string, unknown>): string[] =>
    validateSync(plainToInstance(InferenceActivityBreakdownQuery, plain) as object).map((e) => e.property);

  it('requires a window and a known groupBy; measure is optional but closed', () => {
    expect(errorsOf({ from: FROM, to: TO, groupBy: 'model' })).toEqual([]);
    expect(errorsOf({ from: FROM, to: TO, groupBy: 'model', measure: 'gpuSeconds', service: 'stt', model: 'm', operation: 'o' })).toEqual([]);
    expect(errorsOf({ from: FROM, to: TO })).toContain('groupBy');
    expect(errorsOf({ from: FROM, to: TO, groupBy: 'agent' })).toContain('groupBy');
    expect(errorsOf({ from: FROM, to: TO, groupBy: 'model', measure: 'tokens' })).toContain('measure');
    expect(errorsOf({ groupBy: 'model' })).toEqual(expect.arrayContaining(['from', 'to']));
  });
});
