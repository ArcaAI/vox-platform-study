/**
 * TASK-1075 — the live NER tool applies the selected row's stoplist / precedence (config) and the
 * one-label-per-text collapse; none of it is sent to apps/nlp.
 */
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { NlpExtractionTool } from '../live-tool-registry';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const logger = { warn: vi.fn(), log: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;

function tool(metaData: unknown) {
  const post = vi.fn().mockResolvedValue({
    data: {
      entities: [
        { text: 'blood', entity_type: 'DISEASE_DISORDER', position: { start: 0, end: 5 } },
        { text: 'rash', entity_type: 'DISEASE_DISORDER', position: { start: 10, end: 14 } },
        { text: 'rash', entity_type: 'SIGN_SYMPTOM', position: { start: 10, end: 14 } },
        { text: 'chest', entity_type: 'SIGN_SYMPTOM', position: { start: 20, end: 25 } },
        { text: 'chest tightness', entity_type: 'SIGN_SYMPTOM', position: { start: 20, end: 35 } },
      ],
    },
  });
  return {
    post,
    tool: new NlpExtractionTool({
      httpService: { axiosRef: { post } } as never,
      nlpServiceUrl: 'http://nlp.test:8864',
      logger,
      routingPolicies: { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model: { sourceUri: 'blaze999/Medical-NER', metaData } }) } as never,
      cls: { run: vi.fn((callback: () => unknown) => callback()), set: vi.fn(), get: vi.fn() } as never,
    }),
  };
}

const META = { labelTaxonomy: { stoplist: ['blood'], labelPrecedence: ['SIGN_SYMPTOM', 'DISEASE_DISORDER'] } };

describe('NlpExtractionTool — row hygiene config', () => {
  it('drops stoplisted tokens, keeps one label per text by precedence, collapses fragments', async () => {
    const { tool: t } = tool(META);
    const out = await t.execute({ sourceText: 'x', tenantId: 't-1' });
    expect(out.entities.map((e) => [e.text, e.type])).toEqual([
      ['rash', 'SIGN_SYMPTOM'],
      ['chest tightness', 'SIGN_SYMPTOM'],
    ]);
  });

  it('the hygiene config never goes to apps/nlp', async () => {
    const { tool: t, post } = tool(META);
    await t.execute({ sourceText: 'x', tenantId: 't-1' });
    const body = JSON.stringify(post.mock.calls[0][1]);
    expect(body).not.toContain('stoplist');
    expect(body).not.toContain('labelPrecedence');
  });
});
