/**
 * UsageOutboxDrainer — rating, the ledger append, and rollup maintenance.
 *
 * This is where double-billing would happen if anything were subtly wrong, so
 * the tests are written against the two failure windows that matter:
 *
 *   1. **Insert succeeded, rollup did not.** The event exists, the aggregate
 *      does not, and a redrain sees the idempotency conflict and skips — the
 *      rollup would be lost forever. Prevented by doing both in ONE transaction.
 *   2. **Everything succeeded, marking DISPATCHED did not.** A redrain re-runs
 *      the whole row; every insert conflicts, no rollup is touched, the row is
 *      marked. Prevented by deriving rollup maintenance from the INSERT
 *      OUTCOME, never from "we processed this row".
 */

import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiCapability, AiCostBasis, AiDeploymentKind, AiUsageOutboxStatus, AiUsageUnit } from '@arcaai/domains';

import { UsageOutboxDrainer } from '../usage-outbox.drainer';
import { USAGE_OUTBOX_PAYLOAD_VERSION } from '../dto';

const TENANT = '50000000-0000-0000-0000-000000000000';
const TX = { __tx: true };

const mockOutboxRepository = { findClaimable: vi.fn(), update: vi.fn() };
const mockEventRepository = { create: vi.fn(), findByIdempotencyKey: vi.fn(async () => null), update: vi.fn() };
const mockHourlyRepository = { accumulate: vi.fn() };
const mockDailyRepository = { accumulate: vi.fn() };
const mockPriceBook = { resolveCostPrice: vi.fn() };
const mockUnitOfWork = { runInTransaction: vi.fn() };

function serializedEvent(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT,
    idempotencyKey: 'llm:req-1:INPUT_TOKEN',
    occurredAt: '2026-08-06T10:15:30.000Z',
    capability: AiCapability.LLM,
    operation: 'generate',
    provider: 'anthropic',
    model: 'claude-sonnet-5',
    deployment: AiDeploymentKind.CLOUD,
    unit: AiUsageUnit.INPUT_TOKEN,
    quantity: '1000',
    costBasis: AiCostBasis.INTERNAL,
    consultationId: 'consult-1',
    doctorId: null,
    departmentId: null,
    requestId: 'req-1',
    sessionId: null,
    attributesJson: null,
    ...overrides,
  };
}

/** A minimal stand-in for AiUsageOutboxEntity with the setters the drainer uses. */
function outboxRow(events: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  return {
    id: 'outbox-1',
    tenantId: TENANT,
    payload: { version: USAGE_OUTBOX_PAYLOAD_VERSION, events },
    status: AiUsageOutboxStatus.PENDING,
    attempts: 0,
    availableAt: new Date('2026-08-06T10:16:00.000Z'),
    lastError: null as string | null,
    ...overrides,
  };
}

/**
 * The drain runs on a BullMQ tick, so there is no request-scoped CLS context;
 * the drainer has to open one itself before `runInTransaction` can set
 * `coreTransactionClient`. This stand-in records what it was given so the
 * per-row tenant context can be asserted.
 */
const mockCls = {
  run: vi.fn(),
  set: vi.fn(),
};

function buildDrainer() {
  // Set here rather than in each `beforeEach`: every one of them calls
  // `vi.clearAllMocks()` first, which would wipe the implementation.
  mockCls.run.mockImplementation(async (work: () => Promise<unknown>) => work());
  return new UsageOutboxDrainer(
    mockOutboxRepository as never,
    mockEventRepository as never,
    mockHourlyRepository as never,
    mockDailyRepository as never,
    mockPriceBook as never,
    mockUnitOfWork as never,
    mockCls as never,
  );
}

