/**
 * TASK-1094 (owner OD-4) — opening the screen STAGES the encounter (`metadata.pendingEncounter`):
 * the next one of an open consultation, and (round 2, owner final) encounter 1 of a NEW
 * consultation. The FIRST recording start begins it. Pinned here:
 *  1. start on an OPEN / STOPPED consultation with a staged encounter begins it (the encounter
 *     service's `startStagedEncounter`) BEFORE the capture starts;
 *  2. a staged FIRST encounter is begun without an `encounter_appended` event (nothing was
 *     appended — the consultation simply had no encounter yet); a staged NEXT one announces it;
 *  3. consent is recorded PER ENCOUNTER at that start (`recordEncounterConsent`, bound to the
 *     consultation and the staged encounter's seq), BEFORE the encounter is written, so a failed
 *     consent write never leaves an encounter without its record;
 *  4. without a staged encounter, start begins nothing and records no consent (a resumed visit
 *     continues its encounter);
 *  5. a PAUSED capture resumed by start never begins one.
 *
 * Changed in round 2: the double was `appendEncounter` + `ensureConsultationConsent`; the encounter
 * service now owns both staged cases (`startStagedEncounter`) and consent is the per-encounter
 * record, because a patient-level grant that is already active writes nothing (the live e2e found
 * a post-sign revisit with no consent record at all).
 */
import { describe, it, expect, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import { ConsultationLifecycleService } from '../consultation-lifecycle.service';
import { ConsultationLifecycleGate } from '../consultation-lifecycle.gate';
import { ConsultationLifecycleEventPublisher } from '../lifecycle-event.publisher';

const TENANT = 'tenant-1';
const ID = 'c-1';
const DOCTOR = 'doctor-1';
type Row = ConstructorParameters<typeof ConsultationEntity>[0];

function consultation(overrides: Partial<Row> = {}): ConsultationEntity {
  return new ConsultationEntity({
    id: ID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: DOCTOR,
    departmentId: null,
    appointmentDate: new Date('2026-10-05'),
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.IDLE,
    currentEncounterSeq: 1,
    segmentSeqHead: 0,
    version: 3,
    createdAt: new Date('2026-10-05T08:00:00Z'),
    updatedAt: new Date('2026-10-05T08:00:00Z'),
    ...overrides,
  } as Row);
}

function harness(row: ConsultationEntity) {
  let current = row;
  const consultations = {
    findByIdOrNull: vi.fn(async () => current),
    findWithRelations: vi.fn(async () => current),
    updateWithVersion: vi.fn(async (_id: string, entity: ConsultationEntity) => {
      const next = Object.assign(Object.create(Object.getPrototypeOf(entity)), entity) as ConsultationEntity;
      Object.assign(next, { _version: entity.version + 1, _changes: {} });
      current = next;
      return next;
    }),
    setProcessing: vi.fn(async () => true),
    touchActivity: vi.fn(async () => true),
  };
  const encounters = {
    endEncounter: vi.fn(async () => true),
    findBySeq: vi.fn(async () => ({ id: 'enc', endedAt: null, recordingEndMs: null, recordingStartMs: 0 })),
    update: vi.fn(async (_id: string, e: unknown) => e),
  };
  const order: string[] = [];
  const encounterService = {
    lifecycleView: vi.fn(async () => ({ encounters: [], approval: null, autoCloseAt: null, allowClosedCompleteReopen: false })),
    // Mirrors the real service: a staged FIRST encounter (marker seq == current) gets its row, a
    // staged NEXT one is appended; the marker is cleared in that write.
    startStagedEncounter: vi.fn(async (entity: ConsultationEntity, _actor: string) => {
      const marker = (entity.metadata as Record<string, any> | null)?.pendingEncounter;
      if (!marker) return null;
      order.push('encounter');
      const seq = marker.seq ?? entity.currentEncounterSeq + 1;
      const appended = seq !== entity.currentEncounterSeq;
      const { pendingEncounter: _cleared, ...rest } = entity.metadata as Record<string, unknown>;
      entity.metadata = rest as never;
      if (appended) entity.beginNextEncounter(DOCTOR);
      const saved = await consultations.updateWithVersion(entity.id, entity);
      return { consultation: saved, encounter: { seq }, appended };
    }),
  };
  // Owner decision (TASK-1094): consent is recorded PER ENCOUNTER, when the encounter starts.
  const consent = {
    recordEncounterConsent: vi.fn(async () => {
      order.push('consent');
    }),
  };
  const clsService = {
    get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: DOCTOR, roles: [] } : undefined)),
    set: vi.fn(),
    getId: vi.fn(() => 'req-1'),
  };
  const eventEmitter = { emit: vi.fn() };
  const cache = { incr: vi.fn(async () => 1), eval: vi.fn(async () => 1) };
  const publisher = new ConsultationLifecycleEventPublisher(eventEmitter as never, clsService as never, cache as never, undefined);
  const gate = new ConsultationLifecycleGate(consultations as never, publisher, clsService as never);
  const service = new ConsultationLifecycleService(
    consultations as never,
    encounters as never,
    {} as never,
    {} as never,
    gate,
    publisher,
    eventEmitter as never,
    clsService as never,
    undefined,
    undefined,
    { writeControlCommand: vi.fn() } as never,
    undefined,
    undefined,
    encounterService as never,
    undefined, // markers
    undefined, // harnessAudit
    undefined, // userRoleAssignmentRepository
    undefined, // userDepartmentRepository
    undefined, // userRepository
    consent as never,
  );
  return { service, encounterService, consent, order, eventEmitter, current: () => current };
}

