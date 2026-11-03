/**
 * BUG-098 — the plan's headings carry a section's BULLETS form, so the harness can ask for and
 * store bullet lines. Only BULLETS rides: PROSE and STRUCTURED change nothing, and a plan with no
 * form keeps its digest.
 */
import { describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { NoteInputComposerService } from '../note-input-composer.service';
import { notePlanV1Schema } from '../note-plan.types';
import { estimateCounts } from '../text-token-count.client';

type Entry = { key: string; title: string; form: string; instruction?: string };

function build(checklist: Entry[]) {
  const segment = {
    id: 's1',
    type: ContextItemType.TRANSCRIPT_SEGMENT,
    content: 'New bruises for two weeks.',
    currentVersionNumber: 1,
    encounterSeq: 1,
    segmentSeq: 1,
    speaker: 'patient',
    t0Ms: 1000,
    createdAt: new Date(Date.UTC(2026, 9, 30, 7, 0)),
  };
  const contextItemRepository = {
    findSegments: vi.fn(async () => [segment]),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => null),
    findAttachments: vi.fn(async () => []),
    findPreSummaries: vi.fn(async () => []),
    findByType: vi.fn(async () => []),
    findByConsultation: vi.fn(async () => [segment]),
    findLatestByKindKey: vi.fn(async () => null),
    decryptContentFromEntity: vi.fn(),
  };
  const aiModelRepository = {
    findBySlug: vi.fn(async (_t: string, slug: string) => ({
      slug,
      wireModelId: 'gemma',
      provider: 'lm-studio',
      metaData: { contextLength: 32768 },
    })),
    findPlatformDefaultsFor: vi.fn(async () => []),
    findByTaskTypeSharedRead: vi.fn(async () => []),
  };
  const documentTemplates = {
    resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: checklist.map((entry) => ({ ...entry, required: false })) } })),
  };
  return new NoteInputComposerService(
    contextItemRepository as never,
    aiModelRepository as never,
    { count: vi.fn(async (texts: readonly string[]) => ({ ...estimateCounts(texts), mode: 'exact' as const, id: 'x' })) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    documentTemplates as never,
    { getVersionsByChangeReason: vi.fn(async () => []) } as never,
  );
}

const compose = (svc: NoteInputComposerService) =>
  svc.compose({ tenantId: 't1', consultationId: 'c1', mode: 'final', model: 'gemma', system: 'SYSTEM', waitForLedgers: false, cache: false });

describe('BUG-098 — plan headings carry the BULLETS form', () => {
  it('copies BULLETS onto its heading; PROSE and STRUCTURED carry no form', async () => {
    const { plan } = await compose(
      build([
        { key: 'presenting_complaints', title: 'Presenting Complaints', form: 'BULLETS', instruction: 'Number the complaints.' },
        { key: 'history', title: 'History', form: 'PROSE' },
        { key: 'vitals', title: 'Vitals', form: 'STRUCTURED' },
      ]),
    );
    expect(plan.headings).toEqual([
      { key: 'presenting_complaints', title: 'Presenting Complaints', instruction: 'Number the complaints.', form: 'BULLETS' },
      { key: 'history', title: 'History' },
      { key: 'vitals', title: 'Vitals' },
    ]);
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('a template with no BULLETS section keeps the digest of one that declares no form', async () => {
    const prose = await compose(build([{ key: 'history', title: 'History', form: 'PROSE' }]));
    const structured = await compose(build([{ key: 'history', title: 'History', form: 'STRUCTURED' }]));
    expect(prose.plan.inputDigest).toBe(structured.plan.inputDigest);
  });

  it('changing a section to BULLETS is a different plan (its digest changes)', async () => {
    const prose = await compose(build([{ key: 'history', title: 'History', form: 'PROSE' }]));
    const bullets = await compose(build([{ key: 'history', title: 'History', form: 'BULLETS' }]));
    expect(bullets.plan.inputDigest).not.toBe(prose.plan.inputDigest);
  });
});
