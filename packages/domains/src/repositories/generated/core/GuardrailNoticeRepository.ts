import { Injectable } from '@nestjs/common';
import { Prisma } from '@arcaai/database';

import { Repository } from '../../../common';
import { removeNullValues } from '../../../common/removeNullValues';
import { GuardrailNoticeEntityMapper } from '../../../mappers';
import { GuardrailNoticeEntity } from '../../../entities';
import { GuardrailNotice } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { GuardrailNoticeStatus, GuardrailNoticeType } from '../../../enums';

/** Outcome of {@link GuardrailNoticeRepository.upsertByDedupeKey}. */
export interface GuardrailNoticeUpsertResult {
  /** The stored notice: the new row, or the one already raised under the dedupe key. */
  notice: GuardrailNoticeEntity;
  /** `true` only when this call inserted the row — emit the client notice only then. */
  created: boolean;
}

/**
 * TASK-1050 — the standard client notices (§9.7.3). No soft delete: a notice
 * moves OPEN → ACKNOWLEDGED → RESOLVED through its own `status`. OCC-written:
 * acknowledge / resolve go through `updateWithVersion`.
 */
@Injectable()
export class GuardrailNoticeRepository extends Repository<GuardrailNoticeEntity, GuardrailNotice> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'guardrailNotice', GuardrailNoticeEntityMapper.getInstance());
  }

  /**
   * Insert the notice unless one with the same `(tenantId, dedupeKey)` exists.
   * A repeat raise returns the stored row — an acknowledged or resolved notice
   * is never reset to OPEN by the next live-summary re-screen. The one write a
   * repeat raise makes: a WARNING / UNVERIFIED row re-raised by a newer run is
   * re-stamped with that run (TASK-1079 G2, {@link shouldRestampRun}).
   *
   * `created` comes from the INSERT's row count (`ON CONFLICT DO NOTHING`), never
   * from comparing ids: notice ids are deterministic (sha256(tenantId|dedupeKey),
   * or the producer's own id that is also its dedupe key), so a re-raise always
   * carries the stored row's id (TASK-1059 RC-8). Race-free: of two concurrent
   * raises exactly one inserts.
   */
  async upsertByDedupeKey(entity: GuardrailNoticeEntity, tx?: Prisma.TransactionClient | any): Promise<GuardrailNoticeUpsertResult> {
    const delegate = tx ? (tx as Record<string, any>).guardrailNotice : (this as any).db;
    const mapper = (this as any)._mapper as GuardrailNoticeEntityMapper;
    const create = removeNullValues(mapper.toPersistence(entity)) as Record<string, unknown>;
    const { count } = await delegate.createMany({ data: [create], skipDuplicates: true });
    const where = { tenantId_dedupeKey: { tenantId: entity.tenantId, dedupeKey: entity.dedupeKey } };
    let model = await delegate.findUnique({ where });
    if (count === 0 && model && this.shouldRestampRun(entity, model)) {
      // Compare-and-set on the run it was read with: a concurrent re-stamp simply wins.
      await delegate.updateMany({
        where: { tenantId: entity.tenantId, dedupeKey: entity.dedupeKey, runId: model.runId },
        data: { runId: entity.runId, nodeId: entity.nodeId ?? null, version: { increment: 1 } },
      });
      model = await delegate.findUnique({ where });
    }
    return { notice: mapper.toDomainEntity(model), created: count > 0 };
  }

  /**
   * TASK-1079 G2 — a WARNING / UNVERIFIED notice re-raised by a NEWER run moves to that run.
   *
   * Guardrail keeps ONE id per finding for a non-block notice across a regenerate (no doubled
   * banner; an acknowledged finding stays acknowledged), so the re-raise lands on the row the first
   * run stored. Left on that run, the row reads as a superseded run's warning
   * (`isSupersededRunWarning`) and the current run's genuine warning disappears. Only the run moves
   * — status, acknowledgement and resolution are untouched. Never for a BLOCK (its run is the hold
   * it parks — TASK-1072), a run-less (live path) row, or a re-raise that names no run.
   */
  private shouldRestampRun(entity: GuardrailNoticeEntity, model: GuardrailNotice): boolean {
    if (String(entity.type) === GuardrailNoticeType.BLOCKED || String(model.type) === GuardrailNoticeType.BLOCKED) return false;
    return Boolean(entity.runId) && Boolean(model.runId) && model.runId !== entity.runId;
  }

  /** The consultation's OPEN notices, oldest first. */
  async findOpenByConsultation(tenantId: string, consultationId: string): Promise<GuardrailNoticeEntity[]> {
    const models = await (this as any).db.findMany({
      where: { tenantId, consultationId, status: GuardrailNoticeStatus.OPEN },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return models.map((model: GuardrailNotice) => (this as any)._mapper.toDomainEntity(model));
  }
}