const appendedEvents = (emit: ReturnType<typeof vi.fn>) =>
  emit.mock.calls.filter(([, payload]) => (payload as { event?: { type?: string } } | undefined)?.event?.type === 'encounter_appended');

describe('ConsultationLifecycleService.start — TASK-1094 staged encounter', () => {
  it.each([ConsultationStatus.OPEN, ConsultationStatus.STOPPED])('from %s begins the staged NEXT encounter, then records', async (status) => {
    const h = harness(
      consultation({ status, metadata: { pendingEncounter: { seq: 2, externalRef: 'EVT-2', visitType: 'revisit' }, keep: 1 } as never }),
    );

    const state = await h.service.start(ID);

    expect(h.encounterService.startStagedEncounter).toHaveBeenCalledTimes(1);
    expect(h.encounterService.startStagedEncounter.mock.calls[0][1]).toBe(DOCTOR);
    expect(h.current().currentEncounterSeq).toBe(2);
    expect((h.current().metadata as Record<string, unknown>).pendingEncounter).toBeUndefined();
    expect(h.current().status).toBe(ConsultationStatus.RECORDING);
    expect(state.status).toBe(ConsultationStatus.RECORDING);
    expect(appendedEvents(h.eventEmitter.emit)).toHaveLength(1);
    expect(h.consent.recordEncounterConsent).toHaveBeenCalledTimes(1);
    expect(h.consent.recordEncounterConsent).toHaveBeenCalledWith('patient-1', { consultationId: ID, encounterSeq: 2 });
    expect(h.order).toEqual(['consent', 'encounter']);
  });

  it('a NEW consultation (encounter 1 staged at open) begins encounter 1 at the first start, with its consent, and announces no append', async () => {
    const h = harness(
      consultation({
        status: ConsultationStatus.OPEN,
        metadata: { pendingEncounter: { seq: 1, externalRef: 'EVT-1', visitType: 'new-visit' } } as never,
      }),
    );

    await h.service.start(ID);

    expect(h.encounterService.startStagedEncounter).toHaveBeenCalledTimes(1);
    expect(h.current().currentEncounterSeq).toBe(1);
    expect(h.current().status).toBe(ConsultationStatus.RECORDING);
    expect(appendedEvents(h.eventEmitter.emit)).toHaveLength(0);
    expect(h.consent.recordEncounterConsent).toHaveBeenCalledWith('patient-1', { consultationId: ID, encounterSeq: 1 });
    expect(h.order).toEqual(['consent', 'encounter']);
  });

  it('a failed consent record begins no encounter', async () => {
    const h = harness(
      consultation({
        status: ConsultationStatus.OPEN,
        metadata: { pendingEncounter: { seq: 1, externalRef: 'EVT-1', visitType: 'new-visit' } } as never,
      }),
    );
    h.consent.recordEncounterConsent.mockRejectedValueOnce(new Error('ledger down'));

    await expect(h.service.start(ID)).rejects.toThrow('ledger down');
    expect(h.encounterService.startStagedEncounter).not.toHaveBeenCalled();
  });

  it('without a staged encounter, start begins nothing and records no consent', async () => {
    const h = harness(consultation({ status: ConsultationStatus.STOPPED }));
    await h.service.start(ID);
    expect(h.current().currentEncounterSeq).toBe(1);
    expect(h.order).toEqual([]);
    expect(h.consent.recordEncounterConsent).not.toHaveBeenCalled();
  });

  it('a PAUSED capture resumed by start never begins one', async () => {
    const h = harness(
      consultation({
        status: ConsultationStatus.PAUSED,
        metadata: { pendingEncounter: { seq: 2, externalRef: 'EVT-2', visitType: 'revisit' } } as never,
      }),
    );
    await h.service.start(ID);
    expect(h.encounterService.startStagedEncounter).not.toHaveBeenCalled();
    expect(h.consent.recordEncounterConsent).not.toHaveBeenCalled();
  });
});
