/**
 * TASK-1107 F2 — the plan's headings carry each section's Document-template instruction, so the
 * harness can state it in that section's schema description (`executor.section_response_format`).
 *
 * The finalize schema used to give every section one generic description, while the template the
 * consultation resolves carries a per-section instruction (the Plan of Care one lists its groups).
 * A section with no instruction carries none (backward compatible), and a template change that
 * only rewords an instruction is a different plan.
 */
import { describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { NoteInputComposerService } from '../note-input-composer.service';
import { notePlanV1Schema } from '../note-plan.types';
import { estimateCounts } from '../text-token-count.client';

const PLAN_OF_CARE =
  "- SOURCE: today's transcript only.\n* Treatment Orders*\n- Medications prescribed with: Name, Dosage, Route, Duration\n* Follow-up Arrangements*\n- Next review interval.";

type Entry = { key: string; title: string; instruction?: string };

function build(checklist: Entry[]) {
  const segment = {
    id: 's1',
    type: ContextItemType.TRANSCRIPT_SEGMENT,
    content: 'Start amlodipine 5 mg once daily. Review in four weeks.',
    currentVersionNumber: 1,
    encounterSeq: 1,
    segmentSeq: 1,
    speaker: 'doctor',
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
    resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: checklist.map((entry) => ({ ...entry, form: 'PROSE', required: false })) } })),
  };
  const svc = new NoteInputComposerService(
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
  return svc;
}

const compose = (svc: NoteInputComposerService) =>
  svc.compose({ tenantId: 't1', consultationId: 'c1', mode: 'final', model: 'gemma', system: 'SYSTEM', waitForLedgers: false, cache: false });

describe('TASK-1107 F2 — plan headings carry the template section instruction', () => {
  it('copies each section instruction (trimmed) onto its plan heading; a section without one carries none', async () => {
    const { plan } = await compose(
      build([
        { key: 'presenting_complaints', title: 'Presenting Complaints', instruction: "  Today's transcript only.  " },
        { key: 'drug_history', title: 'Drug History', instruction: '   ' },
        { key: 'plan_of_care', title: 'Plan of Care', instruction: PLAN_OF_CARE },
        { key: 'reports', title: 'Reports' },
      ]),
    );
    expect(plan.headings).toEqual([
      { key: 'presenting_complaints', title: 'Presenting Complaints', instruction: "Today's transcript only." },
      { key: 'drug_history', title: 'Drug History' },
      { key: 'plan_of_care', title: 'Plan of Care', instruction: PLAN_OF_CARE },
      { key: 'reports', title: 'Reports' },
    ]);
    // The wire contract accepts it (strict).
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('a template with no instruction at all keeps the plan digest it had before', async () => {
    const bare = await compose(build([{ key: 'plan_of_care', title: 'Plan of Care' }]));
    const blank = await compose(build([{ key: 'plan_of_care', title: 'Plan of Care', instruction: ' ' }]));
    expect(blank.plan.inputDigest).toBe(bare.plan.inputDigest);
  });

  it('rewording a section instruction is a different plan (its digest changes)', async () => {
    const before = await compose(build([{ key: 'plan_of_care', title: 'Plan of Care', instruction: 'Orders only.' }]));
    const after = await compose(build([{ key: 'plan_of_care', title: 'Plan of Care', instruction: PLAN_OF_CARE }]));
    const bare = await compose(build([{ key: 'plan_of_care', title: 'Plan of Care' }]));
    expect(after.plan.inputDigest).not.toBe(before.plan.inputDigest);
    expect(before.plan.inputDigest).not.toBe(bare.plan.inputDigest);
  });
});
