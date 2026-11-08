import { Inject, Injectable } from '@nestjs/common';
import {
  AiProviderConnectionActionEntity,
  AiProviderConnectionActionEntityMapper,
  AiProviderConnectionEntity,
  AiProviderConnectionEntityMapper,
  CoreDatabaseService,
  ResourceStatusType,
} from '@arcaai/domains';
import { GOVERNANCE_HISTORY_LIMIT } from './constants';

/**
 * TASK-1166 — the two PLATFORM-ADMIN reads governance needs that the repositories do not offer yet.
 *
 * 1. A connection by (tenant, service, slug) that is ENABLED **or SUSPENDED**.
 *    `AiProviderConnectionRepository.findByTenantServiceSlug` answers ENABLED only, so a suspended row
 *    is invisible to it and restore could never find what suspend wrote.
 * 2. Another tenant's action history. `AiProviderConnectionActionRepository.findAll` runs on the
 *    tenant-scoped client, which injects the admin's WORKING tenant and misses the target's rows.
 *
 * Both run on the UNSCOPED base client with an explicit `tenantId` filter — the same lane
 * `AiProviderConnectionRepository.findOne` takes when it is handed `tx` — and both map through the
 * domain mappers, so no Prisma model leaves this file. Only the governance service calls them, and only
 * for a SUPER_ADMIN caller; a tenant admin reads through the scoped repository.
 *
 * INTEGRATION (orchestrator): these belong on the two repositories as
 * `findByTenantServiceSlugLive(…, tx)` and `findByTenantServiceSlug(…, tx)`. They live here only
 * because this lane was limited to new files.
 */
@Injectable()
export class AiProviderConnectionGovernanceReads {
  constructor(@Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService) {}

  async findGovernedConnection(where: { tenantId: string; service: string; slug: string }): Promise<AiProviderConnectionEntity | null> {
    const model = await this.delegate('aiProviderConnection').findFirst({
      where: { ...where, resourceStatus: { in: [ResourceStatusType.ENABLED, ResourceStatusType.SUSPENDED] } },
    });
    return model ? AiProviderConnectionEntityMapper.getInstance().toDomainEntity(model) : null;
  }

  async findActions(
    where: { tenantId: string; service?: string; connectionSlug?: string; connectionId?: string },
    limit: number = GOVERNANCE_HISTORY_LIMIT,
  ): Promise<AiProviderConnectionActionEntity[]> {
    const models = await this.delegate('aiProviderConnectionAction').findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: Math.min(Math.max(limit, 1), GOVERNANCE_HISTORY_LIMIT),
    });
    const mapper = AiProviderConnectionActionEntityMapper.getInstance();
    return (models as unknown[]).map((m) => mapper.toDomainEntity(m as never));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the base client's per-model delegates are untyped here
  private delegate(model: 'aiProviderConnection' | 'aiProviderConnectionAction'): any {
    return (this.databaseService.baseClient as unknown as Record<string, unknown>)[model];
  }
}