describe('UsageOutboxDrainer — rating', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockImplementation(async (entity: unknown) => entity);
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 3n, bookVersion: 'book-v1', currency: 'USD' });
    drainer = buildDrainer();
  });

  it('rates against the COST plane at occurredAt and stamps price + cost + book version', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    await drainer.drainBatch();

    expect(mockPriceBook.resolveCostPrice).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        capability: AiCapability.LLM,
        unit: AiUsageUnit.INPUT_TOKEN,
        provider: 'anthropic',
        model: 'claude-sonnet-5',
        occurredAt: new Date('2026-08-06T10:15:30.000Z'),
      }),
    );

    const written = mockEventRepository.create.mock.calls[0][0];
    expect(written.unitPriceMicros).toBe(3n);
    expect(written.costMicros).toBe(3000n); // 1000 tokens x 3 micros
    expect(written.priceBookVersion).toBe('book-v1');
  });

  it('stamps a ZERO price as 0, never as unrated', async () => {
    // The seeded STT SESSION_SECOND COGS row is deliberately zero.
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p0', unitPriceMicros: 0n, bookVersion: 'book-v1', currency: 'USD' });
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([
        serializedEvent({ capability: AiCapability.STT, unit: AiUsageUnit.SESSION_SECOND, provider: 'whisper_cpp', model: null, quantity: '300' }),
      ]),
    ]);

    await drainer.drainBatch();

    const written = mockEventRepository.create.mock.calls[0][0];
    expect(written.unitPriceMicros).toBe(0n);
    expect(written.costMicros).toBe(0n);
    expect(written.priceBookVersion).toBe('book-v1');
  });

  it('records the event UNRATED rather than dropping it when no price resolves', async () => {
    // Rating fails OPEN: a missing rate is repairable by back-rating from the
    // raw ledger; a missing event is not.
    mockPriceBook.resolveCostPrice.mockResolvedValue(null);
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    const report = await drainer.drainBatch();

    const written = mockEventRepository.create.mock.calls[0][0];
    expect(written.unitPriceMicros).toBeNull();
    expect(written.costMicros).toBeNull();
    expect(written.priceBookVersion).toBeNull();
    expect(report.inserted).toBe(1);
  });

  it('keeps fractional quantities exact through the cost multiplication', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent({ capability: AiCapability.STT, unit: AiUsageUnit.AUDIO_SECOND, quantity: '12.345678' })]),
    ]);

    await drainer.drainBatch();
    // 12.345678 x 3 = 37.037034 -> 37 micros, half-up, no float drift.
    expect(mockEventRepository.create.mock.calls[0][0].costMicros).toBe(37n);
  });
});

