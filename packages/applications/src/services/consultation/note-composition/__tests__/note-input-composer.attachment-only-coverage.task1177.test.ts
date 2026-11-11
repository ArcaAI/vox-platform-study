/**
 * TASK-1177 follow-up (found on the dev cluster, 2026-11-11) — an encounter whose only speech is an
 * uploaded audio file. The fact ledger builds it (its input is the segments PLUS the encounter's
 * `attachment_audio` transcripts), but the composer counted an encounter as having speech only
 * when it had live segments: it never attached that ledger and never treated the encounter as one
 * whose ledger coverage needs, so the note's coverage was `unchecked` / `ledger_unavailable` with a
 * current ledger sitting in the record (UAT consultation `01a1ca76-b544-…`).
 *
 * Now an encounter with segments OR an uploaded-audio transcript is one that needs a ledger, and its
 * ledger is attached and checked like any other.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { computeInputDigest } from '../../fact-ledger/fact-ledger.schema';
import { NoteInputComposerService } from '../note-input-composer.service';
import { estimateCounts } from '../text-token-count.client';

const HEADINGS = [
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'plan', title: 'Plan of Care' },
];
const at = (minute: number) => new Date(Date.UTC(2026, 10, 11, 5, minute));

const AUDIO = {
  id: 'audio-1',
  type: ContextItemType.TRANSCRIPT,
  content: 'Doctor: I am starting you on aspirin 75 mg once daily. Patient: No chest pain at all.',
  currentVersionNumber: 1,
  encounterSeq: 1,
  metaData: { origin: 'attachment_audio', encounterSeq: 1 },
  createdAt: at(10),
};
const DIGEST = computeInputDigest([], [{ id: AUDIO.id, versionNumber: 1 }]);
const LEDGER_ITEM = {
  id: 'ledger-1',
  type: ContextItemType.FACT_LEDGER,
  currentVersionNumber: 1,
  encounterSeq: 1,
  createdAt: at(12),
  content: JSON.stringify({
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c1',
    encounterSeq: 1,
    inputDigest: DIGEST,
    sources: [],
    attachmentSources: [{ itemId: AUDIO.id, versionNumber: 1, label: 'A1' }],
    agent: { slug: 'fact-ledger-extraction', version: 1 },
    model: 'gemma',
    createdAt: '2026-11-11T05:12:00.000Z',
    facts: [
      {
        factId: 'E1-F1',
        key: 'medication:aspirin',
        kind: 'medication',
        statement: 'Aspirin 75 mg once daily.',
        critical: true,
        numbers: [{ value: '75', unit: 'mg' }],
        aliases: [],
        citations: [AUDIO.id],
      },
    ],
    stats: { segmentCount: 0, attachmentCount: 1, factCount: 1, criticalCount: 1, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  }),
};

let now = 0;
afterEach(() => vi.restoreAllMocks());

class ClockedComposer extends NoteInputComposerService {
  protected override sleep(ms: number): Promise<void> {
    now += ms;
    return Promise.resolve();
  }
}

function composer(options: { ledger: boolean }) {
  now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const contextItemRepository = {
    findSegments: vi.fn(async () => []),
    findTranscripts: vi.fn(async () => [AUDIO]),
    findEncounterArtifact: vi.fn(async (_cid: string, type: string) => (type === ContextItemType.FACT_LEDGER && options.ledger ? LEDGER_ITEM : null)),
    findAttachments: vi.fn(async () => []),
    findPreSummaries: vi.fn(async () => []),
    findByType: vi.fn(async () => []),
    findByConsultation: vi.fn(async () => [AUDIO]),
    findLatestByKindKey: vi.fn(async () => null),
    decryptContentFromEntity: vi.fn(),
  };
  const aiModelRepository = {
    findBySlug: vi.fn(async (_t: string, slug: string) => ({ slug, wireModelId: 'gemma', provider: 'lm-studio', metaData: { contextLength: 32768 } })),
    findPlatformDefaultsFor: vi.fn(async () => []),
    findByTaskTypeSharedRead: vi.fn(async () => []),
  };
  const documentTemplates = {
    resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: HEADINGS.map((s) => ({ ...s, form: 'PROSE', required: false })) } })),
  };
  const encounterRepository = { findByConsultation: vi.fn(async () => [{ seq: 1, visitType: 'new-visit', startedAt: at(10) }]) };
  const svc = new ClockedComposer(
    contextItemRepository as never,
    aiModelRepository as never,
    { count: vi.fn(async (texts: readonly string[]) => ({ ...estimateCounts(texts), mode: 'exact' as const, id: 'lm-studio:gemma' })) } as never,
    undefined,
    undefined,
    encounterRepository as never,
    undefined,
    documentTemplates as never,
    { getVersionsByChangeReason: vi.fn(async () => []) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { isLive: vi.fn(async () => false), retryIfFailed: vi.fn(async () => false), failedOnOutput: vi.fn(async () => false) } as never,
  );
  return { svc, contextItemRepository };
}

const composeFinal = (svc: NoteInputComposerService) =>
  svc.compose({ tenantId: 't1', consultationId: 'c1', mode: 'final', model: 'gemma', system: 'SYSTEM', waitForLedgers: true, cache: false });

describe('TASK-1177 follow-up — an encounter heard only through an uploaded audio file', () => {
  it('its current ledger is attached and its critical facts are checked', async () => {
    const { svc } = composer({ ledger: true });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).not.toBeNull();
    expect(plan.coverage.criticalFacts!.map((fact) => fact.key)).toEqual(['medication:aspirin']);
    expect(plan.coverage.criticalFacts![0]!.citations).toEqual(['A1']);
  });

  it('no ledger for it yet: still unchecked (the wait applies to it like to a recorded encounter)', async () => {
    const { svc, contextItemRepository } = composer({ ledger: false });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
    expect(contextItemRepository.findEncounterArtifact).toHaveBeenCalledWith('c1', ContextItemType.FACT_LEDGER, 1);
    expect(now).toBeGreaterThan(0);
  });
});
