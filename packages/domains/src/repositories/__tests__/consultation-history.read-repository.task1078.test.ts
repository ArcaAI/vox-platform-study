/** TASK-1078 — the activity page read narrows by item ids and by guardrail marker. */
import { describe, expect, it, vi } from 'vitest';
import { ConsultationHistoryReadRepository } from '../consultation-history.read-repository';

function makeRepository() {
  const findMany = vi.fn(async () => []);
  const repository = new ConsultationHistoryReadRepository({ getDatabaseService: () => ({ contextItem: { findMany } }) } as never);
  return { repository, findMany };
}

describe('ConsultationHistoryReadRepository.pageItems — TASK-1078 filters', () => {
  it('adds `id in` and `guardrailStatus in` clauses', async () => {
    const { repository, findMany } = makeRepository();
    await repository.pageItems({
      tenantId: 't',
      consultationId: 'c',
      after: null,
      take: 10,
      ids: ['a', 'b'],
      guardrailStatuses: ['BLOCKED', 'WITHHELD'],
    });
    const where = (findMany.mock.calls[0] as unknown as [{ where: { AND: unknown[] } }])[0].where.AND;
    expect(where).toEqual(expect.arrayContaining([{ id: { in: ['a', 'b'] } }, { guardrailStatus: { in: ['BLOCKED', 'WITHHELD'] } }]));
  });

  it('adds neither clause when the filters are absent', async () => {
    const { repository, findMany } = makeRepository();
    await repository.pageItems({ tenantId: 't', consultationId: 'c', after: null, take: 10 });
    const where = (findMany.mock.calls[0] as unknown as [{ where: { AND: Record<string, unknown>[] } }])[0].where.AND;
    expect(where.some((clause) => 'id' in clause || 'guardrailStatus' in clause)).toBe(false);
  });
});
