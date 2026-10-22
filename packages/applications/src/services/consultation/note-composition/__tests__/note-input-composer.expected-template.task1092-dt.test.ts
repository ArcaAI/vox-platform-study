/**
 * TASK-1092 lane DT — a note plan composed WITHOUT a template slug (the harness-doc lane, the loop,
 * the encounter re-finalize, harness `assemble`) plans against the consultation's OWN Document
 * template — derived from its department and visit type — never the tenant default / platform SOAP
 * shape. Round 17 (R17BB): a BREN revisit section regenerate came back with Subjective / Objective /
 * Assessment / Plan, because its plan had no slug and ArcaAI has no default template.
 *
 * A slug the caller names (the governed handoff's frozen live template) is still used as named: a
 * disagreement is surfaced by the conformance pass at persist, never masked here.
 */
import { describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { NoteInputComposerService } from '../note-input-composer.service';
import { estimateCounts } from '../text-token-count.client';

const REVISIT = [
  { key: 'patient_identifiers', title: 'Patient Identifiers' },
  { key: 'plan_of_care_current', title: 'Plan of Care – Current' },
];
const SOAP = [
  { key: 'subjective', title: 'Subjective' },
  { key: 'plan', title: 'Plan' },
];

function build(expectedSlug: string | null) {
  const segment = {
    id: 's1',
    type: ContextItemType.TRANSCRIPT_SEGMENT,
    content: 'Increase metformin to 1000 mg twice daily.',
    currentVersionNumber: 1,
    encounterSeq: 1,
    segmentSeq: 1,
    speaker: 'doctor',
    t0Ms: 1000,
    createdAt: new Date(Date.UTC(2026, 9, 22, 7, 26)),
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
    resolveForGeneration: vi.fn(async (_t: string, slug?: string) => ({
      compiled: { checklist: (slug === 'arcaai-bren-soap-revisit' ? REVISIT : SOAP).map((s) => ({ ...s, form: 'PROSE', required: false })) },
    })),
  };
  const consultationRepository = {
    findById: vi.fn(async () => ({ id: 'c1', tenantId: 't1', departmentId: 'dept-bren', metadata: { visitType: 'revisit' } })),
  };
  const expected = { forConsultation: vi.fn(async () => (expectedSlug ? { slug: expectedSlug, sections: REVISIT } : null)) };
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
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    consultationRepository as never,
    expected as never,
  );
  return { svc, documentTemplates, expected };
}

const compose = (svc: NoteInputComposerService, documentTemplateSlug?: string) =>
  svc.compose({
    tenantId: 't1',
    consultationId: 'c1',
    mode: 'final',
    model: 'gemma',
    system: 'SYSTEM',
    waitForLedgers: false,
    cache: false,
    documentTemplateSlug,
  });

describe('TASK-1092 DT — the plan follows the consultation template when no slug is named', () => {
  it('no slug → the department + visit-type template (BREN revisit), not the platform SOAP shape', async () => {
    const { svc, documentTemplates, expected } = build('arcaai-bren-soap-revisit');
    const { plan } = await compose(svc);
    expect(expected.forConsultation).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1', departmentId: 'dept-bren' }));
    expect(documentTemplates.resolveForGeneration).toHaveBeenCalledWith('t1', 'arcaai-bren-soap-revisit');
    expect(plan.headings).toEqual(REVISIT);
  });

  it('a named slug is used as named', async () => {
    const { svc, documentTemplates } = build('arcaai-bren-soap-revisit');
    const { plan } = await compose(svc, 'platform-soap');
    expect(documentTemplates.resolveForGeneration).toHaveBeenCalledWith('t1', 'platform-soap');
    expect(plan.headings).toEqual(SOAP);
  });

  it('no expected template → the previous behaviour (the tenant default)', async () => {
    const { svc, documentTemplates } = build(null);
    await compose(svc);
    expect(documentTemplates.resolveForGeneration).toHaveBeenCalledWith('t1', undefined);
  });
});
