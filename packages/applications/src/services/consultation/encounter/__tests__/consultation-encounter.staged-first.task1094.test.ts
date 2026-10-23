/**
 * TASK-1094 round 2 (owner OD-4, final) — opening the screen creates NO encounter, in any case: a
 * brand-new consultation (first visit, or the new chained consultation of a post-sign revisit)
 * is written with its encounter 1 STAGED (`metadata.pendingEncounter`, seq = the consultation's
 * `currentEncounterSeq`) and no `ConsultationEncounter` row. The first recording start begins it
 * (`startStagedEncounter`). Pinned here:
 *  1. `createConsultation` writes the consultation only, with the first encounter staged;
 *  2. `startStagedEncounter` on a staged FIRST encounter writes its row (seq 1, the staged ref and
 *     visit type) and clears the marker in the same versioned write — nothing is ended or bumped;
 *  3. on a staged NEXT encounter it appends (ends the current one, bumps the seq);
 *  4. no marker → nothing;
 *  5. `matchExternalRef` also matches a consultation whose staged first encounter carries the ref
 *     (the consultation's own `externalRef` column), so a re-open of the same event is idempotent
 *     and the same ref on another patient is still a conflict.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { ConsultationEncounterService } from '../consultation-encounter.service';

const NOW = new Date('2026-10-23T09:30:00Z');

function consultation(overrides: Record<string, unknown> = {}): ConsultationEntity {
  return new ConsultationEntity({
    id: 'c-1',
    tenantId: 't-1',
    patientId: 'p-1',
    doctorId: 'd-1',
    appointmentDate: new Date('2026-10-23'),
    metadata: { keep: 1 },
    externalRef: 'EVT-1',
    degradedReasons: [],
    status: ConsultationStatus.OPEN,
    processing: ConsultationProcessing.IDLE,
    processingReason: null,
    currentEncounterSeq: 1,
    lastActivityAt: new Date('2026-10-23T08:00:00Z'),
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-10-23T08:00:00Z'),
    updatedAt: new Date('2026-10-23T08:00:00Z'),
    createdBy: 'd-1',
    updatedBy: null,
    version: 2,
    ...overrides,
  } as never);
}

function build() {
  const consultationRepository = {
    create: vi.fn(async (entity: ConsultationEntity) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: ConsultationEntity) => entity),
    findByExternalRef: vi.fn(async () => [] as ConsultationEntity[]),
  };
  const encounterRepository = {
    create: vi.fn(async (entity: unknown) => entity),
    endEncounter: vi.fn(async () => true),
    findByExternalRef: vi.fn(async () => [] as unknown[]),
  };
  const databaseService = { baseClient: { $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work('tx')) } };
  const service = new ConsultationEncounterService(
    encounterRepository as never,
    consultationRepository as never,
    {} as never,
    databaseService as never,
    { emit: vi.fn() } as never,
    { get: vi.fn(), set: vi.fn() } as never,
  );
  return { service, consultationRepository, encounterRepository, databaseService };
}

describe('ConsultationEncounterService — TASK-1094 no encounter at open', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it('createConsultation writes the consultation only, with encounter 1 staged', async () => {
    const h = build();

    const { consultation: saved, encounter } = await h.service.createConsultation(consultation({ version: 1 }), {
      visitType: 'revisit',
      externalRef: 'EVT-1',
    });

    expect(h.encounterRepository.create).not.toHaveBeenCalled();
    expect(encounter).toBeNull();
    const written = h.consultationRepository.create.mock.calls[0][0] as ConsultationEntity;
    expect(written.metadata).toEqual({ keep: 1, pendingEncounter: { seq: 1, externalRef: 'EVT-1', visitType: 'revisit' } });
    expect(saved.currentEncounterSeq).toBe(1);
  });

  it('startStagedEncounter on a staged FIRST encounter writes its row and clears the marker in one versioned write', async () => {
    const h = build();
    const row = consultation({ metadata: { keep: 1, pendingEncounter: { seq: 1, externalRef: 'EVT-1', visitType: 'new-visit' } } });

    const started = await h.service.startStagedEncounter(row, 'd-1');

    expect(started).not.toBeNull();
    expect(started!.appended).toBe(false);
    expect(h.encounterRepository.endEncounter).not.toHaveBeenCalled();
    const [id, written, expectedVersion, tx] = h.consultationRepository.updateWithVersion.mock.calls[0] as unknown as [
      string,
      ConsultationEntity,
      number,
      unknown,
    ];
    expect([id, expectedVersion, tx]).toEqual(['c-1', 2, 'tx']);
    expect(written.metadata).toEqual({ keep: 1 });
    expect(written.currentEncounterSeq).toBe(1);
    expect(written.changes).toHaveProperty('lastActivityAt', NOW);
    const [encounter, encounterTx] = h.encounterRepository.create.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(encounterTx).toBe('tx');
    expect(encounter).toMatchObject({ consultationId: 'c-1', seq: 1, externalRef: 'EVT-1', visitType: 'new-visit' });
    expect(started!.encounter.seq).toBe(1);
  });

  it('startStagedEncounter on a staged NEXT encounter appends it (current ended, seq bumped)', async () => {
    const h = build();
    const row = consultation({
      status: ConsultationStatus.STOPPED,
      metadata: { pendingEncounter: { seq: 2, externalRef: 'EVT-2', visitType: 'revisit' } },
    });

    const started = await h.service.startStagedEncounter(row, 'd-1');

    expect(started!.appended).toBe(true);
    expect(h.encounterRepository.endEncounter).toHaveBeenCalledWith('c-1', 1, {}, 'tx');
    const written = h.consultationRepository.updateWithVersion.mock.calls[0][1] as ConsultationEntity;
    expect(written.currentEncounterSeq).toBe(2);
    expect(written.metadata).toEqual({ visitType: 'revisit' });
    expect(h.encounterRepository.create.mock.calls[0][0]).toMatchObject({ seq: 2, externalRef: 'EVT-2', visitType: 'revisit' });
  });

  it('a legacy marker without a seq is the NEXT encounter', async () => {
    const h = build();
    const row = consultation({ status: ConsultationStatus.STOPPED, metadata: { pendingEncounter: { externalRef: 'EVT-2', visitType: 'revisit' } } });

    const started = await h.service.startStagedEncounter(row, 'd-1');

    expect(started!.appended).toBe(true);
    expect(started!.encounter.seq).toBe(2);
  });

  it('no staged encounter → nothing is written', async () => {
    const h = build();
    expect(await h.service.startStagedEncounter(consultation({ metadata: null }), 'd-1')).toBeNull();
    expect(h.consultationRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(h.encounterRepository.create).not.toHaveBeenCalled();
  });

  describe('matchExternalRef — a staged first encounter is matched by the consultation it belongs to', () => {
    it('same patient + clinician → own (idempotent re-open)', async () => {
      const h = build();
      h.consultationRepository.findByExternalRef.mockResolvedValue([consultation()]);

      const match = await h.service.matchExternalRef('t-1', 'EVT-1', { patientId: 'p-1', doctorId: 'd-1' });

      expect(h.consultationRepository.findByExternalRef).toHaveBeenCalledWith('t-1', 'EVT-1');
      expect(match.own?.consultationId).toBe('c-1');
      expect(match.conflict).toBe(false);
    });

    it('another patient → conflict', async () => {
      const h = build();
      h.consultationRepository.findByExternalRef.mockResolvedValue([consultation({ patientId: 'p-2' })]);

      const match = await h.service.matchExternalRef('t-1', 'EVT-1', { patientId: 'p-1', doctorId: 'd-1' });

      expect(match.own).toBeNull();
      expect(match.conflict).toBe(true);
    });
  });
});
