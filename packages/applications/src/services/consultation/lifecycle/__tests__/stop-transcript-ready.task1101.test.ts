/**
 * TASK-1101 T4 (AC-4) — a stop in MANUAL mode finalises the transcript only: once the final lands
 * the processing settles to IDLE with `processingReason = 'TRANSCRIPT_READY'` ("stopped, transcript
 * ready, no note yet"), written in the same compare-and-set restore (`onlyIfProcessing:
 * FINALIZING_TRANSCRIPT`) and announced on `transcript_final`. Auto mode is unchanged (no reason).
 *
 * The late-final twin (`completePendingStop`) lives in `transcript-record.service.task1045.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus } from '@arcaai/domains';
import { ConsultationPipelineEvent } from '../../events/consultation.events';
import { ConsultationLifecycleService } from '../consultation-lifecycle.service';
import { ConsultationLifecycleGate } from '../consultation-lifecycle.gate';
import { ConsultationLifecycleEventPublisher } from '../lifecycle-event.publisher';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';
import { TRANSCRIPT_READY_REASON } from '../../summary-trigger/summary-trigger';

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
    appointmentDate: new Date('2026-11-01'),
    status: ConsultationStatus.RECORDING,
    processing: ConsultationProcessing.IDLE,
    currentEncounterSeq: 1,
    segmentSeqHead: 4,
    version: 3,
    createdAt: new Date('2026-11-01T08:00:00Z'),
    updatedAt: new Date('2026-11-01T08:00:00Z'),
    ...overrides,
  } as Row);
}

function harness(row: ConsultationEntity, mode: 'manual' | 'auto_on_stop' | null, opts: { sessions?: boolean } = {}) {
  let current = row;
  const consultations = {
    findByIdOrNull: vi.fn(async () => current),
    findWithRelations: vi.fn(async () => current),
    updateWithVersion: vi.fn(async (_id: string, entity: ConsultationEntity) => {
      const persisted = Object.assign(Object.create(Object.getPrototypeOf(entity)), entity) as ConsultationEntity;
      Object.assign(persisted, { _version: entity.version + 1, _changes: {} });
      current = persisted;
      return current;
    }),
    setProcessing: vi.fn(async () => true),
    touchActivity: vi.fn(async () => true),
  };
  const eventEmitter = { emit: vi.fn() };
  const clsService = {
    get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: DOCTOR, roles: [] } : undefined)),
    set: vi.fn(),
    getId: vi.fn(),
  };
  const publisher = new ConsultationLifecycleEventPublisher(
    eventEmitter as never,
    clsService as never,
    { incr: vi.fn(async () => 1), eval: vi.fn(async () => 1) } as never,
    undefined,
  );
  const gate = new ConsultationLifecycleGate(consultations as never, publisher, clsService as never);
  const summaryTrigger = mode ? summaryTriggerStub(mode) : undefined;
  const sessions = opts.sessions ?? true;
  const service = new ConsultationLifecycleService(
    consultations as never,
    { endEncounter: vi.fn(async () => true), findBySeq: vi.fn(async () => null), update: vi.fn() } as never,
    { findFullTranscript: vi.fn(async () => ({ id: 'ft-1', currentVersionNumber: 2, metaData: { segmentCount: 4 } })) } as never,
    { approve: vi.fn() } as never,
    gate,
    publisher,
    eventEmitter as never,
    clsService as never,
    { findAll: vi.fn(async () => (sessions ? [{ streamSessionId: 'stt-a', createdAt: new Date() }] : [])), update: vi.fn() } as never,
    { getSessionStatus: vi.fn(async () => ({ status: 'active' })) } as never,
    { writeControlCommand: vi.fn(async () => undefined) } as never,
    { awaitFinal: vi.fn(async () => 'complete' as const) } as never,
    { resolveEffective: vi.fn(async (key: string) => ({ key, value: 20 })) } as never,
    { lifecycleView: vi.fn(async () => ({ encounters: [], approval: null, autoCloseAt: null, allowClosedCompleteReopen: false })) } as never,
    { eval: vi.fn(async () => 'OK') } as never,
    undefined, // harnessAudit
    undefined, // userRoleAssignmentRepository
    undefined, // userDepartmentRepository
    undefined, // userRepository
    undefined, // consentGrantService
    summaryTrigger,
  );
  const transcriptFinal = () =>
    eventEmitter.emit.mock.calls
      .filter(([name]) => name === ConsultationPipelineEvent.LifecycleChanged)
      .map(([, payload]) => (payload as { event: { type: string; processing: string; processingReason?: string | null } }).event)
      .find((event) => event.type === 'transcript_final');
  return { service, consultations, summaryTrigger, transcriptFinal, setCurrent: (next: ConsultationEntity) => (current = next) };
}

describe('TASK-1101 T4 — a manual stop settles IDLE + TRANSCRIPT_READY', () => {
  it('manual: the restore writes IDLE + TRANSCRIPT_READY through the FINALIZING_TRANSCRIPT compare-and-set', async () => {
    const h = harness(consultation(), 'manual');
    const result = await h.service.stop(ID);

    expect(h.consultations.setProcessing).toHaveBeenCalledWith(ID, ConsultationProcessing.IDLE, {
      prior: null,
      reason: TRANSCRIPT_READY_REASON,
      onlyIfProcessing: ConsultationProcessing.FINALIZING_TRANSCRIPT,
    });
    expect(result).toMatchObject({ status: 'STOPPED', processing: 'IDLE' });
    expect(h.transcriptFinal()).toMatchObject({ processing: 'IDLE', processingReason: TRANSCRIPT_READY_REASON });
  });

  it('manual with no live STT session (complete at once): still IDLE + TRANSCRIPT_READY', async () => {
    const h = harness(consultation(), 'manual', { sessions: false });
    await h.service.stop(ID);
    expect(h.consultations.setProcessing).toHaveBeenCalledWith(
      ID,
      ConsultationProcessing.IDLE,
      expect.objectContaining({ reason: TRANSCRIPT_READY_REASON }),
    );
  });

  it('manual, work still in flight (SUMMARIZING) is restored with no reason', async () => {
    const h = harness(consultation({ processing: ConsultationProcessing.SUMMARIZING }), 'manual');
    const result = await h.service.stop(ID);
    expect(h.consultations.setProcessing).toHaveBeenCalledWith(ID, ConsultationProcessing.SUMMARIZING, {
      prior: null,
      onlyIfProcessing: ConsultationProcessing.FINALIZING_TRANSCRIPT,
    });
    expect(result.processing).toBe(ConsultationProcessing.SUMMARIZING);
  });

  it('auto_on_stop: unchanged — IDLE with no reason', async () => {
    const h = harness(consultation(), 'auto_on_stop');
    await h.service.stop(ID);
    expect(h.consultations.setProcessing).toHaveBeenCalledWith(ID, ConsultationProcessing.IDLE, {
      prior: null,
      onlyIfProcessing: ConsultationProcessing.FINALIZING_TRANSCRIPT,
    });
    expect(h.transcriptFinal()?.processingReason ?? null).toBeNull();
  });

  it('resolver unwired: the pre-TASK-1101 behaviour (no reason)', async () => {
    const h = harness(consultation(), null);
    await h.service.stop(ID);
    expect(h.transcriptFinal()?.processingReason ?? null).toBeNull();
  });
});
