/**
 * TASK-1105 L1 (T3) — "stop is final" (setting `consultation.capture.stopIsFinal`, OD-6):
 *
 *   - AC-13 on: `start` on STOPPED with NO staged encounter → 409 `CONSULTATION_STOP_FINAL`, before
 *     any write (no transition, no encounter continued, no claim);
 *   - AC-14 on: STOPPED WITH a staged encounter (a re-visit `open`) begins the new encounter; OPEN /
 *     PAUSED are unaffected;
 *   - AC-15 independent of exclusive capture: every combination of the two flags.
 */
import { ConflictException } from '@nestjs/common';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsultationLifecycleService } from '../consultation-lifecycle.service';
import { CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY } from '../../../settings-registry/descriptors/consultation-lifecycle.descriptors';

const TENANT = 'tenant-1';
const CID = 'c-1';

const mockClsService = { get: vi.fn(), set: vi.fn() };
const mockConsultationRepository = { findByIdOrNull: vi.fn(), updateWithVersion: vi.fn(), touchActivity: vi.fn(), setProcessing: vi.fn() };
const mockEncounterRepository = { findBySeq: vi.fn(), endEncounter: vi.fn(), update: vi.fn() };
const mockEvents = { publish: vi.fn(), auditCaptureTakeover: vi.fn() };
const mockSettings = { resolveEffective: vi.fn() };
const mockEncounterService = { lifecycleView: vi.fn(), startStagedEncounter: vi.fn() };
const mockLock = { claim: vi.fn(), renew: vi.fn(), release: vi.fn(), peek: vi.fn(), resolvePolicy: vi.fn() };

function makeEntity(status: ConsultationStatus, metadata: Record<string, unknown> | null = null): ConsultationEntity {
  return new ConsultationEntity({
    id: CID,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-11-01'),
    departmentId: null,
    parentConsultationId: null,
    metadata,
    status,
    processing: ConsultationProcessing.IDLE,
    degradedReasons: [],
    currentEncounterSeq: 1,
    recordingCursorMs: 0,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    createdBy: 'doctor-1',
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    metaData: undefined,
    version: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

function makeService() {
  return new ConsultationLifecycleService(
    mockConsultationRepository as any,
    mockEncounterRepository as any,
    {} as any,
    {} as any,
    {} as any,
    mockEvents as any,
    { emit: vi.fn() } as any,
    mockClsService as any,
    undefined,
    undefined,
    undefined,
    undefined,
    mockSettings as any,
    mockEncounterService as any,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mockLock as any,
  );
}

function flags({ stopIsFinal, exclusive }: { stopIsFinal: boolean; exclusive: boolean }) {
  mockSettings.resolveEffective.mockImplementation(async (key: string) => {
    if (key === CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY) return { value: stopIsFinal };
    throw new Error('unset');
  });
  mockLock.resolvePolicy.mockResolvedValue({ exclusive, leaseSeconds: 45 });
}

async function rejectionOf(promise: Promise<unknown>): Promise<ConflictException> {
  try {
    await promise;
  } catch (error) {
    return error as ConflictException;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  vi.clearAllMocks();
  mockClsService.get.mockImplementation((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'doctor-1' } : undefined));
  mockConsultationRepository.updateWithVersion.mockImplementation(async (_id: string, entity: ConsultationEntity) => entity);
  mockConsultationRepository.touchActivity.mockResolvedValue(true);
  mockEncounterRepository.findBySeq.mockResolvedValue({ id: 'enc-1', endedAt: new Date(), recordingEndMs: 900, recordingStartMs: 0 });
  mockEncounterRepository.update.mockImplementation(async (_id: string, e: unknown) => e);
  mockEvents.publish.mockResolvedValue(undefined);
  mockEncounterService.startStagedEncounter.mockImplementation(async (entity: ConsultationEntity) => {
    entity.metadata = {} as never;
    entity.beginNextEncounter('doctor-1');
    return { consultation: entity, encounter: { seq: 2 }, appended: true };
  });
  mockLock.peek.mockResolvedValue({ outcome: 'free' });
  mockLock.release.mockResolvedValue({ outcome: 'released' });
  flags({ stopIsFinal: true, exclusive: false });
});

describe('AC-13 — STOPPED with no staged encounter', () => {
  it('stopIsFinal on → 409 CONSULTATION_STOP_FINAL (status STOPPED), nothing written, the encounter not continued, nothing claimed', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED));
    flags({ stopIsFinal: true, exclusive: true });

    const error = await rejectionOf(makeService().start(CID, { sttSessionId: 's-b' }));

    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'CONSULTATION_STOP_FINAL', status: 'STOPPED' });
    expect(mockConsultationRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(mockEncounterRepository.update).not.toHaveBeenCalled();
    expect(mockLock.claim).not.toHaveBeenCalled();
    expect(mockEvents.publish).not.toHaveBeenCalled();
  });

  it('stopIsFinal off → start continues the stopped encounter (today)', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED));
    flags({ stopIsFinal: false, exclusive: false });

    const state = await makeService().start(CID);

    expect(state.status).toBe(ConsultationStatus.RECORDING);
    expect(mockEncounterRepository.update).toHaveBeenCalledWith('enc-1', expect.objectContaining({ endedAt: null, recordingEndMs: null }));
  });

  it('a setting that is not a literal true is off (open-to-default)', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED));
    mockSettings.resolveEffective.mockResolvedValue({ value: 'true' });
    const state = await makeService().start(CID);
    expect(state.status).toBe(ConsultationStatus.RECORDING);
  });
});

