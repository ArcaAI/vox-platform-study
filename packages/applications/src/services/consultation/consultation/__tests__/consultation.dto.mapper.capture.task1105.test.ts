/**
 * TASK-1105 L1 (AC-9) — `ConsultationResponse.capture`: present only while exclusive capture is
 * on (the lifecycle's `captureView` answers a view); absent otherwise, so the response is unchanged.
 */
import { describe, expect, it } from 'vitest';
import { ConsultationEntity } from '@arcaai/domains';
import { ConsultationDtoMapper } from '../consultation.dto.mapper';

function entity() {
  return new ConsultationEntity({
    id: 'c-1',
    tenantId: 'tenant-1',
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-11-01'),
    departmentId: null,
    parentConsultationId: null,
    metadata: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
  } as never);
}

describe('ConsultationDtoMapper.withCapture', () => {
  it('no view (exclusive off, or the lease unreadable) ⇒ the response is returned unchanged, without the key', () => {
    const response = ConsultationDtoMapper.toResponse(entity());
    const out = ConsultationDtoMapper.withCapture(response, undefined);
    expect(out).toBe(response);
    expect(out).not.toHaveProperty('capture');
  });

  it('a view ⇒ `capture` carries exactly it', () => {
    const response = ConsultationDtoMapper.toResponse(entity());
    const view = { held: true, heldSince: '2026-11-01T09:59:00.000Z', leaseExpiresAt: '2026-11-01T10:00:40.000Z', heldByCaller: false };
    expect(ConsultationDtoMapper.withCapture(response, view).capture).toEqual(view);
    expect(ConsultationDtoMapper.withCapture(ConsultationDtoMapper.toResponse(entity()), { held: false }).capture).toEqual({ held: false });
  });

  it('the plain mapping never carries `capture`', () => {
    expect(ConsultationDtoMapper.toResponse(entity())).not.toHaveProperty('capture');
  });
});
