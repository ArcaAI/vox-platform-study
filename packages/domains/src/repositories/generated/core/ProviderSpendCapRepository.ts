import { Injectable } from '@nestjs/common';

import { Repository } from '../../../common';
import { ProviderSpendCapEntityMapper } from '../../../mappers';
import { ProviderSpendCapEntity } from '../../../entities';
import { ProviderSpendCap } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { ResourceStatusType } from '../../../enums';

/**
 * TASK-1188 C-4 — a tenant's monthly caps on platform-funded provider spend. Tenant-scoped through the
 * extended client (the capped tenant owns the row) and never widened to SYSTEM: a cap is never a
 * platform default.
 */
@Injectable()
export class ProviderSpendCapRepository extends Repository<ProviderSpendCapEntity, ProviderSpendCap> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'providerSpendCap', ProviderSpendCapEntityMapper.getInstance());
  }

  /** The tenant's ENABLED caps, in ONE query (what the eligibility gate and the notices read). */
  async findEnabledByTenant(tenantId: string): Promise<ProviderSpendCapEntity[]> {
    return this.findAll({
      filters: { tenantId, resourceStatus: ResourceStatusType.ENABLED },
      sort: [{ createdAt: 'asc' }],
    } as never);
  }

  /**
   * The row holding `(tenant, service, provider, connectionId)`, whatever its status. A soft-deleted
   * row still owns its key in the unique index, so a re-create restores it instead of colliding.
   * `connectionId` null matches the provider-wide row (NULLs are distinct in the index, so the service
   * keeps that one unique).
   */
  async findByKey(tenantId: string, service: string, provider: string, connectionId: string | null): Promise<ProviderSpendCapEntity | null> {
    const rows = await this.findAll({ filters: { tenantId, service, provider, connectionId }, sort: [{ createdAt: 'asc' }] } as never);
    const live = rows.find((row) => row.resourceStatus !== ResourceStatusType.DELETED);
    return live ?? rows[0] ?? null;
  }

  /**
   * The guarded write behind the 80 % / 100 % notices: records `pct` for `period` ONLY when nothing
   * at or above `pct` is recorded for that period yet. Two concurrent callers race on one row-level
   * UPDATE and exactly one sees `true`, so a notice is sent once per cap per threshold per month.
   *
   * Deliberately does NOT bump `_version`: this is notice bookkeeping, and a bump would turn an admin's
   * concurrent PATCH (If-Match) into a spurious 412.
   */
  async claimNotice(id: string, period: string, pct: number): Promise<boolean> {
    const result = await this.db.updateMany({
      where: {
        id,
        OR: [{ lastNotifiedPeriod: null }, { lastNotifiedPeriod: { not: period } }, { lastNotifiedPct: null }, { lastNotifiedPct: { lt: pct } }],
      },
      data: { lastNotifiedPct: pct, lastNotifiedPeriod: period },
    });
    return (result?.count ?? 0) > 0;
  }
}
