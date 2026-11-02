/**
 * TASK-1124 AC-8 — the side vocabulary is configuration: tenant → SYSTEM through the settings registry,
 * default none, carried on the plan to the harness. No row means no key on the plan and no check.
 */
import { describe, expect, it, vi } from 'vitest';
import { composeFromSnapshot, NoteInputComposerService, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { coverageResultV1Schema, notePlanV1Schema } from '../note-plan.types';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import {
  CONSULTATION_NOTE_COMPOSITION_SETTINGS,
  NOTE_LATERALITY_FLAGS_KEY,
  lateralityVocabularyProblem,
} from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';

const VOCABULARY = { leftTerms: ['left'], rightTerms: ['right'], bodyPartTerms: ['knee'], maxGapTokens: 1 };

const SETTINGS: NoteCompositionSettings = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
};
const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'lm-studio:gemma' });
const snapshot = {
  consultationId: 'c1',
  tenantId: 't1',
  model: { slug: 'gemma', wireModelId: 'gemma', provider: 'lm-studio', contextWindow: 32768 },
  headings: [{ key: 'plan', title: 'Plan of Care' }],
  encounters: [
    {
      seq: 1,
      visitType: 'new-visit',
      segments: [{ id: 's1', versionNumber: 1, segmentSeq: 1, speaker: 'Doctor', t0Ms: 0, text: 'Right knee pain.' }],
      ledger: null,
      startedAt: '2026-11-02T03:40:00.000Z',
    },
  ],
  legacyTranscripts: [],
  preSummary: null,
  background: [],
  results: [],
  attachmentTranscripts: [],
  draft: null,
} as unknown as NoteSourceSnapshot;
const compose = (extra: object) =>
  composeFromSnapshot(snapshot, { mode: 'final', system: 'S', settings: SETTINGS, counter: exact, planId: 'p', ...extra });

describe('TASK-1124 — the descriptor', () => {
  it('is tenant-scoped, off by default, and platform-declared', () => {
    const descriptor = CONSULTATION_NOTE_COMPOSITION_SETTINGS.find((d) => d.key === NOTE_LATERALITY_FLAGS_KEY);
    expect(descriptor).toMatchObject({ maxScope: 'tenant', tier: 'global-kv', default: null });
    expect(descriptor?.globalOnly).toBeFalsy();
  });

  it('accepts a whole vocabulary or nothing, and refuses a partial one', () => {
    expect(lateralityVocabularyProblem(VOCABULARY)).toBeUndefined();
    expect(lateralityVocabularyProblem(null)).toBeUndefined();
    for (const bad of [
      {},
      { ...VOCABULARY, leftTerms: [] },
      { ...VOCABULARY, rightTerms: [1] },
      { ...VOCABULARY, maxGapTokens: -1 },
      { ...VOCABULARY, maxGapTokens: 99 },
      'left',
      [],
    ]) {
      expect(lateralityVocabularyProblem(bad)).toEqual(expect.any(String));
    }
  });
});

describe('TASK-1124 — the plan', () => {
  it('carries the vocabulary when a row set one, and parses', async () => {
    const plan = await compose({ lateralityVocabulary: VOCABULARY });
    expect(plan.lateralityVocabulary).toEqual(VOCABULARY);
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
  });

  it('has no key with no row, and the input digest ignores it', async () => {
    const off = await compose({});
    expect(off).not.toHaveProperty('lateralityVocabulary');
    expect((await compose({ lateralityVocabulary: VOCABULARY })).inputDigest).toBe(off.inputDigest);
  });
});

describe('TASK-1124 — resolution', () => {
  const resolved = async (value: unknown) => {
    const service = Object.create(NoteInputComposerService.prototype) as Record<string, unknown>;
    service.effectiveSettings = {
      resolveEffective: vi.fn(async (key: string) => ({ value: key === NOTE_LATERALITY_FLAGS_KEY ? value : undefined })),
    };
    service.logger = { warn: vi.fn() };
    return (
      (await (service.resolveSettings as (t: string) => Promise<{ lateralityVocabulary: unknown }>).call(service, 't1')) as {
        lateralityVocabulary: unknown;
      }
    ).lateralityVocabulary;
  };

  it('reads the row for the job tenant, and treats none or a malformed one as off', async () => {
    expect(await resolved(VOCABULARY)).toEqual(VOCABULARY);
    expect(await resolved(null)).toBeNull();
    expect(await resolved({ leftTerms: ['left'] })).toBeNull();
  });
});

describe('TASK-1124 — the stored coverage report', () => {
  const base = {
    schema: 'hope.note_coverage.v1',
    status: 'complete',
    repairPasses: 0,
    criticalFacts: { total: 0, present: 0, missing: [] },
    numbers: { total: 0, matched: 0, unsupported: 0 },
    citations: { total: 0, resolved: 0, unresolved: [] },
    gaps: [],
  };

  it('accepts a report with and without laterality flags', () => {
    expect(coverageResultV1Schema.safeParse(base).success).toBe(true);
    const flag = {
      kind: 'laterality_conflict',
      reason: 'cited_segments_say_right',
      start: 0,
      end: 9,
      text: 'left knee',
      bodyPart: 'knee',
      labels: ['S2'],
    };
    expect(coverageResultV1Schema.safeParse({ ...base, lateralityFlags: [flag] }).success).toBe(true);
  });
});
