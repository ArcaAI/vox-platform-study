/**
 * TASK-1188 C-5 / P2-OD-5 — the `/text-analyses/*` NLP routes:
 *  - the elected `nlp.*` model passes the PLATFORM-TASK gate (engine registration and health only)
 *    before anything is sent; a refused model fails closed 503 with the reason as the code;
 *  - `apps/nlp` now answers 400 `MODEL_REQUIRED` without a model, so the gateway sends the resolved
 *    model on every call, and a blank election is refused here (503) rather than sent.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { AiInferenceController } from '../ai-inference.controller';

const election = (taskKey: string, sourceUri: string) => ({
  tenantId: 't1',
  taskKey,
  source: 'system' as const,
  model: { id: `m-${taskKey}`, slug: `slug-${taskKey}`, provider: 'built-in', taskType: 'TOKEN_CLASSIFICATION', sourceUri, bucketPrefix: null },
});

function makeController(opts: { sourceUri?: string; refuse?: 'ENGINE_NOT_REGISTERED' | 'ENGINE_UNHEALTHY' } = {}) {
  const client = { classifyTokens: vi.fn(async () => ({ entities: [] })), suggestDiagnosis: vi.fn(async () => ({ suggestions: [] })) };
  const check = vi.fn(async () => (opts.refuse ? { available: false, reason: opts.refuse } : { available: true }));
  const routingPolicies = {
    resolveDefault: vi.fn(async (_tenant: string, taskKey: string) => election(taskKey, opts.sourceUri ?? `hf/${taskKey}`)),
    openPlatformTaskGate: vi.fn(async () => ({ check })),
  };
  const controller = new AiInferenceController(client as never, routingPolicies as never);
  return { controller, client, check, routingPolicies };
}

describe('TASK-1188 C-5 — /text-analyses NLP routes pass the platform-task gate', () => {
  for (const reason of ['ENGINE_NOT_REGISTERED', 'ENGINE_UNHEALTHY'] as const) {
    it(`entities: a ${reason} election fails closed 503 with that code, and NLP is never called`, async () => {
      const { controller, client } = makeController({ refuse: reason });
      const error = await controller.extractEntities({ text: 'pt has fever' } as never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: reason, taskKey: 'nlp.ner' });
      expect(client.classifyTokens).not.toHaveBeenCalled();
    });

    it(`diagnosis: a ${reason} election fails closed 503, and NLP is never called`, async () => {
      const { controller, client } = makeController({ refuse: reason });
      const error = await controller.suggestDiagnosis({ text: 'pt has fever' } as never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toMatchObject({ code: reason });
      expect(client.suggestDiagnosis).not.toHaveBeenCalled();
    });
  }

  it('the gate is consulted for the model it elected', async () => {
    const { controller, check } = makeController();
    await controller.extractEntities({ text: 'x' } as never);
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ slug: 'slug-nlp.ner' }), null);
  });
});

describe('TASK-1188 P2-OD-5 — the resolved model is always sent', () => {
  it('entities and diagnosis always carry model_name (and diagnosis ner_model_name)', async () => {
    const { controller, client } = makeController();
    await controller.extractEntities({ text: 'x' } as never);
    await controller.suggestDiagnosis({ text: 'x' } as never);
    expect(client.classifyTokens).toHaveBeenCalledWith(expect.objectContaining({ model_name: 'hf/nlp.ner' }));
    expect(client.suggestDiagnosis).toHaveBeenCalledWith(expect.objectContaining({ model_name: 'hf/nlp.diagnosis', ner_model_name: 'hf/nlp.ner' }));
  });

  it('a blank (whitespace-only) election is refused 503 rather than sent as an empty model', async () => {
    const { controller, client } = makeController({ sourceUri: '   ' });
    await expect(controller.extractEntities({ text: 'x' } as never)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(controller.suggestDiagnosis({ text: 'x' } as never)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(client.classifyTokens).not.toHaveBeenCalled();
    expect(client.suggestDiagnosis).not.toHaveBeenCalled();
  });
});
