/**
 * TASK-1092 W4-B (N11, round 19) — the revisit pre-summary omitted the aspirin encounter 1 started.
 *
 * (1) The INPUT check: a ledger that states the aspirin renders into the encounter's recap, and the
 *     recap reaches the earlier-encounters block the pre-summary prompt carries.
 * (2) The deterministic half: a started medicine the pre-summary never names is added under its
 *     "Medications Prescribed" heading, marked as from that encounter.
 * (3) Both pre-summary paths apply it: `SummaryService.generatePreSummary` (live / sync) and the
 *     BullMQ `PreSummaryProcessor` (`summary/pre-summary/async`, which also never carried the earlier
 *     encounters at all).
 */
import { describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { ENCOUNTER_RECAP_SCHEMA, renderEncounterRecap } from '../../fact-ledger/encounter-recap.renderer';
import { FACT_LEDGER_SCHEMA, type FactLedgerV1, type LedgerFact } from '../../fact-ledger/fact-ledger.schema';
import { resolveEarlierEncounters } from '../../harness/same-day-prequel';
import { SummaryService } from '../summary.service';
import { PreSummaryProcessor } from '../../jobs/processors/pre-summary.processor';
import { guardPreSummaryStartedMedications, resolveStartedMedications, startedMedicationsInRecap } from '../pre-summary-started-medications';

let n = 0;
function fact(kind: LedgerFact['kind'], key: string, statement: string, extra: Partial<LedgerFact> = {}): LedgerFact {
  n += 1;
  return { factId: `E1-F${n}`, key, kind, statement, critical: false, numbers: [], aliases: [], citations: ['s1'], ...extra };
}
function ledger(facts: LedgerFact[]): FactLedgerV1 {
  return {
    schema: FACT_LEDGER_SCHEMA,
    consultationId: 'c',
    encounterSeq: 1,
    inputDigest: 'd',
    sources: [{ segmentId: 's1', versionNumber: 1, label: 'S1' }],
    attachmentSources: [],
    facts,
  } as FactLedgerV1;
}

const E1_LEDGER = ledger([
  fact('medication', 'medication:metformin', 'Takes metformin 500 mg twice daily.'),
  fact('medication', 'medication:aspirin', 'Starting aspirin 75 mg once daily after food.'),
  fact('allergy', 'allergy:penicillin', 'Allergic to penicillin, rash.'),
]);
const RECAP = JSON.stringify(renderEncounterRecap(E1_LEDGER));

describe('N11 input check — the recap carries the aspirin encounter 1 started', () => {
  it('the rendered recap holds it under Medicines, and the earlier-encounters block of the prompt prints it', async () => {
    const recap = JSON.parse(RECAP) as { schema: string; sections: Array<{ key: string; lines: Array<{ text: string }> }> };
    expect(recap.schema).toBe(ENCOUNTER_RECAP_SCHEMA);
    expect(recap.sections.find((s) => s.key === 'medicines')!.lines.map((l) => l.text)).toContain('Starting aspirin 75 mg once daily after food.');

    const reader = {
      findEncounterArtifact: vi.fn(async (_c: string, _t: unknown, seq: number) =>
        seq === 1 ? { content: RECAP, createdAt: new Date('2026-10-22T02:52:00Z') } : null,
      ),
    };
    const block = await resolveEarlierEncounters(reader as never, { id: 'c', currentEncounterSeq: 2 });
    expect(block).toContain('### Encounter 1 of this consultation');
    expect(block).toContain('Medicines:');
    expect(block).toContain('- Starting aspirin 75 mg once daily after food.');
  });
});

describe('startedMedicationsInRecap', () => {
  it('reads the started medicine, not a continued one and not an allergy', () => {
    expect(startedMedicationsInRecap(1, RECAP)).toEqual([{ seq: 1, drug: 'aspirin', text: 'Starting aspirin 75 mg once daily after food' }]);
  });

  it('reads a started, dosed line filed under Sent for / Still open; an undosed one there is not a medicine', () => {
    const recap = JSON.stringify({
      schema: ENCOUNTER_RECAP_SCHEMA,
      sections: [
        { key: 'sent_for', label: 'Sent for', lines: [{ text: 'ECG and troponin ordered.' }, { text: 'Start ramipril 2.5 mg at night.' }] },
        { key: 'still_open', label: 'Still open', lines: [{ text: 'Start physiotherapy next week.' }] },
      ],
    });
    expect(startedMedicationsInRecap(2, recap).map((e) => e.drug)).toEqual(['ramipril']);
  });

  it('a stopped medicine is not a started one; unreadable or foreign content reads as none', () => {
    const recap = JSON.stringify({
      schema: ENCOUNTER_RECAP_SCHEMA,
      sections: [{ key: 'medicines', label: 'Medicines', lines: [{ text: 'Stopped started-on-the-ward diclofenac 50 mg.' }] }],
    });
    expect(startedMedicationsInRecap(1, recap)).toEqual([]);
    expect(startedMedicationsInRecap(1, 'not json')).toEqual([]);
    expect(startedMedicationsInRecap(1, JSON.stringify({ schema: 'other', sections: [] }))).toEqual([]);
    expect(startedMedicationsInRecap(1, null)).toEqual([]);
  });
});

describe('resolveStartedMedications', () => {
  const reader = (bySeq: Record<number, string>) => ({
    findEncounterArtifact: vi.fn(async (_c: string, _t: unknown, seq: number) => (bySeq[seq] ? { content: bySeq[seq] } : null)),
  });

  it('reads every earlier encounter, oldest first, once per drug', async () => {
    const e2 = JSON.stringify(
      renderEncounterRecap(
        ledger([
          fact('medication', 'medication:amlodipine', 'Starting amlodipine 5 mg daily.'),
          fact('medication', 'medication:aspirin', 'Aspirin started 75 mg.'),
        ]),
      ),
    );
    const r = reader({ 1: RECAP, 2: e2 });
    const started = await resolveStartedMedications(r as never, { id: 'c', currentEncounterSeq: 3 });
    expect(started.map((e) => [e.seq, e.drug])).toEqual([
      [1, 'aspirin'],
      [2, 'amlodipine'],
    ]);
  });

  it('a first encounter, no reader, or a throwing reader: none', async () => {
    expect(await resolveStartedMedications(reader({ 1: RECAP }) as never, { id: 'c', currentEncounterSeq: 1 })).toEqual([]);
    expect(await resolveStartedMedications(null, { id: 'c', currentEncounterSeq: 2 })).toEqual([]);
    const boom = { findEncounterArtifact: vi.fn(async () => Promise.reject(new Error('db'))) };
    expect(await resolveStartedMedications(boom as never, { id: 'c', currentEncounterSeq: 2 })).toEqual([]);
  });
});

describe('guardPreSummaryStartedMedications', () => {
  const started = [{ seq: 1, drug: 'aspirin', text: 'Starting aspirin 75 mg once daily after food' }];

  it('adds the missing medicine under the Medications Prescribed heading, marked as from Encounter 1', () => {
    const out = guardPreSummaryStartedMedications(
      'Chief Complaint:\n- Chest pain\n\n- Medications Prescribed (Latest Note):\n  - Metformin 500 mg BD\n  - Atorvastatin 10 mg HS\n\nPlan:\n- Review',
      started,
    );
    expect(out).toBe(
      'Chief Complaint:\n- Chest pain\n\n- Medications Prescribed (Latest Note):\n- Starting aspirin 75 mg once daily after food (from Encounter 1)\n  - Metformin 500 mg BD\n  - Atorvastatin 10 mg HS\n\nPlan:\n- Review',
    );
  });

  it('a markdown or bold heading is found too', () => {
    expect(guardPreSummaryStartedMedications('## Medications Prescribed\nMetformin', started)).toContain(
      '## Medications Prescribed\n- Starting aspirin 75 mg once daily after food (from Encounter 1)\nMetformin',
    );
    expect(guardPreSummaryStartedMedications('**Medications Prescribed:**\nMetformin', started)).toContain(
      '**Medications Prescribed:**\n- Starting aspirin',
    );
  });

  it('no such heading: a final block carries it', () => {
    expect(guardPreSummaryStartedMedications('Chief Complaint:\n- Chest pain\n', started)).toBe(
      'Chief Complaint:\n- Chest pain\n\nMedications Prescribed (earlier encounters of this visit):\n- Starting aspirin 75 mg once daily after food (from Encounter 1)',
    );
  });

  it('a pre-summary that names the drug is returned unchanged, and so is one with nothing started', () => {
    const named = '- Medications Prescribed:\n  - Aspirin 75 mg daily (started yesterday)';
    expect(guardPreSummaryStartedMedications(named, started)).toBe(named);
    expect(guardPreSummaryStartedMedications('anything', [])).toBe('anything');
  });
});

describe('both pre-summary paths apply it (N11)', () => {
  const SUMMARY = 'Chief Complaint:\n- Palpitations\n\n- Medications Prescribed (Latest Note):\n  - Metformin 500 mg BD\n';

  it('SummaryService.generatePreSummary: encounter 2’s stored pre-summary carries the aspirin', async () => {
    const created = vi.fn(async (entity: unknown) => ({ ...(entity as object), id: 'ctx-new', createdAt: new Date(), updatedAt: new Date() }));
    const contextItemRepository = {
      findCaseNotes: vi.fn(async () => [{ id: 'cn-1', content: 'Clinic record: Metformin 500 mg BD.' }]),
      findByType: vi.fn(async () => []),
      findLatestByKindKey: vi.fn(async () => null),
      findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
      findEncounterArtifact: vi.fn(async (_c: string, type: ContextItemType, seq: number) =>
        type === ContextItemType.ENCOUNTER_RECAP && seq === 1 ? { content: RECAP, createdAt: new Date('2026-10-22T02:52:00Z') } : null,
      ),
      create: created,
      encryptContentIntoEntity: vi.fn(),
    };
    const consultationRepository = {
      findById: vi.fn(async () => ({
        id: 'c-revisit',
        tenantId: 'tenant-n11',
        patientId: 'p',
        appointmentDate: new Date('2026-10-22T00:00:00Z'),
        doctorId: 'd',
        departmentId: 'dept',
        parentConsultationId: null,
        currentEncounterSeq: 2,
        metadata: null,
      })),
    };
    const service = new SummaryService(
      contextItemRepository as never,
      consultationRepository as never,
      { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
      { create: vi.fn() } as never,
      { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: SUMMARY, modelName: 'm' } }) } } as never,
      { get: vi.fn((k: string) => (k === 'TEXT_URL' ? 'http://text' : k === 'NLP_URL' ? 'http://nlp' : undefined)) } as never,
      { emit: vi.fn() } as never,
      { get: vi.fn((k: string) => (k === 'tenantId' ? 'tenant-n11' : k === 'user' ? { id: 'user-1' } : null)), set: vi.fn() } as never,
      { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
      {
        assemble: vi.fn().mockResolvedValue({ userPrompt: 'a', systemPrompt: '', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' }),
      } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'm' }) } as never,
    );

    await service.generatePreSummary('c-revisit', {} as never);

    const stored = (created.mock.calls[0]![0] as { content: string }).content;
    expect(stored).toContain('- Starting aspirin 75 mg once daily after food (from Encounter 1)');
    expect(stored).toContain('Metformin 500 mg BD');
  });

  it('PreSummaryProcessor (the async route): the earlier encounters reach the prompt AND the aspirin is added', async () => {
    const create = vi
      .fn()
      .mockImplementation(async (entity: { content?: string }) => ({
        id: 'ctx-1',
        consultationId: 'c-revisit',
        guardrailStatus: 'CLEAN',
        content: entity.content,
      }));
    const contextItemRepository = {
      findByConsultation: vi.fn().mockResolvedValue([{ id: 'note-1', content: 'Clinic record: Metformin 500 mg BD.', currentVersionNumber: 1 }]),
      findById: vi.fn(),
      findLatestByKindKey: vi.fn(async () => null),
      findEncounterArtifact: vi.fn(async (_c: string, type: ContextItemType, seq: number) =>
        type === ContextItemType.ENCOUNTER_RECAP && seq === 1 ? { content: RECAP, createdAt: new Date('2026-10-22T02:52:00Z') } : null,
      ),
      create,
      setGuardrailStatus: vi.fn().mockResolvedValue(undefined),
      encryptContentIntoEntity: vi.fn(),
    };
    const assemble = vi
      .fn()
      .mockResolvedValue({ userPrompt: 'a', systemPrompt: 's', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' });
    const processor = new PreSummaryProcessor(
      { notifyProgress: vi.fn(), notifyComplete: vi.fn(), notifyFailed: vi.fn() } as never,
      contextItemRepository as never,
      {
        findById: vi.fn().mockResolvedValue({
          id: 'c-revisit',
          tenantId: 'tenant-n11',
          departmentId: null,
          parentConsultationId: null,
          doctorId: 'd-1',
          currentEncounterSeq: 2,
          appointmentDate: new Date('2026-10-22T00:00:00Z'),
        }),
      } as never,
      { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: SUMMARY } }) } } as never,
      { get: vi.fn(() => 'http://text.test') } as never,
      { resolve: vi.fn().mockResolvedValue({ resolvedFrom: 'tenant', template: 'Pre-Summary', promptId: 'p1' }) } as never,
      { assemble } as never,
      {
        recordJobStart: vi.fn(() => () => 1),
        recordWaitingDuration: vi.fn(),
        recordJobComplete: vi.fn(),
        recordJobFailed: vi.fn(),
        recordTextCallDuration: vi.fn(),
      } as never,
      { run: vi.fn(async (fn: () => Promise<unknown>) => fn()), set: vi.fn(), get: vi.fn() } as never,
    );

    await processor.process({
      id: 'bull-1',
      timestamp: Date.now(),
      data: { jobId: 'job-1', consultationId: 'c-revisit', tenantId: 'tenant-n11', userId: 'user-1', request: {} },
    } as never);

    const params = assemble.mock.calls[0]![0] as Record<string, unknown>;
    expect(String(params.sameDayPrequelSummary)).toContain('- Starting aspirin 75 mg once daily after food.');
    expect((create.mock.calls[0]![0] as { content: string }).content).toContain('- Starting aspirin 75 mg once daily after food (from Encounter 1)');
  });
});
