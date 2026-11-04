/**
 * AiInferenceAttemptRepository — the append-only attempt record: a re-delivered
 * batch converges on the same rows through `idempotencyKey`, and the row writes
 * none of the columns the database owns.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

const makeUow = (delegates: Record<string, unknown>) => ({ getDatabaseService: () => delegates });

async function attempt(overrides: Record<string, unknown> = {}) {
  const { AiInferenceAttemptFactory } = await import('../../../../factories/generated/core/AiInferenceAttemptFactory');
  return AiInferenceAttemptFactory.CreateAiInferenceAttempt({
    tenantId: 't-1',
    idempotencyKey: 'key-1',
    requestId: 'req-1',
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai-compatible',
    startedAt: new Date('2026-11-04T10:00:00Z'),
    status: 'ok',
    requestBytes: 3_000_000_000n,
    ...overrides,
  } as never);
}

describe('AiInferenceAttemptRepository', () => {
  let delegate: Record<string, ReturnType<typeof vi.fn>>;
  let repo: any;

  beforeEach(async () => {
    delegate = { createMany: vi.fn().mockResolvedValue({ count: 1 }) };
    const { AiInferenceAttemptRepository } = await import('../AiInferenceAttemptRepository');
    repo = new AiInferenceAttemptRepository(makeUow({ aiInferenceAttempt: delegate }) as never);
  });

  it('appends with skipDuplicates and returns how many rows were new', async () => {
    const result = await repo.appendMany([await attempt(), await attempt({ idempotencyKey: 'key-2' })]);

    expect(result).toEqual({ inserted: 1, duplicates: 1 });
    expect(delegate.createMany.mock.calls[0][0].skipDuplicates).toBe(true);
  });

  it('writes the row without the columns it must not own', async () => {
    await repo.appendMany([await attempt()]);

    const [row] = delegate.createMany.mock.calls[0][0].data;
    expect(row).toMatchObject({ tenantId: 't-1', idempotencyKey: 'key-1', requestBytes: 3_000_000_000n, tier: 1 });
    for (const absent of ['version', 'resourceStatus', 'resourceStatusUpdatedAt', 'resourceStatusUpdatedBy']) {
      expect(row).not.toHaveProperty(absent);
    }
  });

  it('does not touch the database for an empty batch', async () => {
    expect(await repo.appendMany([])).toEqual({ inserted: 0, duplicates: 0 });
    expect(delegate.createMany).not.toHaveBeenCalled();
  });

  it('refuses the soft-delete lifecycle', async () => {
    await expect(repo.softDelete('id-1')).rejects.toThrow();
  });
});

describe('AiInferenceAttemptEntity', () => {
  it.each(['idempotencyKey', 'requestId', 'candidateKind', 'service', 'operation', 'provider', 'status', 'startedAt'])(
    'requires %s',
    async (field) => {
      const entity = await attempt({ [field]: undefined });
      expect(() => entity.validate()).toThrow(field);
    },
  );
});
