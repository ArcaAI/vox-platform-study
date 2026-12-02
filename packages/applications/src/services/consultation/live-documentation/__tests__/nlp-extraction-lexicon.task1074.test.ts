/**
 * TASK-1074 (owner decision a) — the live NER tool corrects labels with the lexicon declared on the
 * SELECTED `nlp.ner` model row (`_metadata.labelTaxonomy.lexicon`), so "penicillin" never reaches the
 * clinician's Key Findings as a disease. The rules are config: without a lexicon nothing is relabelled.
 */
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { NlpExtractionTool } from '../live-tool-registry';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const logger = { warn: vi.fn(), log: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;

function tool(metaData: unknown, entityHygiene?: ConstructorParameters<typeof NlpExtractionTool>[0]['entityHygiene']) {
  const post = vi.fn().mockResolvedValue({
    data: {
      entities: [
        { text: 'Penicillin', entity_type: 'DISEASE_DISORDER', position: { start: 0, end: 10 } },
        { text: 'rash', entity_type: 'SIGN_SYMPTOM', position: { start: 20, end: 24 } },
        { text: 'gout', entity_type: 'DISEASE_DISORDER', position: { start: 30, end: 34 } },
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
      ...(entityHygiene ? { entityHygiene } : {}),
    }),
  };
}

const LEXICON = { labelTaxonomy: { lexicon: { MEDICATION: { terms: ['penicillin'], from: ['DISEASE_DISORDER', 'SIGN_SYMPTOM'] } } } };

describe('NlpExtractionTool — model lexicon label rules', () => {
  it('relabels a lexicon term off the wrong label, leaves the rest', async () => {
    const { tool: t } = tool(LEXICON);
    const out = await t.execute({ sourceText: 'Penicillin gives a rash; gout', tenantId: 't-1' });
    expect(out.entities.map((e) => [e.text, e.type])).toEqual([
      ['Penicillin', 'MEDICATION'],
      ['rash', 'SIGN_SYMPTOM'],
      ['gout', 'DISEASE_DISORDER'],
    ]);
  });

  it('no lexicon on the row ⇒ labels untouched', async () => {
    const { tool: t } = tool({ clinicalTaxonomy: {} });
    const out = await t.execute({ sourceText: 'x', tenantId: 't-1' });
    expect(out.entities[0].type).toBe('DISEASE_DISORDER');
  });

  it('caller-supplied hygiene rules still apply beside the row`s lexicon', async () => {
    const { tool: t } = tool(LEXICON, { labelRules: [{ terms: ['gout'], to: 'GOUT_TEST' }] });
    const out = await t.execute({ sourceText: 'x', tenantId: 't-1' });
    expect(out.entities.map((e) => e.type)).toEqual(['MEDICATION', 'SIGN_SYMPTOM', 'GOUT_TEST']);
  });

  it('the lexicon never goes to apps/nlp', async () => {
    const { tool: t, post } = tool(LEXICON);
    await t.execute({ sourceText: 'x', tenantId: 't-1' });
    expect(JSON.stringify(post.mock.calls[0][1])).not.toContain('lexicon');
  });
});
