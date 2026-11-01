/**
 * TASK-1100 L7a — the deprecated `recording/start` alias forwards a grouped session's capture group
 * to the lifecycle start, so its durable supersede spares the session's siblings. An ungrouped call
 * is forwarded exactly as before (pinned in `consultation.service.recording-stt-guard.task1001.test.ts`).
 */
import { ConsultationEntity, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationService } from '../consultation.service';
import { encounterServiceDouble, lifecycleDouble } from './consultation-service.fixture';

const captureGroup = {
  captureGroupId: '01990000-0000-7000-8000-0000000000aa',
  members: [
    { sessionId: 's-doc', micId: 'usb-left' },
    { sessionId: 's-pat', micId: 'usb-right' },
  ],
};

function makeEntity(): ConsultationEntity {
  return new ConsultationEntity({
    id: 'c-1',
    tenantId: 'tenant-1',
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-10-31'),
    departmentId: null,
    parentConsultationId: null,
    metadata: null,
    status: ConsultationStatus.RECORDING,
    degradedReasons: [],
    createdAt: new Date('2026-10-31T00:00:00Z'),
    updatedAt: new Date('2026-10-31T00:00:00Z'),
    createdBy: 'user-1',
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    metaData: undefined,
    version: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

describe('ConsultationService.startRecording — TASK-1100 capture group', () => {
  it('forwards the capture group of a grouped session to the lifecycle start', async () => {
    const lifecycle = lifecycleDouble();
    const repository = { findWithRelations: vi.fn().mockResolvedValue(makeEntity()) };
    const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'doctor-1' } : null)), set: vi.fn() };
    const args: unknown[] = new Array(9).fill(undefined);
    args[0] = repository;
    args[5] = { emit: vi.fn() };
    args[6] = cls;
    args[7] = encounterServiceDouble(repository as never);
    args[8] = lifecycle;
    const service = new ConsultationService(...(args as ConstructorParameters<typeof ConsultationService>));

    await service.startRecording('c-1', { sttSessionId: 's-pat', supersedeByDurableBinding: true, captureGroup });

    expect(lifecycle.start).toHaveBeenCalledWith('c-1', { sttSessionId: 's-pat', supersedeByDurableBinding: true, captureGroup });
  });
});
