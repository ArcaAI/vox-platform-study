/**
 * A note's coverage gaps on both planes:
 *  - business `GET consultations/:id/notes/:noteId/coverage-gaps` — the report-read scopes and the
 *    shared consultation read check (`assertRead`) before the service runs;
 *  - admin `GET admin/consultations/:id/notes/:noteId/coverage-gaps` — the admin controller's class
 *    gate (no API key, admin service scope, `read:Consultation`), the service's PHI gate behind it.
 */
import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { API_KEY_FORBIDDEN } from '@arcaai/applications';
import { AdminConsultationHistoryController } from '../admin-consultation-history.controller';
import { ConsultationHistoryController } from '../consultation-history.controller';

const meta = (key: string, target: object) => Reflect.getMetadata(key, target);
const allMeta = (target: object) =>
  Reflect.getMetadataKeys(target)
    .map((k) => JSON.stringify(meta(k, target)))
    .join('|');

const RESULT = {
  noteId: 'note-1',
  consultationId: 'c-1',
  encounterSeq: 1,
  available: false,
  reviewRequired: false,
  counts: { total: 0, safetyCritical: 0 },
  gaps: [],
};

describe('business route', () => {
  const proto = ConsultationHistoryController.prototype as unknown as Record<string, object>;

  it('is GET :id/notes/:noteId/coverage-gaps with the report-read scopes', () => {
    expect(meta('path', proto.getNoteCoverageGaps)).toBe(':id/notes/:noteId/coverage-gaps');
    expect(meta('method', proto.getNoteCoverageGaps)).toBe(0); // RequestMethod.GET
    const all = allMeta(proto.getNoteCoverageGaps);
    expect(all).toContain('consultation:report:read');
    expect(all).toContain('svc:consultation:report:read');
  });

  it('runs the consultation read check before the service, on the business plane', async () => {
    const history = { getNoteCoverageGaps: vi.fn().mockResolvedValue(RESULT) };
    const order: string[] = [];
    const access = { assertRead: vi.fn(async () => void order.push('assertRead')) };
    history.getNoteCoverageGaps.mockImplementation(async () => {
      order.push('service');
      return RESULT;
    });
    const controller = new ConsultationHistoryController(history as never, access as never);
    await expect(controller.getNoteCoverageGaps('c-1', 'note-1')).resolves.toEqual(RESULT);
    expect(access.assertRead).toHaveBeenCalledWith('c-1');
    expect(history.getNoteCoverageGaps).toHaveBeenCalledWith('c-1', 'note-1', { admin: false });
    expect(order).toEqual(['assertRead', 'service']);
  });

  it('a refused read never reaches the service', async () => {
    const history = { getNoteCoverageGaps: vi.fn() };
    const access = { assertRead: vi.fn().mockRejectedValue(new ForbiddenException()) };
    const controller = new ConsultationHistoryController(history as never, access as never);
    await expect(controller.getNoteCoverageGaps('c-1', 'note-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(history.getNoteCoverageGaps).not.toHaveBeenCalled();
  });
});

describe('admin route', () => {
  const proto = AdminConsultationHistoryController.prototype as unknown as Record<string, object>;

  it('is GET :id/notes/:noteId/coverage-gaps under the admin class gate', () => {
    expect(meta('path', proto.getNoteCoverageGaps)).toBe(':id/notes/:noteId/coverage-gaps');
    expect(meta('method', proto.getNoteCoverageGaps)).toBe(0);
    expect(meta(API_KEY_FORBIDDEN, AdminConsultationHistoryController)).toBeTruthy();
    expect(allMeta(AdminConsultationHistoryController)).toContain('svc:admin:consultation-admin:manage');
    expect(allMeta(AdminConsultationHistoryController)).toContain('Consultation');
  });

  it('delegates on the admin plane', async () => {
    const history = { getNoteCoverageGaps: vi.fn().mockResolvedValue(RESULT) };
    const controller = new AdminConsultationHistoryController(history as never);
    await expect(controller.getNoteCoverageGaps('c-1', 'note-1')).resolves.toEqual(RESULT);
    expect(history.getNoteCoverageGaps).toHaveBeenCalledWith('c-1', 'note-1', { admin: true });
  });
});