describe('UsageOutboxDrainer — ledger append + rollup maintenance', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockImplementation(async (entity: unknown) => entity);
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 3n, bookVersion: 'book-v1', currency: 'USD' });
    drainer = buildDrainer();
  });

  it('appends the event and accumulates BOTH rollups inside ONE transaction', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    await drainer.drainBatch();

    expect(mockUnitOfWork.runInTransaction).toHaveBeenCalledTimes(1);
    // Every write carries the SAME tx client — otherwise a crash between them
    // leaves an event with no aggregate and a redrain that will never fix it.
    expect(mockEventRepository.create).toHaveBeenCalledWith(expect.anything(), TX);
    expect(mockHourlyRepository.accumulate).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.any(String), TX);
    expect(mockDailyRepository.accumulate).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.any(String), TX);
  });

  it('truncates the rollup buckets to the UTC hour and UTC day of occurredAt', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent({ occurredAt: '2026-08-06T10:15:30.500Z' })])]);

    await drainer.drainBatch();

    expect(mockHourlyRepository.accumulate.mock.calls[0][0]).toMatchObject({
      tenantId: TENANT,
      bucketStart: new Date('2026-08-06T10:00:00.000Z'),
      capability: AiCapability.LLM,
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      unit: AiUsageUnit.INPUT_TOKEN,
    });
    expect(mockDailyRepository.accumulate.mock.calls[0][0]).toMatchObject({ bucketStart: new Date('2026-08-06T00:00:00.000Z') });
  });

  it('uses the EMPTY-STRING sentinel for a model-less capability, never null', async () => {
    // A NULL in the unique dimension tuple would let two upserts for the same
    // model-less dimension BOTH insert, silently double-counting.
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent({ capability: AiCapability.STT, unit: AiUsageUnit.AUDIO_SECOND, provider: 'whisper_cpp', model: null })]),
    ]);

    await drainer.drainBatch();
    expect(mockHourlyRepository.accumulate.mock.calls[0][0].model).toBe('');
  });

  it('accumulates the rated cost into the rollups', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);
    await drainer.drainBatch();

    const [, quantityDelta, costDelta] = mockHourlyRepository.accumulate.mock.calls[0];
    expect(String(quantityDelta)).toBe('1000');
    expect(costDelta).toBe(3000n);
  });

  it('EXCLUDES BYOK_NOTIONAL cost from the rollups while still stamping it on the event', async () => {
    // Platform-spend reads must not be inflated by tenant-funded calls (D14) —
    // but the tenant still gets to see its notional spend on the raw row.
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent({ deployment: AiDeploymentKind.BYOK, costBasis: AiCostBasis.BYOK_NOTIONAL })]),
    ]);

    await drainer.drainBatch();

    expect(mockEventRepository.create.mock.calls[0][0].costMicros).toBe(3000n);
    expect(mockHourlyRepository.accumulate.mock.calls[0][2]).toBe(0n);
    expect(mockDailyRepository.accumulate.mock.calls[0][2]).toBe(0n);
  });

  it('A PLATFORM-FUNDED call contributes its FULL cost to the rollups', async () => {
    // A call served on the platform's own (SYSTEM-tenant) cloud credential is
    // platform vendor spend, so it meters as CLOUD + INTERNAL (OD-2) and its
    // cost must reach the COGS rollups. Asserted alongside its mis-stamp below
    // so the price of getting funding attribution wrong is written down: the
    // SAME call stamped BYOK/BYOK_NOTIONAL contributes NOTHING, silently.
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent({ deployment: AiDeploymentKind.CLOUD, costBasis: AiCostBasis.INTERNAL })]),
    ]);

    await drainer.drainBatch();

    expect(mockEventRepository.create.mock.calls[0][0].costMicros).toBe(3000n);
    expect(mockHourlyRepository.accumulate.mock.calls[0][2]).toBe(3000n);
    expect(mockDailyRepository.accumulate.mock.calls[0][2]).toBe(3000n);

    // The mis-stamp this ticket exists to prevent — same call, zero COGS.
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockImplementation(async (entity: unknown) => entity);
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 3n, bookVersion: 'book-v1', currency: 'USD' });
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent({ deployment: AiDeploymentKind.BYOK, costBasis: AiCostBasis.BYOK_NOTIONAL })]),
    ]);

    await drainer.drainBatch();
    expect(mockHourlyRepository.accumulate.mock.calls[0][2]).toBe(0n);
  });

  it('contributes a ZERO cost delta for an unrated event', async () => {
    mockPriceBook.resolveCostPrice.mockResolvedValue(null);
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    await drainer.drainBatch();
    expect(mockHourlyRepository.accumulate.mock.calls[0][2]).toBe(0n);
  });
});

