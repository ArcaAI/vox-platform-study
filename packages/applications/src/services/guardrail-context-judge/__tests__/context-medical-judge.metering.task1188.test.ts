/**
 * TASK-1188 (Phase 2 leftover, lane 3d-ledger) — the context medical judge is METERED.
 *
 * Every surface that assembles narrative context (the pre-summary job, the note composer, agent
 * invocations, the live lane) asks guardrail `POST /api/medical/validate` (`scope: "context"`) for a
 * verdict, and guardrail answers with its own per-call LLM usage on `stats` (`GuardrailCallStats`:
 * `prompt_tokens`, `predicted_tokens`, `total_ms`, `provider`, `model`). Nothing recorded it, so the
 * judge's model time was invisible to the ledger and to the activity views.
 *
 * It is recorded as `guardrail.validate` (metered for COGS, never invoiced — D16), once per judge
 * call that reached a model. A call answered entirely from the verdict cache spent nothing and
 * records nothing; a ledger failure never fails the judge.
 */
import { describe, expect, it, vi } from 'vitest';
import { AiCapability, AiCostBasis, AiDeploymentKind, AiUsageUnit } from '@arcaai/domains';

import { ContextMedicalJudgeService } from '../context-medical-judge.service';

const TENANT = '7a000000-0000-0000-0000-000000000001';
const CONSULTATION = '7c000000-0000-0000-0000-000000000003';

const STATS = { prompt_tokens: 300, predicted_tokens: 4, total_ms: 850, provider: 'lmstudio', model: 'granite-guardian' };

function harness(options: { ledger?: { recordUsage: ReturnType<typeof vi.fn> }; device?: string | null } = {}) {
  const store = new Map<string, string>();
  const cache = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    setex: vi.fn(async (key: string, _t: number, value: string) => void store.set(key, value)),
  };
  const post = vi.fn(async (_url: string, body: { regions: Array<{ key: string }> }) => ({
    data: {
      stats: STATS,
      region_verdicts: body.regions.map((region) => ({ key: region.key, is_medical: true, context_type: 'clinical', confidence: 0.9 })),
    },
  }));
  const ledger = options.ledger ?? { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o-1'], events: 2 }) };
  const devices = { resolve: vi.fn(async () => (options.device === undefined ? 'cuda' : options.device)) };
  const service = new ContextMedicalJudgeService(
    { axiosRef: { post } } as never,
    { get: vi.fn(() => 'http://guardrail.test') } as never,
    undefined,
    { getValueWithDefault: vi.fn((_key: string, fallback: unknown) => fallback) } as never,
    cache as never,
    undefined,
    ledger as never,
    devices as never,
  );
  const batches = () =>
    ledger.recordUsage.mock.calls.map((call) => call[0] as { common: Record<string, unknown>; units: Array<{ unit: string; quantity: unknown }> });
  return { service, post, ledger, batches };
}

const items = [{ id: 'cn-1', kind: 'case_note' as const, text: 'BP checked, follow up in 2 weeks.' }];

describe('ContextMedicalJudgeService — metering (TASK-1188)', () => {
  it('records the judge call’s own tokens and compute as guardrail.validate, attributed to the request', async () => {
    const h = harness();
    await h.service.judge({ tenantId: TENANT, consultationId: CONSULTATION, requestId: 'job-1', items });

    expect(h.batches()).toHaveLength(1);
    const [batch] = h.batches();
    expect(batch.common).toMatchObject({
      tenantId: TENANT,
      capability: AiCapability.LLM,
      operation: 'guardrail.validate',
      provider: 'lm-studio',
      model: 'granite-guardian',
      deployment: AiDeploymentKind.SELF_HOSTED,
      consultationId: CONSULTATION,
      requestId: 'job-1',
    });
    // Platform money: an absent basis is INTERNAL at the ledger (never BYOK_NOTIONAL — the guardian is the platform's).
    expect(batch.common.costBasis ?? AiCostBasis.INTERNAL).toBe(AiCostBasis.INTERNAL);
    expect(String(batch.common.idempotencyKey)).toMatch(/^guardrail:context-judge:job-1:[0-9a-f]{16}$/);
    expect(batch.units).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ unit: AiUsageUnit.INPUT_TOKEN, quantity: 300 }),
        expect.objectContaining({ unit: AiUsageUnit.OUTPUT_TOKEN, quantity: 4 }),
        expect.objectContaining({ unit: AiUsageUnit.GPU_SECOND, quantity: '0.850' }),
      ]),
    );
  });

  it('keys a retried judgement of the same content to the same event, and different content to another', async () => {
    const h = harness();
    await h.service.judge({ tenantId: TENANT, requestId: 'job-1', items });
    const other = harness();
    await other.service.judge({ tenantId: TENANT, requestId: 'job-1', items: [{ id: 'cn-2', kind: 'case_note', text: 'Different note.' }] });
    const again = harness();
    await again.service.judge({ tenantId: TENANT, requestId: 'job-1', items });

    expect(again.batches()[0].common.idempotencyKey).toBe(h.batches()[0].common.idempotencyKey);
    expect(other.batches()[0].common.idempotencyKey).not.toBe(h.batches()[0].common.idempotencyKey);
  });

  it('records nothing when every verdict came from the cache — no model ran', async () => {
    const h = harness();
    await h.service.judge({ tenantId: TENANT, requestId: 'job-1', items });
    h.ledger.recordUsage.mockClear();
    await h.service.judge({ tenantId: TENANT, requestId: 'job-2', items });
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.ledger.recordUsage).not.toHaveBeenCalled();
  });

  it('a ledger failure never fails the judgement', async () => {
    const h = harness({ ledger: { recordUsage: vi.fn().mockRejectedValue(new Error('ledger down')) } });
    await expect(h.service.judge({ tenantId: TENANT, requestId: 'job-1', items })).resolves.toMatchObject({ inScopeIds: ['cn-1'], refused: false });
  });
});
