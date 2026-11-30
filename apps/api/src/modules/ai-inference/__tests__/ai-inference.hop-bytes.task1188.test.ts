/**
 * TASK-1188 H1 (scope addition) — an IN-PROCESS engine (apps/nlp: GLiNER / BERT weights in the
 * service) makes no network call per inference, so the service reports no bytes. The platform
 * network a call DID spend is the gateway ↔ nlp hop; the gateway counts it, as EGRESS (the body it
 * sent) and INGRESS (the body it received), `byteSource: app` because it is the JSON body measured
 * in the application, not the transport. COST rate 0 (D-3) — recorded for visibility and H1.
 */
import { AiUsageUnit } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';

import { AiInferenceController } from '../ai-inference.controller';

const RESULT = { entities: [{ text: 'chest pain', label: 'SYMPTOM' }], inference_ms: 120, device: 'cpu' };

function build() {
  const client = {
    classifyTokens: vi.fn(async () => RESULT),
    suggestDiagnosis: vi.fn(async () => ({ suggestions: [], inference_ms: 640, device: 'cpu' })),
  };
  const ledger = { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o1'], events: 1 }) };
  const controller = new AiInferenceController(
    client as never,
    {
      openPlatformTaskGate: vi.fn(async () => ({ check: vi.fn(async () => ({ available: true })) })),
      resolveDefault: vi.fn(async () => ({ model: { sourceUri: 'org/medical-ner', slug: 'medical-ner', provider: 'built-in', metaData: null } })),
    } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : undefined)) } as never,
    ledger as never,
  );
  const units = (operation: string) =>
    ledger.recordUsage.mock.calls
      .map((call) => call[0] as { common: { operation: string }; units: Array<{ unit: AiUsageUnit; quantity: unknown; attributesJson?: unknown }> })
      .find((input) => input.common.operation === operation)!.units;
  return { controller, client, units };
}

const bytes = (value: unknown) => String(Buffer.byteLength(JSON.stringify(value), 'utf8'));

describe('gateway ↔ nlp hop bytes (TASK-1188)', () => {
  it('/entities records the request body sent and the response received', async () => {
    const h = build();
    await h.controller.extractEntities({ text: 'chest pain' } as never);
    const sent = (h.client.classifyTokens.mock.calls[0] as unknown[])[0];
    expect(h.units('ner.extract')).toEqual(
      expect.arrayContaining([
        { unit: AiUsageUnit.EGRESS_BYTE, quantity: bytes(sent), attributesJson: { byteSource: 'app' } },
        { unit: AiUsageUnit.INGRESS_BYTE, quantity: bytes(RESULT), attributesJson: { byteSource: 'app' } },
      ]),
    );
  });

  it('/diagnosis records the hop too', async () => {
    const h = build();
    await h.controller.suggestDiagnosis({ text: 'fever and cough' } as never);
    const sent = (h.client.suggestDiagnosis.mock.calls[0] as unknown[])[0];
    expect(h.units('nlp.classify')).toEqual(
      expect.arrayContaining([{ unit: AiUsageUnit.EGRESS_BYTE, quantity: bytes(sent), attributesJson: { byteSource: 'app' } }]),
    );
  });
});