describe('UsageOutboxDrainer — exactly-once-effective under redelivery', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 3n, bookVersion: 'book-v1', currency: 'USD' });
    drainer = buildDrainer();
  });

  it('does NOT touch the rollups when the ledger insert hits the idempotency key', async () => {
    // THE anti-double-billing assertion. The original insert already applied
    // its rollup delta inside its own transaction; applying it again here would
    // double every redelivered event.
    mockEventRepository.create.mockRejectedValue({ code: 'P2002', meta: { target: ['idempotencyKey'] } });
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    const report = await drainer.drainBatch();

    expect(mockHourlyRepository.accumulate).not.toHaveBeenCalled();
    expect(mockDailyRepository.accumulate).not.toHaveBeenCalled();
    expect(report).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
    // The row is still finished — a redelivery is a success, not an error.
    expect(mockOutboxRepository.update).toHaveBeenCalled();
  });

  // TASK-1180 noise budget (log-line contract §4.5): the drain runs every few seconds under
  // traffic, so a clean batch is a debug line; a batch with a failed row stays an info line.
  it('a clean batch writes no info summary; a batch with a failed row does', async () => {
    const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const summaries = () =>
      info.mock.calls.filter(([entry]) => (entry as { message?: string }).message === 'Usage outbox drained');
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);
    mockPriceBook.resolveCostPrice.mockResolvedValue(null);

    await drainer.drainBatch();
    expect(summaries()).toHaveLength(0);

    mockEventRepository.create.mockRejectedValue(new Error('database unavailable'));
    await drainer.drainBatch();
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0]![0]).toMatchObject({ failed: 1 });
    vi.restoreAllMocks();
  });

  it('TASK-1059 D-16: treats a Prisma 7 driver-adapter unique violation as already delivered', async () => {
    mockEventRepository.create.mockRejectedValue({
      code: 'P2002',
      message: 'Unique constraint failed on the constraint: `AiUsageEvent_idempotencyKey_key`',
      meta: { modelName: 'AiUsageEvent', driverAdapterError: { cause: { kind: 'UniqueConstraintViolation', constraint: { index: 'AiUsageEvent_idempotencyKey_key' } } } },
    });
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    const report = await drainer.drainBatch();

    expect(report).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
    expect(mockHourlyRepository.accumulate).not.toHaveBeenCalled();
  });

  it('TASK-1059 D-16: also matches a driver-adapter constraint given as fields', async () => {
    mockEventRepository.create.mockRejectedValue({
      code: 'P2002',
      meta: { driverAdapterError: { cause: { constraint: { fields: ['idempotencyKey'] } } } },
    });
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    const report = await drainer.drainBatch();

    expect(report).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
  });

  it('is a full no-op on a complete redrain, then marks the row DISPATCHED', async () => {
    mockEventRepository.create.mockRejectedValue({ code: 'P2002', meta: { target: ['idempotencyKey'] } });
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent(), serializedEvent({ idempotencyKey: 'llm:req-1:OUTPUT_TOKEN' })]),
    ]);

    await drainer.drainBatch();

    expect(mockHourlyRepository.accumulate).not.toHaveBeenCalled();
    const marked = mockOutboxRepository.update.mock.calls[0][1];
    expect(marked.status).toBe(AiUsageOutboxStatus.DISPATCHED);
  });

  it('drains the surviving events of a partially-applied row', async () => {
    // The crash-mid-row case: the first event landed on a previous attempt, the
    // second did not. Exactly one insert, exactly one rollup delta.
    mockEventRepository.create
      .mockRejectedValueOnce({ code: 'P2002', meta: { target: ['idempotencyKey'] } })
      .mockImplementationOnce(async (entity: unknown) => entity);
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent(), serializedEvent({ idempotencyKey: 'llm:req-1:OUTPUT_TOKEN' })]),
    ]);

    const report = await drainer.drainBatch();

    expect(report).toMatchObject({ inserted: 1, skipped: 1 });
    expect(mockHourlyRepository.accumulate).toHaveBeenCalledTimes(1);
  });

  it('rethrows a NON-idempotency database error so the row retries', async () => {
    // Reporting a connection error as "already recorded" would silently drop
    // usage — the one outcome this table exists to prevent.
    mockEventRepository.create.mockRejectedValue({ code: 'P1001', message: 'cannot reach database' });
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    const report = await drainer.drainBatch();

    expect(report).toMatchObject({ inserted: 0, failed: 1 });
    const retried = mockOutboxRepository.update.mock.calls[0][1];
    expect(retried.status).toBe(AiUsageOutboxStatus.PENDING);
    expect(retried.attempts).toBe(1);
  });
});

