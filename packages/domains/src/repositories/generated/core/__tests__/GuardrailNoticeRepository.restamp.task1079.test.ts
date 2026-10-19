/**
 * TASK-1079 G2 — a WARNING / UNVERIFIED notice re-raised by a NEWER run re-stamps the stored row's run.
 *
 * Guardrail keeps one id per finding for a non-block notice across a regenerate (no doubled banner,
 * an acknowledged finding stays acknowledged). The stored row, though, kept the FIRST run's `runId`;
 * after the regenerate that run is the consultation's `supersededRunId`, and `isSupersededRunWarning`
 * hid the current run's genuine warning. The re-raise now moves the row to the raising run (status
 * untouched, `_version` bumped). A BLOCK is never re-stamped — its run is the hold it parks — and
 * neither is a run-less (live path) row or a re-raise without a run.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GuardrailDirection, GuardrailNoticeStatus, GuardrailNoticeType } from '../../../../enums';

vi.mock('../../../../common/unitsOfWork/core', () => ({ CoreUnitOfWorkService: vi.fn() }));

const makeUow = (delegates: Record<string, unknown>) => ({ getDatabaseService: () => delegates });

async function notice(overrides: Record<string, unknown> = {}) {
  const { GuardrailNoticeFactory } = await import('../../../../factories/generated/core/GuardrailNoticeFactory');
  const { GuardrailNoticeEntityMapper } = await import('../../../../mappers');
  const draft = GuardrailNoticeFactory.CreateGuardrailNotice({
    tenantId: 't-1',
    consultationId: 'c-1',
    runId: 'run-2',
    nodeId: 'n_final',
    type: GuardrailNoticeType.WARNING,
    direction: GuardrailDirection.OUTBOUND,
    action: 'warn',
    checks: [{ checkId: 'pii_leak', category: 'full_name', severity: 'medium' }],
    itemIds: ['item-1'],
    messageKey: 'guardrail.warning.generic',
    severity: 'medium',
    policyVersion: 'pv-1',
    dedupeKey: 'n-1',
    ...overrides,
  } as never);
  const mapper = GuardrailNoticeEntityMapper.getInstance();
  return mapper.toDomainEntity({ ...(mapper.toPersistence(draft) as object), id: 'n-1' } as never);
}

describe('GuardrailNoticeRepository.upsertByDedupeKey — a re-raise from a newer run re-stamps the run', () => {
  let delegate: Record<string, ReturnType<typeof vi.fn>>;
  let repo: any;
  let stored: Record<string, unknown> | null;

  beforeEach(async () => {
    stored = null;
    delegate = {
      createMany: vi.fn().mockImplementation(async ({ data }) => {
        if (stored) return { count: 0 };
        stored = { ...data[0], version: 1 };
        return { count: 1 };
      }),
      findUnique: vi.fn().mockImplementation(async () => stored),
      updateMany: vi.fn().mockImplementation(async ({ where, data }) => {
        if (!stored || stored.runId !== where.runId) return { count: 0 };
        stored = { ...stored, runId: data.runId, nodeId: data.nodeId, version: (stored.version as number) + 1 };
        return { count: 1 };
      }),
    };
    const { GuardrailNoticeRepository } = await import('../GuardrailNoticeRepository');
    repo = new GuardrailNoticeRepository(makeUow({ guardrailNotice: delegate }) as never);
  });

  const storedRow = (overrides: Record<string, unknown>) => ({
    id: 'n-1',
    tenantId: 't-1',
    dedupeKey: 'n-1',
    consultationId: 'c-1',
    runId: 'run-1',
    nodeId: 'n_final',
    type: GuardrailNoticeType.WARNING,
    status: GuardrailNoticeStatus.OPEN,
    checks: [],
    itemIds: ['item-1'],
    version: 1,
    ...overrides,
  });

  it('an OPEN warning of run-1 re-raised by run-2 moves to run-2 (compare-and-set on the old run, version bumped)', async () => {
    stored = storedRow({});
    const { notice: saved, created } = await repo.upsertByDedupeKey(await notice());

    expect(created).toBe(false);
    expect(delegate.updateMany).toHaveBeenCalledWith({
      where: { tenantId: 't-1', dedupeKey: 'n-1', runId: 'run-1' },
      data: { runId: 'run-2', nodeId: 'n_final', version: { increment: 1 } },
    });
    expect(saved.runId).toBe('run-2');
    expect(saved.status).toBe(GuardrailNoticeStatus.OPEN);
  });

  it('an ACKNOWLEDGED identical finding stays acknowledged — only its run moves', async () => {
    stored = storedRow({ status: GuardrailNoticeStatus.ACKNOWLEDGED, acknowledgedBy: 'doc-1' });
    const { notice: saved } = await repo.upsertByDedupeKey(await notice());
    expect(saved.runId).toBe('run-2');
    expect(saved.status).toBe(GuardrailNoticeStatus.ACKNOWLEDGED);
  });

  it('an UNVERIFIED notice is re-stamped too', async () => {
    stored = storedRow({ type: GuardrailNoticeType.UNVERIFIED });
    const { notice: saved } = await repo.upsertByDedupeKey(await notice({ type: GuardrailNoticeType.UNVERIFIED }));
    expect(saved.runId).toBe('run-2');
  });

  it('a BLOCK is never re-stamped — its run is the hold it parks', async () => {
    stored = storedRow({ type: GuardrailNoticeType.BLOCKED });
    const { notice: saved } = await repo.upsertByDedupeKey(await notice({ type: GuardrailNoticeType.BLOCKED, action: 'block' }));
    expect(delegate.updateMany).not.toHaveBeenCalled();
    expect(saved.runId).toBe('run-1');
  });

  it('a run-less (live path) row, a re-raise without a run, and the same run are left alone', async () => {
    stored = storedRow({ runId: null });
    await repo.upsertByDedupeKey(await notice());
    stored = storedRow({});
    await repo.upsertByDedupeKey(await notice({ runId: null, nodeId: null }));
    stored = storedRow({ runId: 'run-2' });
    await repo.upsertByDedupeKey(await notice());
    expect(delegate.updateMany).not.toHaveBeenCalled();
  });

  it('a first raise inserts and never updates', async () => {
    const { created } = await repo.upsertByDedupeKey(await notice());
    expect(created).toBe(true);
    expect(delegate.updateMany).not.toHaveBeenCalled();
  });
});
