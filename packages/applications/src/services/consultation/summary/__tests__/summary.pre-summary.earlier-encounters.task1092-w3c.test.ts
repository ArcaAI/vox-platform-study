/**
 * TASK-1092 wave-3 lane C (N11, e2e r18) — the encounter-2 pre-summary of run 01a16183 read "Medications
 * Prescribed (Latest Note): Metformin 500 mg BD, Atorvastatin 10 mg HS" and left out the Aspirin 75mg
 * started in ENCOUNTER 1 of the same consultation. The pre-summary's prompt carried the chained same-day
 * consultations (`parentConsultationId`) but never this consultation's OWN earlier encounters, which the
 * live prompt (`loadCarryContext`) already adds. The ENCOUNTER_RECAP of each earlier encounter now rides
 * in `sameDayPrequelSummary`, after the chained consultations.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextItemType } from '@arcaai/domains';

import { ENCOUNTER_RECAP_SCHEMA } from '../../fact-ledger/encounter-recap.renderer';
import { SummaryService } from '../summary.service';

const CID = 'c-revisit';
const TENANT = 'tenant-n11';
const DAY = new Date('2026-10-22T00:00:00.000Z');

const RECAP = JSON.stringify({
  schema: ENCOUNTER_RECAP_SCHEMA,
  sections: [
    {
      key: 'medications',
      label: 'Medications',
      lines: [{ text: 'Starting Aspirin 75mg once daily after food.' }, { text: 'Atorvastatin 10 mg at night.' }],
    },
    { key: 'sent_for', label: 'Sent for', lines: [{ text: 'ECG, troponin and HbA1c today.' }] },
  ],
});

function buildService(currentEncounterSeq: number | undefined) {
  const assemble = vi
    .fn()
    .mockResolvedValue({ userPrompt: 'assembled', systemPrompt: '', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' });
  const findEncounterArtifact = vi.fn(async (_cid: string, type: ContextItemType, seq: number) =>
    type === ContextItemType.ENCOUNTER_RECAP && seq === 1 ? { content: RECAP, createdAt: new Date('2026-10-22T02:52:00.000Z') } : null,
  );
  const contextItemRepository = {
    findCaseNotes: vi.fn(async () => [{ id: 'cn-1', content: 'Clinic record: Metformin 500 mg BD.' }]),
    findByType: vi.fn(async () => []),
    findLatestByKindKey: vi.fn(async () => null),
    findLatestPreSummaryWithDecryptedContent: vi.fn(async () => ({ entity: null, plaintext: null })),
    findEncounterArtifact,
    create: vi.fn(async (entity: unknown) => ({ ...(entity as object), id: 'ctx-new', createdAt: new Date(), updatedAt: new Date() })),
    encryptContentIntoEntity: vi.fn(),
  };
  const consultationRepository = {
    findById: vi.fn(async (id: string) => {
      if (id !== CID) throw new Error('DataNotFound');
      return {
        id: CID,
        tenantId: TENANT,
        patientId: 'patient-1',
        appointmentDate: DAY,
        doctorId: 'doctor-1',
        departmentId: 'dept-1',
        parentConsultationId: null,
        ...(currentEncounterSeq === undefined ? {} : { currentEncounterSeq }),
        metadata: null,
      };
    }),
  };
  const service = new SummaryService(
    contextItemRepository as never,
    consultationRepository as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
    { create: vi.fn() } as never,
    { axiosRef: { post: vi.fn().mockResolvedValue({ data: { summary: 'generated', modelName: 'm' } }) } } as never,
    { get: vi.fn((k: string) => (k === 'TEXT_URL' ? 'http://text' : k === 'NLP_URL' ? 'http://nlp' : undefined)) } as never,
    { emit: vi.fn() } as never,
    { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'user-1' } : null)), set: vi.fn() } as never,
    { create: vi.fn(), encryptFieldsIntoEntity: vi.fn() } as never,
    { assemble } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'lm-studio', model: 'm' }) } as never,
  );
  return { service, assemble, findEncounterArtifact };
}

const paramsOf = (assemble: ReturnType<typeof vi.fn>) => assemble.mock.calls[0][0] as Record<string, unknown>;

beforeEach(() => vi.clearAllMocks());

describe('N11 — the revisit pre-summary carries the consultation’s own earlier encounters', () => {
  it('encounter 2: encounter 1’s recap (the aspirin it started) reaches the prompt as sameDayPrequelSummary', async () => {
    const { service, assemble } = buildService(2);

    await service.generatePreSummary(CID, {} as never);

    const prequel = String(paramsOf(assemble).sameDayPrequelSummary);
    expect(prequel).toContain('### Encounter 1 of this consultation');
    expect(prequel).toContain('Starting Aspirin 75mg once daily after food.');
  });

  it('a first encounter has no earlier encounter to carry: the key is absent', async () => {
    const { service, assemble, findEncounterArtifact } = buildService(1);

    await service.generatePreSummary(CID, {} as never);

    expect(paramsOf(assemble)).not.toHaveProperty('sameDayPrequelSummary');
    expect(findEncounterArtifact).not.toHaveBeenCalled();
  });

  it('a consultation row without an encounter counter (older rows) is unchanged', async () => {
    const { service, assemble } = buildService(undefined);

    await service.generatePreSummary(CID, {} as never);

    expect(paramsOf(assemble)).not.toHaveProperty('sameDayPrequelSummary');
  });
});
