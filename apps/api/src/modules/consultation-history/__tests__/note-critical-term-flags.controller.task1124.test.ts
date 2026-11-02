/**
 * TASK-1124 AC-7 — `GET consultations/:id/notes/:noteId/critical-term-flags`: the report-read scopes
 * and the shared consultation read check before the service, on the business plane.
 */
import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ConsultationHistoryController } from '../consultation-history.controller';

const RESULT = { noteId: 'n1', consultationId: 'c1', available: true, counts: { flaggedLines: 0, flags: 0, transcriptFlags: 0 }, lines: [] };
const proto = ConsultationHistoryController.prototype as unknown as Record<string, object>;
const allMeta = (target: object) =>
  Reflect.getMetadataKeys(target)
    .map((key) => JSON.stringify(Reflect.getMetadata(key, target)))
    .join('|');

describe('TASK-1124 — the note flags route', () => {
  it('is a GET with the report-read scopes', () => {
    expect(Reflect.getMetadata('path', proto.getNoteCriticalTermFlags)).toBe(':id/notes/:noteId/critical-term-flags');
    expect(Reflect.getMetadata('method', proto.getNoteCriticalTermFlags)).toBe(0);
    const all = allMeta(proto.getNoteCriticalTermFlags);
    expect(all).toContain('consultation:report:read');
    expect(all).toContain('svc:consultation:report:read');
  });

  it('checks read access first, and never reaches the service when refused', async () => {
    const history = { getNoteCriticalTermFlags: vi.fn().mockResolvedValue(RESULT) };
    const refused = new ConsultationHistoryController(history as never, { assertRead: vi.fn().mockRejectedValue(new ForbiddenException()) } as never);
    await expect(refused.getNoteCriticalTermFlags('c1', 'n1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(history.getNoteCriticalTermFlags).not.toHaveBeenCalled();

    const allowed = new ConsultationHistoryController(history as never, { assertRead: vi.fn().mockResolvedValue(undefined) } as never);
    await expect(allowed.getNoteCriticalTermFlags('c1', 'n1')).resolves.toEqual(RESULT);
    expect(history.getNoteCriticalTermFlags).toHaveBeenCalledWith('c1', 'n1', { admin: false });
  });
});
