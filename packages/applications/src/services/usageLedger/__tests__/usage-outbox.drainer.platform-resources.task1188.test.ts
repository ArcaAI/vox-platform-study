/**
 * TASK-1188 H1 / H5 — the platform-resource rows of a call drain, rate and roll up like any other.
 *
 * Python services report per-call CPU seconds and wire bytes (lane 3d-py); the gateway emitters turn
 * them into `CPU_SECOND` / `EGRESS_BYTE` / `INGRESS_BYTE` rows through `appendComputeAndByteUnits`
 * (no new unit, no new payload field). This pins what the drainer does with them:
 *
 *  - every row is rated on the COST plane under its own (capability, unit, provider), so an internal
 *    engine's CPU and network are priced from the price book (H1);
 *  - the rollup keeps `deployment`, which is the only dimension the invoice engine has to tell a
 *    BYO call's platform overhead (deployment BYOK) from platform COGS (H5);
 *  - a BYO call's platform CPU (`costBasis: INTERNAL` on a BYOK row) counts as platform cost, while
 *    its tenant-funded rows (`BYOK_NOTIONAL`) add nothing to the aggregate cost (D14).
 *
 * Characterisation: the drainer was already unit-agnostic; this file pins it for the Phase 3 rows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiCapability, AiCostBasis, AiDeploymentKind, AiUsageOutboxStatus, AiUsageUnit } from '@arcaai/domains';

import { USAGE_OUTBOX_PAYLOAD_VERSION } from '../dto';
import { UsageOutboxDrainer } from '../usage-outbox.drainer';

const TENANT = 'aaaaaaaa-0000-0000-0000-000000000001';
const TX = { __tx: true };

const outbox = { findClaimable: vi.fn(), update: vi.fn() };
const events = { create: vi.fn(async (entity: unknown) => entity), findByIdempotencyKey: vi.fn(async () => null), update: vi.fn() };
const hourly = { accumulate: vi.fn() };
const daily = { accumulate: vi.fn() };
const COST: Record<string, bigint> = { CPU_SECOND: 10n, EGRESS_BYTE: 0n, INGRESS_BYTE: 0n, GPU_SECOND: 138n };
const priceBook = {
  resolveCostPrice: vi.fn(async (input: { unit: AiUsageUnit }) =>
    COST[input.unit] === undefined
      ? null
      : { priceBookId: `cost-${input.unit}`, unitPriceMicros: COST[input.unit], bookVersion: 'compute-v1', currency: 'USD' },
  ),
};
const unitOfWork = { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(TX)) };
const cls = { run: vi.fn(async (work: () => Promise<unknown>) => work()), set: vi.fn() };

const drainer = () =>
  new UsageOutboxDrainer(outbox as never, events as never, hourly as never, daily as never, priceBook as never, unitOfWork as never, cls as never);

const event = (unit: AiUsageUnit, quantity: string, overrides: Record<string, unknown> = {}) => ({
  tenantId: TENANT,
  idempotencyKey: `nlp:req-1:${unit}`,
  occurredAt: '2026-11-23T10:00:00.000Z',
  capability: AiCapability.NLP,
  operation: 'ner.extract',
  provider: 'gliner',
  model: 'gliner-medical',
  deployment: AiDeploymentKind.SELF_HOSTED,
  unit,
  quantity,
  costBasis: AiCostBasis.INTERNAL,
  consultationId: null,
  doctorId: null,
  departmentId: null,
  requestId: 'req-1',
  sessionId: null,
  attributesJson: null,
  ...overrides,
});

const row = (payloadEvents: unknown[]) => ({
  id: 'o-1',
  tenantId: TENANT,
  payload: { version: USAGE_OUTBOX_PAYLOAD_VERSION, events: payloadEvents },
  status: AiUsageOutboxStatus.PENDING,
  attempts: 0,
  availableAt: new Date(),
  lastError: null,
});

beforeEach(() => vi.clearAllMocks());

describe('platform-resource rows through the drainer (TASK-1188 H1/H5)', () => {
  it('rates an internal engine’s CPU and wire bytes on the COST plane and rolls each up under its unit', async () => {
    outbox.findClaimable.mockResolvedValue([
      row([
        event(AiUsageUnit.CPU_SECOND, '1.500', { attributesJson: { device: 'cpu' } }),
        event(AiUsageUnit.EGRESS_BYTE, '2048', { attributesJson: { byteSource: 'wire' } }),
        event(AiUsageUnit.INGRESS_BYTE, '512', { attributesJson: { byteSource: 'wire' } }),
      ]),
    ]);

    const report = await drainer().drainBatch();

    expect(report).toMatchObject({ rows: 1, inserted: 3, failed: 0 });
    const stamped = events.create.mock.calls.map(
      ([entity]) => entity as { unit: AiUsageUnit; costMicros: bigint | null; priceBookVersion: string | null },
    );
    expect(stamped.map((entity) => [entity.unit, entity.costMicros, entity.priceBookVersion])).toEqual([
      [AiUsageUnit.CPU_SECOND, 15n, 'compute-v1'], // 1.5 s × 10µ
      [AiUsageUnit.EGRESS_BYTE, 0n, 'compute-v1'], // rated at a real 0, not unrated
      [AiUsageUnit.INGRESS_BYTE, 0n, 'compute-v1'],
    ]);
    expect(daily.accumulate.mock.calls.map(([dimension, quantity]) => [dimension.unit, dimension.deployment, quantity])).toEqual([
      [AiUsageUnit.CPU_SECOND, AiDeploymentKind.SELF_HOSTED, '1.5'],
      [AiUsageUnit.EGRESS_BYTE, AiDeploymentKind.SELF_HOSTED, '2048'],
      [AiUsageUnit.INGRESS_BYTE, AiDeploymentKind.SELF_HOSTED, '512'],
    ]);
  });

  it('keeps deployment BYOK on a BYO call’s platform rows; its INTERNAL CPU is platform cost, its notional bytes are not', async () => {
    const byo = { capability: AiCapability.LLM, operation: 'generate', provider: 'openai-compatible', deployment: AiDeploymentKind.BYOK };
    outbox.findClaimable.mockResolvedValue([
      row([
        event(AiUsageUnit.CPU_SECOND, '2.000', { ...byo, idempotencyKey: 'llm:r:CPU_SECOND', costBasis: AiCostBasis.INTERNAL }),
        event(AiUsageUnit.EGRESS_BYTE, '4096', { ...byo, idempotencyKey: 'llm:r:EGRESS_BYTE', costBasis: AiCostBasis.BYOK_NOTIONAL }),
      ]),
    ]);

    await drainer().drainBatch();

    // [unit, deployment, quantity, costDelta]
    expect(daily.accumulate.mock.calls.map(([dimension, quantity, cost]) => [dimension.unit, dimension.deployment, quantity, cost])).toEqual([
      [AiUsageUnit.CPU_SECOND, AiDeploymentKind.BYOK, '2', 20n],
      [AiUsageUnit.EGRESS_BYTE, AiDeploymentKind.BYOK, '4096', 0n],
    ]);
  });
});
