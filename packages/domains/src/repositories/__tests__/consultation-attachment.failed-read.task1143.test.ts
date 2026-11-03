/** TASK-1143 — the uploads that never became a context item, for the admin timeline. */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationAttachmentRepository } from '../generated/core/ConsultationAttachmentRepository';
import { ConsultationAttachmentPurpose, ConsultationAttachmentStatus, ResourceStatusType } from '../../enums';

describe('findFailedByConsultation', () => {
  it('asks for FAILED and EXPIRED session attachments only', async () => {
    const findAll = vi.fn().mockResolvedValue([]);
    await ConsultationAttachmentRepository.prototype.findFailedByConsultation.call({ findAll } as never, 'c');
    expect(findAll).toHaveBeenCalledWith({
      filters: {
        consultationId: 'c',
        purpose: ConsultationAttachmentPurpose.ATTACHMENT,
        status: { in: [ConsultationAttachmentStatus.FAILED, ConsultationAttachmentStatus.EXPIRED] },
        resourceStatus: ResourceStatusType.ENABLED,
      },
      sort: [{ createdAt: 'asc' }],
    });
  });
});
