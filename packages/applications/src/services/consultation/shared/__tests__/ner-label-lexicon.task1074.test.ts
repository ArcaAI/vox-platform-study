/**
 * TASK-1074 (owner decision a) — NER label-correction rules are CONFIG on the selected model's
 * label taxonomy (`AiModel._metadata.labelTaxonomy.lexicon`), resolved by the same SYSTEM-pinned
 * `nlp.ner` read that selects the model. An absent / malformed lexicon is NO rules, never a default.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Logger } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { NLP_NER_TASK_KEY, readNerLabelRules, resolveNerModelSelection } from '../resolveNerModelSelection';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

function cls() {
  const store = new Map<string, unknown>();
  return {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
}

function serviceReturning(metadata: unknown) {
  return {
    openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({
      tenantId: SYSTEM_TENANT_ID,
      taskKey: NLP_NER_TASK_KEY,
      model: { sourceUri: 'blaze999/Medical-NER', slug: 'medical-ner', metaData: metadata },
    }),
  };
}

const LEXICON = { MEDICATION: { terms: ['penicillin', 'Amoxicillin'], from: ['DISEASE_DISORDER'] } };

describe('readNerLabelRules', () => {
  it('turns each lexicon label into a LabelRule targeting that label', () => {
    expect(readNerLabelRules({ labelTaxonomy: { lexicon: LEXICON } })).toEqual([
      { terms: ['penicillin', 'Amoxicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' },
    ]);
  });

  it('a rule without `from` applies to any label', () => {
    expect(readNerLabelRules({ labelTaxonomy: { lexicon: { MEDICATION: { terms: ['penicillin'] } } } })).toEqual([
      { terms: ['penicillin'], to: 'MEDICATION' },
    ]);
  });

  it.each([
    ['no metadata', undefined],
    ['no taxonomy', {}],
    ['no lexicon', { labelTaxonomy: { labels: ['x'] } }],
    ['array lexicon', { labelTaxonomy: { lexicon: [] } }],
  ])('%s ⇒ no rules', (_name, metadata) => {
    expect(readNerLabelRules(metadata)).toEqual([]);
  });

  it('drops a malformed entry, keeps the well-formed ones', () => {
    expect(
      readNerLabelRules({
        labelTaxonomy: { lexicon: { BAD: { terms: 'penicillin' }, EMPTY: { terms: [] }, MEDICATION: { terms: ['penicillin', 7, ''] } } },
      }),
    ).toEqual([{ terms: ['penicillin'], to: 'MEDICATION' }]);
  });
});

describe('resolveNerModelSelection', () => {
  let logger: Logger;
  beforeEach(() => {
    logger = new Logger('test');
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  it('returns the injection AND the selected row`s label rules from ONE read', async () => {
    const routing = serviceReturning({ labelTaxonomy: { lexicon: LEXICON } });
    const result = await resolveNerModelSelection(routing as never, cls() as never, logger);
    expect(result.injection.model_name).toBe('blaze999/Medical-NER');
    expect(result.labelRules).toEqual([{ terms: ['penicillin', 'Amoxicillin'], from: ['DISEASE_DISORDER'], to: 'MEDICATION' }]);
    expect(routing.resolveDefault).toHaveBeenCalledTimes(1);
  });

  it('never puts the lexicon on the NLP wire body', async () => {
    const result = await resolveNerModelSelection(serviceReturning({ labelTaxonomy: { lexicon: LEXICON } }) as never, cls() as never, logger);
    expect(JSON.stringify(result.injection)).not.toContain('penicillin');
  });
});
