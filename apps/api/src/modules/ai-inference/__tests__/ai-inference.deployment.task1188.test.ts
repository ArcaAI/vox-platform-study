/**
 * TASK-1188 J6 — the `/text-analyses` NLP rows state the deployment of the model that SERVED.
 *
 * `/entities` (`ner.extract`) and `/diagnosis` (`nlp.classify`) stamped `SELF_HOSTED` as a literal,
 * whatever the elected `AiModel` row said. The text chain takes locality from the resolved row
 * (`AiModel.deploymentKind`); these rows now do too. A row that states none keeps `SELF_HOSTED`
 * (the platform's in-process weights), so every existing fixture reads as before.
 */
import { AiDeploymentKind, AiUsageUnit } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';

import { AiInferenceController } from '../ai-inference.controller';

const row = (deploymentKind?: AiDeploymentKind) => ({
  sourceUri: 'org/medical-ner',
  slug: 'medical-ner',
  provider: 'built-in',
  metaData: null,
  ...(deploymentKind ? { deploymentKind } : {}),
});

function build(deploymentKind?: AiDeploymentKind) {
  const client = {
    classifyTokens: vi.fn(async () => ({ entities: [], inference_ms: 120, device: 'cpu' })),
    suggestDiagnosis: vi.fn(async () => ({ suggestions: [], inference_ms: 640, device: 'cpu' })),
  };
  const ledger = { recordUsage: vi.fn().mockResolvedValue({ outboxIds: ['o1'], events: 1 }) };
  const controller = new AiInferenceController(
    client as never,
    { openPlatformTaskGate: vi.fn(async () => ({ check: vi.fn(async () => ({ available: true })) })), resolveDefault: vi.fn(async () => ({ model: row(deploymentKind) })) } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : undefined)) } as never,
    ledger as never,
  );
  const rows = (operation: string) =>
    ledger.recordUsage.mock.calls
      .map(
        (call) =>
          call[0] as { common: { operation: string; deployment: string; tenantId: string; model?: string | null }; units: { unit: AiUsageUnit }[] },
      )
      .filter((input) => input.common.operation === operation);
  return { controller, rows };
}

describe('TASK-1188 J6 — /text-analyses rows carry the served row’s deployment', () => {
  it('/entities stamps ner.extract with the elected row’s deploymentKind', async () => {
    const h = build(AiDeploymentKind.CLOUD);
    await h.controller.extractEntities({ text: 'chest pain' } as never);
    const [event] = h.rows('ner.extract');
    expect(event.common).toMatchObject({ tenantId: 'tenant-1', model: 'org/medical-ner', deployment: AiDeploymentKind.CLOUD });
  });

  it('/diagnosis stamps nlp.classify with the elected row’s deploymentKind', async () => {
    const h = build(AiDeploymentKind.CLOUD);
    await h.controller.suggestDiagnosis({ text: 'fever and cough' } as never);
    const [event] = h.rows('nlp.classify');
    expect(event.common).toMatchObject({ tenantId: 'tenant-1', model: 'org/medical-ner', deployment: AiDeploymentKind.CLOUD });
  });

  it('a row that states no deploymentKind keeps SELF_HOSTED (the in-process weights)', async () => {
    const h = build();
    await h.controller.extractEntities({ text: 'chest pain' } as never);
    await h.controller.suggestDiagnosis({ text: 'fever and cough' } as never);
    expect(h.rows('ner.extract')[0].common.deployment).toBe(AiDeploymentKind.SELF_HOSTED);
    expect(h.rows('nlp.classify')[0].common.deployment).toBe(AiDeploymentKind.SELF_HOSTED);
  });
});