describe('UsageOutboxDrainer — retry, backoff and permanent failure', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 3n, bookVersion: 'book-v1', currency: 'USD' });
    mockEventRepository.create.mockRejectedValue(new Error('boom'));
    drainer = buildDrainer();
  });

  it('pushes availableAt out exponentially on each attempt', async () => {
    const now = new Date('2026-08-06T12:00:00.000Z');
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()], { attempts: 2 })]);

    await drainer.drainBatch(10, now);

    const retried = mockOutboxRepository.update.mock.calls[0][1];
    expect(retried.attempts).toBe(3);
    // 30s base, doubling: attempt 3 -> 30s * 2^2 = 120s.
    expect(retried.availableAt.getTime()).toBe(now.getTime() + 120_000);
    expect(retried.status).toBe(AiUsageOutboxStatus.PENDING);
  });

  it('caps the backoff so a stuck row is still retried within the hour', async () => {
    const now = new Date('2026-08-06T12:00:00.000Z');
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()], { attempts: 6 })]);

    await drainer.drainBatch(10, now);
    expect(mockOutboxRepository.update.mock.calls[0][1].availableAt.getTime()).toBe(now.getTime() + 1_800_000);
  });

  it('marks a row FAILED once it exhausts its attempts', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()], { attempts: 7 })]);

    const report = await drainer.drainBatch();

    const failed = mockOutboxRepository.update.mock.calls[0][1];
    expect(failed.status).toBe(AiUsageOutboxStatus.FAILED);
    expect(failed.lastError).toContain('boom');
    expect(report.failed).toBe(1);
  });

  it('bounds lastError — it is a diagnostic, never a payload dump', async () => {
    mockEventRepository.create.mockRejectedValue(new Error('x'.repeat(5000)));
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()], { attempts: 7 })]);

    await drainer.drainBatch();
    expect(mockOutboxRepository.update.mock.calls[0][1].lastError.length).toBeLessThanOrEqual(500);
  });

  it('FAILS a payload whose version it does not understand — immediately, without retrying', async () => {
    // Re-interpreting an unknown payload shape on a guess is how a money
    // pipeline invents numbers. Retrying it forever is just noise.
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()], { payload: { version: 99, events: [] } })]);

    const report = await drainer.drainBatch();

    const failed = mockOutboxRepository.update.mock.calls[0][1];
    expect(failed.status).toBe(AiUsageOutboxStatus.FAILED);
    expect(failed.lastError).toMatch(/version/i);
    expect(report.failed).toBe(1);
    expect(mockEventRepository.create).not.toHaveBeenCalled();
  });
});

describe('UsageOutboxDrainer — batch behaviour', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockImplementation(async (entity: unknown) => entity);
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 1n, bookVersion: 'book-v1', currency: 'USD' });
    drainer = buildDrainer();
  });

  it('claims only rows whose backoff has elapsed', async () => {
    const now = new Date('2026-08-06T12:00:00.000Z');
    mockOutboxRepository.findClaimable.mockResolvedValue([]);
    await drainer.drainBatch(25, now);
    expect(mockOutboxRepository.findClaimable).toHaveBeenCalledWith(25, now);
  });

  it('keeps draining after one row fails — one poisoned row must not stall the queue', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent()], { id: 'bad', payload: { version: 99, events: [] } }),
      outboxRow([serializedEvent()], { id: 'good' }),
    ]);

    const report = await drainer.drainBatch();
    expect(report).toMatchObject({ rows: 2, inserted: 1, failed: 1 });
  });

  it('reports an empty drain without touching anything', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([]);
    expect(await drainer.drainBatch()).toEqual({ rows: 0, inserted: 0, skipped: 0, failed: 0 });
    expect(mockOutboxRepository.update).not.toHaveBeenCalled();
  });
});

/**
 * The drain fires from a BullMQ scheduler tick, so no ClsMiddleware/Guard has run
 * and there is NO ambient CLS context. `CoreUnitOfWorkService.runInTransaction`
 * sets `coreTransactionClient` in CLS, which throws outside a context — so every
 * row failed with "Cannot set the key 'coreTransactionClient'. No CLS context
 * available", retried to `attempts=5`, and the outbox never drained at all. The
 * drainer therefore has to open its own context, per row, carrying that row's
 * tenant (the batch spans tenants).
 */
