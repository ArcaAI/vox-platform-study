/**
 * The clinical guards' domain words and thresholds are configuration: tenant → SYSTEM through the settings
 * registry, the lists as the descriptor's default, carried on the plan. Absent, nothing is read as a stop and
 * the harness's guards remove nothing.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { composeFromSnapshot, type NoteCompositionSettings, type NoteSourceSnapshot } from '../note-input-composer.service';
import { drugVocabulary, stoppedMedicationRegister } from '../medication-status';
import { notePlanV1Schema } from '../note-plan.types';
import { resolveClinicalGuards } from '../resolve-clinical-guards';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import {
  CONSULTATION_NOTE_COMPOSITION_SETTINGS,
  NOTE_CLINICAL_GUARDS_DEFAULT,
  NOTE_CLINICAL_GUARDS_KEY,
  clinicalGuardsProblem,
} from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';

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
      segments: [{ id: 's1', versionNumber: 1, segmentSeq: 1, speaker: 'Doctor', t0Ms: 0, text: 'Your sugars are good.' }],
      ledger: null,
      startedAt: '2026-11-02T03:40:00.000Z',
    },
  ],
  legacyTranscripts: [],
  preSummary: null,
  background: [{ key: 'previous_visits', label: 'Previous visits', text: '2026-07-14 · General Medicine · Dr. A · Follow-up\nSTOP Tab Glimepiride 2 mg (hypoglycaemia).' }],
  results: [],
  attachmentTranscripts: [],
  draft: null,
  consultationDay: '2026-11-02',
} as unknown as NoteSourceSnapshot;
const compose = (extra: Partial<NoteSourceSnapshot>) =>
  composeFromSnapshot({ ...snapshot, ...extra }, { mode: 'final', system: 'S', settings: SETTINGS, counter: exact, planId: 'p' });

const REGISTER_INPUT = { records: [{ date: '2026-07-14', text: 'STOP Tab Glimepiride 2 mg.' }], todayLines: [], consultationDay: '2026-11-02' };

describe('the descriptor', () => {
  it('is tenant-scoped, and the lists are its SYSTEM default', () => {
    const descriptor = CONSULTATION_NOTE_COMPOSITION_SETTINGS.find((d) => d.key === NOTE_CLINICAL_GUARDS_KEY);
    expect(descriptor).toMatchObject({ maxScope: 'tenant', tier: 'global-kv', default: NOTE_CLINICAL_GUARDS_DEFAULT });
    expect(descriptor?.globalOnly).toBeFalsy();
    expect(clinicalGuardsProblem(NOTE_CLINICAL_GUARDS_DEFAULT)).toBeUndefined();
  });

  it('takes null, and refuses a partial value', () => {
    expect(clinicalGuardsProblem(null)).toBeUndefined();
    expect(clinicalGuardsProblem({})).toMatch(/medication\.notADrugWords/);
    expect(clinicalGuardsProblem({ ...NOTE_CLINICAL_GUARDS_DEFAULT, thirdParty: { ...NOTE_CLINICAL_GUARDS_DEFAULT.thirdParty, relatives: [] } })).toMatch(/thirdParty\.relatives/);
    expect(clinicalGuardsProblem({ ...NOTE_CLINICAL_GUARDS_DEFAULT, keyChanges: { sameNameRatio: 1.5 } })).toMatch(/sameNameRatio/);
    expect(clinicalGuardsProblem({ ...NOTE_CLINICAL_GUARDS_DEFAULT, denial: { ...NOTE_CLINICAL_GUARDS_DEFAULT.denial, listMinWords: 0 } })).toMatch(/listMinWords/);
  });

  it("is the value the harness's tests read", () => {
    const fixture = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../../../../apps/harness/src/harness/eval/golden/fixtures/clinical_guards_system_default.json'), 'utf8'),
    ) as Record<string, unknown>;
    const { medication: _medication, ...wire } = NOTE_CLINICAL_GUARDS_DEFAULT;
    expect(fixture).toEqual(wire);
  });
});

describe('the register reads the configured words', () => {
  it('reads nothing with none', () => {
    expect(stoppedMedicationRegister({ ...REGISTER_INPUT, vocabulary: null })).toEqual([]);
    expect(drugVocabulary(REGISTER_INPUT.records, null).size).toBe(0);
  });

  it('reads the default', () => {
    expect(stoppedMedicationRegister({ ...REGISTER_INPUT, vocabulary: NOTE_CLINICAL_GUARDS_DEFAULT.medication }).map((entry) => entry.drug)).toEqual(['glimepiride']);
  });

  it('a stop word the tenant dropped is no stop, and one it added is', () => {
    const vocabulary = { ...NOTE_CLINICAL_GUARDS_DEFAULT.medication, stopWords: ['nirthuka'] };
    expect(stoppedMedicationRegister({ ...REGISTER_INPUT, vocabulary })).toEqual([]);
    const records = [{ date: '2026-07-14', text: 'Tab Glimepiride 2 mg nirthuka.' }];
    expect(stoppedMedicationRegister({ ...REGISTER_INPUT, records, vocabulary }).map((entry) => entry.drug)).toEqual(['glimepiride']);
  });

  it('a word the tenant says is no drug is not read as one', () => {
    const vocabulary = { ...NOTE_CLINICAL_GUARDS_DEFAULT.medication, notADrugWords: ['glimepiride'] };
    expect(drugVocabulary(REGISTER_INPUT.records, vocabulary).has('glimepiride')).toBe(false);
  });
});

describe('the plan carries them', () => {
  it('what the harness reads, not the gateway-only words', async () => {
    const plan = await compose({ clinicalGuards: NOTE_CLINICAL_GUARDS_DEFAULT });
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
    expect(plan.clinicalGuards).toEqual({
      thirdParty: NOTE_CLINICAL_GUARDS_DEFAULT.thirdParty,
      denial: NOTE_CLINICAL_GUARDS_DEFAULT.denial,
      keyChanges: NOTE_CLINICAL_GUARDS_DEFAULT.keyChanges,
    });
    expect(plan.stoppedMedications?.map((entry) => entry.drug)).toEqual(['glimepiride']);
  });

  it('absent: no field, no register', async () => {
    const plan = await compose({});
    expect(notePlanV1Schema.safeParse(plan).success).toBe(true);
    expect(plan.clinicalGuards).toBeUndefined();
    expect(plan.stoppedMedications).toBeUndefined();
  });
});

describe('resolveClinicalGuards', () => {
  const settings = (value: unknown) => ({ resolveEffective: vi.fn(async () => ({ key: NOTE_CLINICAL_GUARDS_KEY, tier: 'global-kv', value, sourceScope: 'system' })) });

  it('asks for the tenant, and the cascade answers', async () => {
    const reader = settings(NOTE_CLINICAL_GUARDS_DEFAULT);
    await expect(resolveClinicalGuards(reader as never, 't1')).resolves.toEqual(NOTE_CLINICAL_GUARDS_DEFAULT);
    expect(reader.resolveEffective).toHaveBeenCalledWith(NOTE_CLINICAL_GUARDS_KEY, { tenantId: 't1' });
  });

  it('a registry absent or failing, a null and an unusable value all read as none', async () => {
    await expect(resolveClinicalGuards(undefined, 't1')).resolves.toBeNull();
    await expect(resolveClinicalGuards(settings(null) as never, 't1')).resolves.toBeNull();
    await expect(resolveClinicalGuards(settings({ thirdParty: {} }) as never, 't1')).resolves.toBeNull();
    const failing = { resolveEffective: vi.fn(async () => Promise.reject(new Error('down'))) };
    const warn = vi.fn();
    await expect(resolveClinicalGuards(failing as never, 't1', { warn })).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});
