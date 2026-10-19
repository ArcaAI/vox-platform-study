/**
 * TASK-1079 round 15 (lane K, item 4) — SAFETY: a pre-summary never says "no known allergies" over a
 * prior record that states one.
 *
 * e2e r15 (real ALaaS UI, regNo 790020): the "Before this visit" panel read "Allergies &
 * Contraindications: No known allergies documented" although the 2025-11-14 cardiology case sheet says
 * "Allergy: penicillin (rash)." The pre-summary model is told to write that line when it finds no
 * allergy in the records it is given. Code now owns the rule over the records the pre-summary was
 * generated from: a "no known allergies" claim is replaced by the recorded allergy lines (dated), and an
 * allergy the output never names is added.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { guardPreSummaryAllergies, recordedAllergies } from '../pre-summary-allergy-guard';
import { SummaryService } from '../summary.service';

const PRIOR = [
  {
    date: '2025-11-14',
    text: 'Chief Complaints: ocassional palpitations. Known hypertension, currently on amlodipine 5 mg once daily (stopped by patient in 2026). BP 138/88. Allergy: penicillin (rash). Plan: review with reports after lipid profile.',
  },
  { date: '2026-03-03', text: 'Patient reports occasional dizziness. Neurological exam within normal limits. Advised MRI Brain. MRI not done.' },
  { date: '2026-06-20', text: 'Type 2 diabetes on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg HS started.' },
];

/** The broker-r15 department pre-summary, verbatim in shape. */
const R15_PANEL =
  'Allergies & Contraindications:\nNo known allergies documented\n\nConfirmed & Provisional Diagnoses:\n* Type 2 diabetes on metformin 500 mg BD (recorded 2026-06-20)\n\nFamily History:\nNot discussed';

describe('recordedAllergies', () => {
  it('reads each allergy a record states, with its date', () => {
    expect(recordedAllergies(PRIOR)).toEqual([{ allergen: 'penicillin', text: 'Allergy: penicillin (rash)', date: '2025-11-14' }]);
  });

  it('a negated allergy is not a recorded allergy', () => {
    expect(recordedAllergies([{ text: 'No known allergies. NKDA. Denies drug allergies. Allergies: nil.' }])).toEqual([]);
  });

  it('reads "allergic to …"', () => {
    expect(recordedAllergies([{ text: 'She is allergic to sulfa drugs, with hives.' }])).toEqual([
      { allergen: 'sulfa', text: 'Allergic to sulfa drugs, with hives', date: undefined },
    ]);
  });
});

describe('guardPreSummaryAllergies', () => {
  it('replaces "No known allergies documented" with the recorded allergy (e2e r15 panel)', () => {
    const out = guardPreSummaryAllergies(R15_PANEL, PRIOR);
    expect(out).not.toMatch(/no known allerg/i);
    expect(out).toContain('Allergies & Contraindications:\nAllergy: penicillin (rash) (recorded 2025-11-14)\n');
    expect(out).toContain('* Type 2 diabetes on metformin 500 mg BD (recorded 2026-06-20)');
  });

  it('keeps the bullet the claim was written with', () => {
    const out = guardPreSummaryAllergies('- Allergies & Contraindications:\n    - No known drug allergies (NKDA).\n- Family History:', PRIOR);
    expect(out).toBe('- Allergies & Contraindications:\n    - Allergy: penicillin (rash) (recorded 2025-11-14)\n- Family History:');
  });

  it('an inline claim is replaced in place', () => {
    expect(guardPreSummaryAllergies('Allergies: none known. Diabetes on metformin.', PRIOR)).toBe(
      'Allergies: Allergy: penicillin (rash) (recorded 2025-11-14). Diabetes on metformin.',
    );
  });

  it('an output that never names the recorded allergen gets it added', () => {
    const out = guardPreSummaryAllergies('Confirmed & Provisional Diagnoses:\n* Type 2 diabetes', PRIOR);
    expect(out).toBe(
      'Confirmed & Provisional Diagnoses:\n* Type 2 diabetes\n\nRecorded allergies (prior record): Allergy: penicillin (rash) (recorded 2025-11-14)',
    );
  });

  it('leaves a summary that already states the allergy, or records none, untouched', () => {
    const stated = 'Allergies & Contraindications:\n* Penicillin (rash) (recorded 2025-11-14)';
    expect(guardPreSummaryAllergies(stated, PRIOR)).toBe(stated);
    expect(guardPreSummaryAllergies(R15_PANEL, PRIOR.slice(1))).toBe(R15_PANEL);
  });
});

// ------------------------------------------------------------------------------------------------

const CID = 'c-r15';
const TENANT = 'tenant-r15';

function buildService(summary: string) {
  const assemble = vi
    .fn()
    .mockResolvedValue({ userPrompt: 'assembled', systemPrompt: '', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' });
  const kinds: Record<string, unknown> = { previous_case_notes: { notes: PRIOR } };
  const contextItemRepository = {
    findCaseNotes: vi.fn(async () => PRIOR.map((note, index) => ({ id: `cn-${index}`, content: note.text }))),
    findTranscripts: vi.fn(async () => []),
    findLatestByKindKey: vi.fn(async (_cid: string, kindKey: string) => {
      const payload = kinds[kindKey];
      return payload === undefined ? null : { id: `ci-${kindKey}`, kindKey, content: JSON.stringify(payload), createdAt: new Date() };
    }),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    create: vi.fn(async (entity: unknown) => ({ ...(entity as object), id: 'ctx-new', createdAt: new Date(), updatedAt: new Date() })),
    encryptContentIntoEntity: vi.fn(),
  };
  const versionRepository = { create: vi.fn(async (entity: unknown) => entity), encryptFieldsIntoEntity: vi.fn() };
  const consultationRepository = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: 'dept-1',
      parentConsultationId: null,
      metadata: null,
    })),
  };
  const service = new SummaryService(
    contextItemRepository as never,
    consultationRepository as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
    { create: vi.fn() } as never,
    { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary, modelName: 'm' } }) } } as never,
    { get: vi.fn((k: string) => (k === 'TEXT_URL' ? 'http://text' : undefined)) } as never,
    { emit: vi.fn() } as never,
    { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'user-1' } : null)), set: vi.fn() } as never,
    versionRepository as never,
    { assemble } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'm' }) } as never,
  );
  return { service, contextItemRepository, versionRepository };
}

beforeEach(() => vi.clearAllMocks());

describe('generatePreSummary — the stored pre-summary carries the recorded allergy', () => {
  it('a model "No known allergies documented" over a penicillin record is stored as the recorded allergy', async () => {
    const { service, contextItemRepository, versionRepository } = buildService(R15_PANEL);
    await service.generatePreSummary(CID, {} as never);
    const stored = (contextItemRepository.create.mock.calls[0] as unknown as [{ content?: string }])[0];
    const version = (versionRepository.create.mock.calls[0] as unknown as [{ content?: string }])[0];
    for (const text of [stored.content, version.content]) {
      expect(text).not.toMatch(/no known allerg/i);
      expect(text).toContain('Allergy: penicillin (rash) (recorded 2025-11-14)');
    }
  });
});