describe('UsageOutboxDrainer — worker CLS context', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockImplementation(async (entity: unknown) => entity);
    mockPriceBook.resolveCostPrice.mockResolvedValue({ priceBookId: 'p1', unitPriceMicros: 3n, bookVersion: 'book-v1', currency: 'USD' });
    drainer = buildDrainer();
  });

  it('opens a CLS context before doing any row work', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    await drainer.drainBatch();

    expect(mockCls.run).toHaveBeenCalledTimes(1);
    expect(mockCls.set).toHaveBeenCalledWith('tenantId', TENANT);
  });

  it('opens ONE context per row so a multi-tenant batch never scopes rows to the wrong tenant', async () => {
    const otherTenant = '50000000-0000-0000-0000-000000000009';
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent()], { id: 'row-a' }),
      outboxRow([serializedEvent()], { id: 'row-b', tenantId: otherTenant }),
    ]);

    await drainer.drainBatch();

    expect(mockCls.run).toHaveBeenCalledTimes(2);
    const tenants = mockCls.set.mock.calls.filter(([key]) => key === 'tenantId').map(([, value]) => value);
    expect(tenants).toEqual([TENANT, otherTenant]);
  });
});

/**
 * TASK-890 §3.13 (wave-2b close) — an ATTRIBUTE the winning row lacks, added to it.
 *
 * Two emitters legitimately observe ONE streamed generation: the gateway's SSE relay (which sees
 * the terminal frame and therefore almost always writes first) and the bench that opened it
 * (`finalizePromptTemplateTest` / the draft-agent test finalize, which read the same usage back
 * by task id). They share `UsageIdempotencyKey.llmRequest(taskId)` ON PURPOSE — the generation is
 * billed once — but the loser's row was DISCARDED whole, and with it the only emitter that knew
 * `trigger: 'PROMPT_TEST'` / `'AGENT_TEST'`. Every streamed bench run lost the dimension,
 * silently, whichever way the race went.
 */
describe('UsageOutboxDrainer — attribute back-fill on an idempotency conflict', () => {
  let drainer: UsageOutboxDrainer;
  const conflict = { code: 'P2002', meta: { target: ['idempotencyKey'] } };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockRejectedValue(conflict);
    mockPriceBook.resolveCostPrice.mockResolvedValue(null);
    drainer = buildDrainer();
  });

  it('adds a key the stored row does not carry, and touches nothing else', async () => {
    const stored = { id: 'evt-1', attributesJson: { trigger: undefined } as Record<string, unknown> | null };
    stored.attributesJson = null;
    mockEventRepository.findByIdempotencyKey.mockResolvedValue(stored);
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent({ attributesJson: { trigger: 'PROMPT_TEST' } })])]);

    const report = await drainer.drainBatch();

    expect(mockEventRepository.update).toHaveBeenCalledWith('evt-1', stored);
    expect(stored.attributesJson).toEqual({ trigger: 'PROMPT_TEST' });
    // The units were already banked by the insert that won: no second event, no rollup delta.
    expect(report).toMatchObject({ inserted: 0, skipped: 1 });
    expect(mockHourlyRepository.accumulate).not.toHaveBeenCalled();
  });

  it('never OVERWRITES a key the winner already answered — the outcome cannot depend on who raced first', async () => {
    const stored = { id: 'evt-1', attributesJson: { trigger: 'CONSULTATION', guardrail: 'screened' } as Record<string, unknown> };
    mockEventRepository.findByIdempotencyKey.mockResolvedValue(stored);
    mockOutboxRepository.findClaimable.mockResolvedValue([
      outboxRow([serializedEvent({ attributesJson: { trigger: 'PROMPT_TEST', contextBand: 'small' } })]),
    ]);

    await drainer.drainBatch();

    expect(stored.attributesJson).toEqual({ trigger: 'CONSULTATION', guardrail: 'screened', contextBand: 'small' });
  });

  it('writes nothing when the conflicting event carries no attributes at all', async () => {
    mockEventRepository.findByIdempotencyKey.mockResolvedValue({ id: 'evt-1', attributesJson: { trigger: 'CONSULTATION' } });
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent()])]);

    await drainer.drainBatch();

    expect(mockEventRepository.findByIdempotencyKey).not.toHaveBeenCalled();
    expect(mockEventRepository.update).not.toHaveBeenCalled();
  });

  it('is BEST-EFFORT: a failed back-fill never makes the drainer retry a row whose units are banked', async () => {
    mockEventRepository.findByIdempotencyKey.mockRejectedValue(new Error('read failed'));
    mockOutboxRepository.findClaimable.mockResolvedValue([outboxRow([serializedEvent({ attributesJson: { trigger: 'AGENT_TEST' } })])]);

    const report = await drainer.drainBatch();

    expect(report).toMatchObject({ inserted: 0, skipped: 1, failed: 0 });
    expect(mockOutboxRepository.update).toHaveBeenCalled();
  });
});

