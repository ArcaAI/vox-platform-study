/**
 * TASK-1094 (owner OD-4) — opening the screen STAGES the next encounter
 * (`metadata.pendingEncounter`); the FIRST recording start appends it. Pinned here:
 *  1. start on an OPEN / STOPPED consultation with a staged encounter appends it (with the staged
 *     ref and visit type) BEFORE the capture starts, and the marker is cleared in that write;
 *  2. without a staged encounter, start appends nothing (a resumed visit continues its encounter);
 *  3. a PAUSED capture resumed by start never appends.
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
  const appendSnapshots: Array<{ metadata: unknown; status: string }> = [];
  const encounterService = {
    lifecycleView: vi.fn(async () => ({ encounters: [], approval: null, autoCloseAt: null, allowClosedCompleteReopen: false })),
    appendEncounter: vi.fn(async (entity: ConsultationEntity) => {
      appendSnapshots.push({ metadata: entity.metadata, status: entity.status });
      entity.beginNextEncounter(DOCTOR);
      const saved = await consultations.updateWithVersion(entity.id, entity);
      return { consultation: saved, encounter: { seq: saved.currentEncounterSeq } };
    }),
  };
  // Owner decision (TASK-1094): consent is recorded PER ENCOUNTER, when the encounter starts.
  const consent = { ensureConsultationConsent: vi.fn(async () => undefined) };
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
  return { service, encounterService, consent, appendSnapshots, current: () => current };
}

describe('ConsultationLifecycleService.start — TASK-1094 staged encounter', () => {
  it.each([ConsultationStatus.OPEN, ConsultationStatus.STOPPED])('from %s appends the staged encounter, then records', async (status) => {
    const h = harness(consultation({ status, metadata: { pendingEncounter: { externalRef: 'EVT-2', visitType: 'revisit' }, keep: 1 } as never }));

    const state = await h.service.start(ID);

    expect(h.encounterService.appendEncounter).toHaveBeenCalledTimes(1);
    const [, next] = h.encounterService.appendEncounter.mock.calls[0] as unknown as [ConsultationEntity, Record<string, unknown>];
    expect(next).toMatchObject({ externalRef: 'EVT-2', visitType: 'revisit', actor: DOCTOR });
    // The marker is cleared in the append's own versioned write, the visit-type marker every agent-input
    // reader resolves from says revisit, and other metadata survives.
    expect(h.appendSnapshots[0].metadata).toEqual({ keep: 1, visitType: 'revisit' });
    expect(h.current().currentEncounterSeq).toBe(2);
    expect(h.current().status).toBe(ConsultationStatus.RECORDING);
    expect(state.status).toBe(ConsultationStatus.RECORDING);
    expect(h.consent.ensureConsultationConsent).toHaveBeenCalledTimes(1);
    expect(h.consent.ensureConsultationConsent).toHaveBeenCalledWith('patient-1');
  });

  it('without a staged encounter, start appends nothing', async () => {
    const h = harness(consultation({ status: ConsultationStatus.STOPPED }));
    await h.service.start(ID);
    expect(h.encounterService.appendEncounter).not.toHaveBeenCalled();
    expect(h.current().currentEncounterSeq).toBe(1);
    expect(h.consent.ensureConsultationConsent).not.toHaveBeenCalled();
  });

  it('a PAUSED capture resumed by start never appends', async () => {
    const h = harness(
      consultation({ status: ConsultationStatus.PAUSED, metadata: { pendingEncounter: { externalRef: 'EVT-2', visitType: 'revisit' } } as never }),
    );
    await h.service.start(ID);
    expect(h.encounterService.appendEncounter).not.toHaveBeenCalled();
  });
});
