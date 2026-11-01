/**
 * TASK-1105 L1 — the deprecated `recording/start` alias forwards the caller's capture principal to
 * the lifecycle start (OD-4: the exclusive-capture guard compares it). The alias has no `takeover`:
 * a held capture answers it the documented 409. Without a principal the call is forwarded exactly as
 * before (pinned in `consultation.service.recording-stt-guard.task1001.test.ts`).
 */
import { ConsultationEntity, ConsultationStatus, ResourceStatusType } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationService } from '../consultation.service';
import { encounterServiceDouble, lifecycleDouble } from './consultation-service.fixture';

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

describe('ConsultationService.startRecording — TASK-1105 capture principal', () => {
  function makeService() {
    const lifecycle = lifecycleDouble();
    const repository = { findWithRelations: vi.fn().mockResolvedValue(makeEntity()) };
    const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'doctor-1' } : null)), set: vi.fn() };
    const args: unknown[] = new Array(9).fill(undefined);
    args[0] = repository;
    args[5] = { emit: vi.fn() };
    args[6] = cls;
    args[7] = encounterServiceDouble(repository as never);
    args[8] = lifecycle;
    return { lifecycle, service: new ConsultationService(...(args as ConstructorParameters<typeof ConsultationService>)) };
  }

  it('forwards capturePrincipal to the lifecycle start', async () => {
    const { lifecycle, service } = makeService();
    const capturePrincipal = { credentialClass: 'service-account' as const, principalId: 'sa-1' };

    await service.startRecording('c-1', { sttSessionId: 's-b', supersedeByDurableBinding: true, capturePrincipal });

    expect(lifecycle.start).toHaveBeenCalledWith('c-1', { sttSessionId: 's-b', supersedeByDurableBinding: true, capturePrincipal });
  });

  it('never forwards a takeover (the alias has none)', async () => {
    const { lifecycle, service } = makeService();

    await service.startRecording('c-1', { sttSessionId: 's-b', takeover: true } as never);

    expect(lifecycle.start.mock.calls[0][1]).not.toHaveProperty('takeover');
  });
});
