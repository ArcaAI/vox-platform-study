/**
 * TASK-1188 H2 — after a batch, the drainer announces WHICH tenants gained ledger rows
 * (`USAGE_LEDGER_APPENDED_EVENT`), so the spend-cap notice check runs off the request hot path, once
 * per tenant per batch, right when spend changed. Nothing is announced for a batch that appended
 * nothing (redeliveries, failures), and a drainer built without an emitter still drains.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiCapability, AiCostBasis, AiDeploymentKind, AiUsageOutboxStatus, AiUsageUnit } from '@arcaai/domains';

import { USAGE_OUTBOX_PAYLOAD_VERSION } from '../dto';
import { USAGE_LEDGER_APPENDED_EVENT } from '../usage-ledger.constants';
import { UsageOutboxDrainer } from '../usage-outbox.drainer';

const T1 = 'aaaaaaaa-0000-0000-0000-000000000001';
const T2 = 'aaaaaaaa-0000-0000-0000-000000000002';

const outbox = { findClaimable: vi.fn(), update: vi.fn() };
const events = { create: vi.fn(async (entity: unknown) => entity), findByIdempotencyKey: vi.fn(async () => null), update: vi.fn() };
const rollup = { accumulate: vi.fn() };
const priceBook = { resolveCostPrice: vi.fn(async () => null) };
const unitOfWork = { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({})) };
const cls = { run: vi.fn(async (work: () => Promise<unknown>) => work()), set: vi.fn() };
const emitter = { emit: vi.fn() };

const drainer = (withEmitter = true) =>
  new UsageOutboxDrainer(
    outbox as never,
    events as never,
    rollup as never,
    rollup as never,
    priceBook as never,
    unitOfWork as never,
    cls as never,
    ...((withEmitter ? [emitter] : []) as never[]),
  );

const row = (id: string, tenantId: string) => ({
  id,
  tenantId,
  payload: {
    version: USAGE_OUTBOX_PAYLOAD_VERSION,
    events: [
      {
        tenantId,
        idempotencyKey: `k-${id}`,
        occurredAt: '2026-11-23T10:00:00.000Z',
        capability: AiCapability.LLM,
        operation: 'text.generate',
        provider: 'azure',
        model: 'gpt-4o',
        deployment: AiDeploymentKind.CLOUD,
        unit: AiUsageUnit.INPUT_TOKEN,
        quantity: '10',
        costBasis: AiCostBasis.INTERNAL,
      },
    ],
  },
  status: AiUsageOutboxStatus.PENDING,
  attempts: 0,
  availableAt: new Date(),
  lastError: null,
});

beforeEach(() => vi.clearAllMocks());

describe('TASK-1188 H2 — the drainer announces the tenants it appended for', () => {
  it('once per batch, each tenant once', async () => {
    outbox.findClaimable.mockResolvedValue([row('o-1', T1), row('o-2', T2), row('o-3', T1)]);
    await drainer().drainBatch();
    expect(emitter.emit).toHaveBeenCalledTimes(1);
    expect(emitter.emit).toHaveBeenCalledWith(USAGE_LEDGER_APPENDED_EVENT, { tenantIds: [T1, T2] });
  });

  it('nothing appended (all redeliveries): nothing announced', async () => {
    events.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002', meta: { target: ['idempotencyKey'] } }));
    outbox.findClaimable.mockResolvedValue([row('o-1', T1)]);
    const report = await drainer().drainBatch();
    expect(report.inserted).toBe(0);
    expect(emitter.emit).not.toHaveBeenCalled();
    events.create.mockImplementation(async (entity: unknown) => entity);
  });

  it('a drainer built without an emitter drains as before', async () => {
    outbox.findClaimable.mockResolvedValue([row('o-1', T1)]);
    await expect(drainer(false).drainBatch()).resolves.toMatchObject({ rows: 1, inserted: 1 });
  });
});
