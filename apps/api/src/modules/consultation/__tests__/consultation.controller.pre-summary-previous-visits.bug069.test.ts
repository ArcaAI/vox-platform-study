/**
 * BUG-069 — `POST :id/summary/pre-summary/async` hands the caller's `previousConsultationIds` to the
 * job. The handler builds the job request field by field, so a field it does not copy is validated
 * and then silently dropped (cluster QA 2026-11-07).
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationController } from '../consultation.controller';

const TENANT = '10000000-0000-0000-0000-000000000001';

function build() {
  const consultationJobService = {
    createPreSummaryJob: vi.fn(async () => ({ jobId: 'pre-1', status: 'PENDING', sseUrl: '', estimatedSeconds: 30 })),
  };
  const controller = Object.create(ConsultationController.prototype) as ConsultationController;
  Object.assign(controller, {
    consultationJobService,
    cls: { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'doc-1' } : undefined)) },
    verifyConsultationOwnership: vi.fn(async () => ({ doctorId: 'doc-1', patientId: 'p' })),
  });
  return { controller, consultationJobService };
}

const requestOf = (service: ReturnType<typeof build>['consultationJobService']) =>
  (service.createPreSummaryJob.mock.calls[0] as unknown[])[3] as Record<string, unknown>;

describe('generatePreSummaryAsync — previousConsultationIds (BUG-069)', () => {
  it('forwards the selection to the job', async () => {
    const { controller, consultationJobService } = build();
    await controller.generatePreSummaryAsync('c-1', { previousConsultationIds: ['v1', 'v6'] } as never);
    expect(requestOf(consultationJobService).previousConsultationIds).toEqual(['v1', 'v6']);
  });

  it('forwards an empty list as an empty list (use no previous visit), not as absent', async () => {
    const { controller, consultationJobService } = build();
    await controller.generatePreSummaryAsync('c-1', { previousConsultationIds: [] } as never);
    expect(requestOf(consultationJobService).previousConsultationIds).toEqual([]);
  });

  it('leaves it absent when the caller sent none', async () => {
    const { controller, consultationJobService } = build();
    await controller.generatePreSummaryAsync('c-1', {} as never);
    expect(requestOf(consultationJobService).previousConsultationIds).toBeUndefined();
  });
});