describe('AC-14 — what stays startable', () => {
  it('STOPPED with a staged encounter (re-visit open) begins the NEW encounter', async () => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED, { pendingEncounter: { seq: 2 } }));

    const state = await makeService().start(CID);

    expect(mockEncounterService.startStagedEncounter).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ status: ConsultationStatus.RECORDING, encounterSeq: 2 });
  });

  it.each([ConsultationStatus.OPEN, ConsultationStatus.PAUSED])('%s is unaffected and never reads the setting', async (status) => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(status));

    const state = await makeService().start(CID);

    expect(state.status).toBe(ConsultationStatus.RECORDING);
    expect(mockSettings.resolveEffective).not.toHaveBeenCalledWith(CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY, expect.anything());
  });
});

describe('AC-15 — independent of exclusive capture', () => {
  it.each([
    { stopIsFinal: false, exclusive: false, refused: null, claims: false },
    { stopIsFinal: false, exclusive: true, refused: null, claims: true },
    { stopIsFinal: true, exclusive: false, refused: 'CONSULTATION_STOP_FINAL', claims: false },
    { stopIsFinal: true, exclusive: true, refused: 'CONSULTATION_STOP_FINAL', claims: false },
  ])('stopIsFinal=$stopIsFinal exclusive=$exclusive on STOPPED → $refused', async ({ stopIsFinal, exclusive, refused, claims }) => {
    mockConsultationRepository.findByIdOrNull.mockResolvedValue(makeEntity(ConsultationStatus.STOPPED));
    flags({ stopIsFinal, exclusive });
    mockLock.claim.mockResolvedValue({
      outcome: 'acquired',
      lease: {
        holderKey: 'session:s-b',
        sessionIds: ['s-b'],
        principal: { credentialClass: 'jwt', principalId: 'doctor-1' },
        since: '2026-11-01T10:00:00.000Z',
        leaseExpiresAt: '2026-11-01T10:00:45.000Z',
      },
    });

    const outcome = await makeService()
      .start(CID, { sttSessionId: 's-b' })
      .then(() => null)
      .catch((error: ConflictException) => (error.getResponse() as { code: string }).code);

    expect(outcome).toBe(refused);
    expect(mockLock.claim).toHaveBeenCalledTimes(claims ? 1 : 0);
  });
});
