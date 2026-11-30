/* eslint-disable @typescript-eslint/no-explicit-any */
import { Injectable } from '@nestjs/common';
import { Prisma } from '@arcaai/database';

import { Repository } from '../../../common';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { InferenceEngineEntity } from '../../../entities';
import { ResourceStatusType } from '../../../enums';
import { InferenceEngineEntityMapper } from '../../../mappers';
import { InferenceEngine } from '../../../models';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/** TASK-1188 P2-OD-3 — the three machine-written status columns, written by `writeStatus`. */
export interface InferenceEngineStatusWrite {
  status: string;
  statusChangedAt: Date | null;
  statusDetail: Record<string, unknown>;
}

/**
 * TASK-1188 C-1 — the SYSTEM engine registry.
 *
 * Every read pins `tenantId = SYSTEM`: an engine is platform configuration, never tenant-owned
 * (P2-OD-1). `InferenceEngine` is a SYSTEM-shared read model, so the tenant-scope extension lets
 * the extended client read it from any tenant context; a caller that holds the unscoped base client
 * (a platform-admin write, the scheduled probe) passes it as `tx` and the same filter applies.
 * Soft-deleted rows are never returned. RETIRED is a STATUS, not a deletion, so list reads say
 * explicitly whether they include it.
 */
@Injectable()
export class InferenceEngineRepository extends Repository<InferenceEngineEntity, InferenceEngine> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'inferenceEngine', InferenceEngineEntityMapper.getInstance());
  }

  private delegate(tx?: Prisma.TransactionClient | any): any {
    return tx ? (tx as Record<string, any>).inferenceEngine : this.db;
  }

  private toEntity(row: InferenceEngine | null): InferenceEngineEntity | null {
    return row ? InferenceEngineEntityMapper.getInstance().toDomainEntity(row) : null;
  }

  /** The live engine named `slug`, or null. */
  async findBySlug(slug: string, tx?: Prisma.TransactionClient | any): Promise<InferenceEngineEntity | null> {
    const row = await this.delegate(tx).findFirst({
      where: { tenantId: SYSTEM_TENANT_ID, slug, resourceStatus: { not: ResourceStatusType.DELETED } },
    });
    return this.toEntity(row);
  }

  /** The live engine with this id, or null (no throw: the caller decides 404 wording). */
  async findLiveById(id: string, tx?: Prisma.TransactionClient | any): Promise<InferenceEngineEntity | null> {
    const row = await this.delegate(tx).findFirst({
      where: { id, tenantId: SYSTEM_TENANT_ID, resourceStatus: { not: ResourceStatusType.DELETED } },
    });
    return this.toEntity(row);
  }

  /** The engine that owns `connectionId` (1:1), or null. */
  async findByConnectionId(connectionId: string, tx?: Prisma.TransactionClient | any): Promise<InferenceEngineEntity | null> {
    const row = await this.delegate(tx).findFirst({
      where: { connectionId, tenantId: SYSTEM_TENANT_ID, resourceStatus: { not: ResourceStatusType.DELETED } },
    });
    return this.toEntity(row);
  }

  /** The engines owning any of `connectionIds`, in ONE query (the probe sweep's batch read). */
  async findByConnectionIds(connectionIds: string[], tx?: Prisma.TransactionClient | any): Promise<InferenceEngineEntity[]> {
    if (connectionIds.length === 0) return [];
    const rows = await this.delegate(tx).findMany({
      where: { connectionId: { in: connectionIds }, tenantId: SYSTEM_TENANT_ID, resourceStatus: { not: ResourceStatusType.DELETED } },
    });
    return (rows as InferenceEngine[]).map((row) => this.toEntity(row)!);
  }

  /** Every live engine, slug order. `excludeStatuses` drops e.g. RETIRED for the console list (OD-7). */
  async findAllEngines(options: { excludeStatuses?: string[] } = {}, tx?: Prisma.TransactionClient | any): Promise<InferenceEngineEntity[]> {
    const where: Record<string, unknown> = { tenantId: SYSTEM_TENANT_ID, resourceStatus: { not: ResourceStatusType.DELETED } };
    if (options.excludeStatuses && options.excludeStatuses.length > 0) where.status = { notIn: options.excludeStatuses };
    const rows = await this.delegate(tx).findMany({ where, orderBy: [{ slug: 'asc' }] });
    return (rows as InferenceEngine[]).map((row) => this.toEntity(row)!);
  }

  /**
   * The probe's write: the three status columns only. Neither `_version` nor `updatedAt` moves —
   * health is machine-written state, and bumping `_version` would make every sweep invalidate an
   * admin's If-Match on an unrelated edit (the `AiProviderConnectionRepository.writeHealth` rule).
   * A RETIRED row is never touched, enforced in the statement itself.
   */
  async writeStatus(id: string, write: InferenceEngineStatusWrite, tx?: Prisma.TransactionClient | any): Promise<number> {
    const client = (tx ?? this.unitOfWorkService.getDatabaseService()) as { $executeRaw: (query: Prisma.Sql) => Promise<number> };
    const changedAt = write.statusChangedAt ? Prisma.sql`${write.statusChangedAt.toISOString()}::timestamp(3)` : Prisma.sql`"statusChangedAt"`;
    return client.$executeRaw(Prisma.sql`
      UPDATE "core"."InferenceEngine"
         SET "status" = ${write.status},
             "statusChangedAt" = ${changedAt},
             "statusDetail" = ${JSON.stringify(write.statusDetail)}::jsonb
       WHERE "id" = ${id}
         AND "status" <> 'RETIRED'
    `);
  }
}
