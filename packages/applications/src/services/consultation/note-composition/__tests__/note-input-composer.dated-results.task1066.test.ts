/**
 * A result whose readings were all recorded before the consultation day is history, not today's.
 *
 * Live failure (V1, encounters 2 and 3): the clinic's last vitals set (`… recorded 2025-06-20`) rode
 * in a plain `--- Results ---` block outside the history labelling, and the note stated
 * "Measured vitals: BP 110/60 …  [R1]" with no date — a 2025 clinic reading read as today's. A result
 * block whose every line is dated before the consultation day is now labelled as history, the way
 * the pre-summary and earlier-visit blocks are; its `R<n>` labels are unchanged so citations still
 * resolve.
 */
import { describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { NoteInputComposerService, composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};
const SOAP = [
  { key: 'subjective', title: 'Subjective' },
  { key: 'objective', title: 'Objective' },
];
const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'lm-studio:gemma' });

// Verbatim from the V1 prompt (fin-enc2-1.user.txt).
const CLINIC_VITALS =
  'Measured vitals: BP 110/60 mmHg · HR 74 bpm · RR 18 /min · Temp 97.8 °F · SpO2 98 % · Wt 77.5 kg · Ht 163 cm · Pain 0/10 · recorded 2025-06-20';

function snapshot(results: NoteSourceSnapshot['results'], consultationDay: string | null | undefined): NoteSourceSnapshot {
  return {
    consultationId: 'c1',
    tenantId: 't1',
    model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
    headings: SOAP,
    encounters: [
      {
        seq: 1,
        visitType: 're-visit',
        segments: [
          { id: 'seg-1', versionNumber: 1, segmentSeq: 1, speaker: 'doctor', t0Ms: 1000, text: 'Your ECG is normal and the troponin is negative' },
        ],
        ledger: null,
      },
    ],
    legacyTranscripts: [],
    preSummary: null,
    background: [],
    results,
    attachmentTranscripts: [],
    draft: null,
    ...(consultationDay !== undefined ? { consultationDay } : {}),
  };
}

async function resultsBlock(snap: NoteSourceSnapshot) {
  const plan = await composeFromSnapshot(snap, { mode: 'final', system: 'SYSTEM', settings: SETTINGS, counter: exact, planId: 'plan-1' });
  return plan.blocks.find((block) => block.role === 'results')!;
}

describe('a results block dated before the consultation day is history', () => {
  it('labels the V1 clinic vitals (recorded 2025-06-20) as history on a 2026 consultation, keeping R1', async () => {
    const block = await resultsBlock(snapshot([{ itemId: 'vitals', versionNumber: 1, text: CLINIC_VITALS, clinicVitals: true }], '2026-10-12'));
    expect(block.label).toBe('History (not this consultation) — Results');
    expect(block.content).toContain(`[R1] ${CLINIC_VITALS}`);
  });

  it('keeps the plain label when any line is undated (it may be today’s)', async () => {
    const block = await resultsBlock(
      snapshot(
        [
          { itemId: 'vitals', versionNumber: 1, text: CLINIC_VITALS, clinicVitals: true },
          { itemId: 'cn', versionNumber: 1, text: 'Case note: troponin negative.' },
        ],
        '2026-10-12',
      ),
    );
    expect(block.label).toBe('Results');
  });

  it('keeps the plain label when a reading is from the consultation day (or the day before — time-zone slack)', async () => {
    for (const day of ['2026-10-12', '2026-10-11']) {
      const block = await resultsBlock(
        snapshot([{ itemId: 'v', versionNumber: 1, text: `Measured vitals: BP 120/80 mmHg · recorded ${day}` }], '2026-10-12'),
      );
      expect(block.label).toBe('Results');
    }
  });

  it('keeps the plain label when the consultation day is unknown', async () => {
    const block = await resultsBlock(snapshot([{ itemId: 'vitals', versionNumber: 1, text: CLINIC_VITALS, clinicVitals: true }], undefined));
    expect(block.label).toBe('Results');
  });
});

describe('NoteInputComposerService — the consultation day comes from the latest encounter', () => {
  it('labels an old clinic vitals result as history', async () => {
    const segment = {
      id: 's1',
      type: ContextItemType.TRANSCRIPT_SEGMENT,
      content: 'Your ECG is normal.',
      currentVersionNumber: 1,
      encounterSeq: 2,
      segmentSeq: 1,
      speaker: 'doctor',
      t0Ms: 1000,
      createdAt: new Date(Date.UTC(2026, 9, 12, 9, 1)),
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
    const encounterRepository = {
      findByConsultation: vi.fn(async () => [
        { seq: 1, visitType: 'new-visit', startedAt: new Date(Date.UTC(2026, 9, 12, 8, 0)) },
        { seq: 2, visitType: 're-visit', startedAt: new Date(Date.UTC(2026, 9, 12, 9, 0)) },
      ]),
    };
    const documentTemplates = {
      resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: SOAP.map((s) => ({ ...s, form: 'PROSE', required: false })) } })),
    };
    const svc = new NoteInputComposerService(
      contextItemRepository as never,
      aiModelRepository as never,
      { count: vi.fn(async (texts: readonly string[]) => exact(texts)) } as never,
      undefined,
      undefined,
      encounterRepository as never,
      undefined,
      documentTemplates as never,
      { getVersionsByChangeReason: vi.fn(async () => []) } as never,
    );
    const { plan } = await svc.compose({
      tenantId: 't1',
      consultationId: 'c1',
      mode: 'final',
      model: 'gemma',
      system: 'SYSTEM',
      waitForLedgers: false,
      cache: false,
      extras: { background: [], results: [{ itemId: 'c1:vitals', versionNumber: 1, text: CLINIC_VITALS }] },
    });
    const block = plan.blocks.find((b) => b.role === 'results')!;
    expect(block.label).toBe('History (not this consultation) — Results');
    expect(block.content).toContain('[R1] Measured vitals');
  });
});