// TASK-1099 — the tick used to claim ONE 200-row batch per 30s (~6.7 rows/s) while a loaded
// harness worker produced ~50 compute-sample rows/s, so the backlog grew to ~9k rows and CPU
// billing lagged by minutes. A batch drains in about one second, so the cap, not the per-row
// cost, was the bottleneck: a tick now keeps claiming batches until the outbox is idle or its
// time budget is spent. Billing semantics are unchanged — every row still goes through `drainBatch`.
describe('UsageOutboxDrainer — drainUntilIdle', () => {
  let drainer: UsageOutboxDrainer;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUnitOfWork.runInTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(TX));
    mockEventRepository.create.mockImplementation(async (entity: unknown) => entity);
    mockPriceBook.resolveCostPrice.mockResolvedValue(null);
    drainer = buildDrainer();
  });

  function rows(n: number, prefix: string) {
    return Array.from({ length: n }, (_, i) =>
      outboxRow([serializedEvent({ idempotencyKey: `${prefix}-${i}` })], { id: `${prefix}-${i}` }),
    );
  }

  it('keeps claiming full batches until a short batch says the outbox is idle', async () => {
    mockOutboxRepository.findClaimable
      .mockResolvedValueOnce(rows(2, 'a'))
      .mockResolvedValueOnce(rows(2, 'b'))
      .mockResolvedValueOnce(rows(1, 'c'));

    const report = await drainer.drainUntilIdle({ batchSize: 2, budgetMs: 60_000 });

    expect(mockOutboxRepository.findClaimable).toHaveBeenCalledTimes(3);
    expect(report).toEqual({ rows: 5, inserted: 5, skipped: 0, failed: 0, batches: 3 });
  });

  it('stops at the time budget even while full batches keep coming', async () => {
    mockOutboxRepository.findClaimable.mockImplementation(async () => rows(2, `r${Math.random()}`));
    let t = 0;
    const clock = () => (t += 1_000);

    const report = await drainer.drainUntilIdle({ batchSize: 2, budgetMs: 2_500, clock });

    expect(report.batches).toBeLessThanOrEqual(3);
    expect(report.batches).toBeGreaterThanOrEqual(1);
  });

  it('stops when a whole batch failed rather than hot-looping on a broken database', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue(rows(2, 'x'));
    mockUnitOfWork.runInTransaction.mockRejectedValue(new Error('connection refused'));

    const report = await drainer.drainUntilIdle({ batchSize: 2, budgetMs: 60_000 });

    expect(mockOutboxRepository.findClaimable).toHaveBeenCalledTimes(1);
    expect(report).toMatchObject({ rows: 2, failed: 2, batches: 1 });
  });

  it('reports an empty outbox after one claim', async () => {
    mockOutboxRepository.findClaimable.mockResolvedValue([]);
    expect(await drainer.drainUntilIdle()).toEqual({ rows: 0, inserted: 0, skipped: 0, failed: 0, batches: 1 });
  });
});
