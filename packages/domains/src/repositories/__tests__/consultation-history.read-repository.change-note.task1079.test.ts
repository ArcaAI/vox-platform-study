/**
 * TASK-1079 round 9 — a version's human-readable change note (`metaData.changeNote`, written by the
 * FULL_TRANSCRIPT rebuild) reaches the history read side as `changeNote`; the rest of the version
 * metadata never leaves the repository.
 */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationHistoryReadRepository } from '../consultation-history.read-repository';

const at = new Date('2026-10-05T10:00:00.000Z');

function makeRepository(rows: Array<Record<string, unknown>>) {
  const db = { contextItemVersion: { findMany: vi.fn(async () => rows) } };
  return { repository: new ConsultationHistoryReadRepository({ getDatabaseService: () => db } as never), db };
}

describe('ConsultationHistoryReadRepository.listVersionMeta — change note (TASK-1079 r9)', () => {
  it('selects the version metadata and surfaces only its changeNote (null when absent or not a string)', async () => {
    const { repository, db } = makeRepository([
      {
        contextItemId: 'ft',
        versionNumber: 1,
        changeSource: 'ai',
        changedBy: 'system',
        changeReason: 'stt_session_final',
        createdAt: at,
        metaData: { changeNote: 'Encounter 1 transcript', sttRunKey: 'stt:a::0' },
      },
      {
        contextItemId: 'ft',
        versionNumber: 2,
        changeSource: 'ai',
        changedBy: 'system',
        changeReason: 'stt_session_final',
        createdAt: at,
        metaData: { changeNote: 'Append 2nd encounter transcript' },
      },
      { contextItemId: 'note', versionNumber: 1, changeSource: 'ai', changedBy: 'system', changeReason: null, createdAt: at, metaData: null },
      {
        contextItemId: 'note',
        versionNumber: 2,
        changeSource: 'manual',
        changedBy: 'u',
        changeReason: null,
        createdAt: at,
        metaData: { changeNote: 42 },
      },
    ]);

    const metas = await repository.listVersionMeta('t', ['ft', 'note']);

    const call = (db.contextItemVersion.findMany.mock.calls[0] as unknown as [{ select: Record<string, boolean> }])[0];
    expect(call.select).toMatchObject({ metaData: true, changeReason: true });
    expect(call.select).not.toHaveProperty('encryptedContent');
    expect(metas.map((m) => [m.contextItemId, m.versionNumber, m.changeNote])).toEqual([
      ['ft', 1, 'Encounter 1 transcript'],
      ['ft', 2, 'Append 2nd encounter transcript'],
      ['note', 1, null],
      ['note', 2, null],
    ]);
    for (const meta of metas) expect(meta).not.toHaveProperty('metaData');
  });
});
