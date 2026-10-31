/**
 * TASK-1114 OD-10 / AC-14 — `GET admin/audio/transcription-jobs/:id/detail[?reveal=true]`.
 *
 * The audience gate, the mask and the reveal audit are the service's
 * (`TranscriptionJobDetailService`, tested in applications); the route carries the handler-level
 * `read TranscriptionJob` gate like its siblings and passes `reveal` through only when it is `true`.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { AdminTranscriptionJobController } from '../admin-transcription-job.controller';

describe('AdminTranscriptionJobController.getDetail (TASK-1114)', () => {
  it('delegates to the detail service, masked unless reveal === true', async () => {
    const detail = { jobId: 'job-1', masked: true, payload: 'present', segments: [] };
    const detailService = { getDetail: vi.fn(async () => detail) };
    const controller = new AdminTranscriptionJobController({} as never, detailService as never);

    await expect(controller.getDetail('job-1', {} as never)).resolves.toBe(detail);
    expect(detailService.getDetail).toHaveBeenLastCalledWith('job-1', false);

    await controller.getDetail('job-1', { reveal: true } as never);
    expect(detailService.getDetail).toHaveBeenLastCalledWith('job-1', true);
  });

  it('is handler-gated by read TranscriptionJob, like the other admin reads', () => {
    const meta = Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AdminTranscriptionJobController.prototype.getDetail);
    expect(meta).toEqual([{ action: 'read', subject: 'TranscriptionJob' }]);
  });

  it('answers a named 503 when the detail service is not wired', async () => {
    const controller = new AdminTranscriptionJobController({} as never);
    await expect(controller.getDetail('job-1', {} as never)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
