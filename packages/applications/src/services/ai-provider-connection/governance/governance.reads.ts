import { Inject, Injectable } from '@nestjs/common';
import {
  AiProviderConnectionActionEntity,
  AiProviderConnectionActionEntityMapper,
  AiProviderConnectionEntity,
  AiProviderConnectionRepository,
  CoreDatabaseService,
} from '@arcaai/domains';
import { GOVERNANCE_HISTORY_LIMIT } from './constants';

/**
 * TASK-1166 — the two PLATFORM-ADMIN reads governance needs.
 *
 * 1. A connection by (tenant, service, slug) that is ENABLED **or SUSPENDED** — the repository's
 *    `includeSuspended` option on the unscoped lane, so restore finds what suspend wrote.
 * 2. Another tenant's action history. `AiProviderConnectionActionRepository.findAll` runs on the
 *    tenant-scoped client, which injects the admin's WORKING tenant and misses the target's rows.
 *
 * Both run on the UNSCOPED base client with an explicit `tenantId` filter and map through the domain
 * mappers, so no Prisma model leaves this file. Only the governance service calls them, and only
 * for a SUPER_ADMIN caller; a tenant admin reads through the scoped repository.
 *
 * Follow-up: the history read belongs on `AiProviderConnectionActionRepository` as a `tx`-aware finder.
 */
@Injectable()
export class AiProviderConnectionGovernanceReads {
  constructor(
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    private readonly connectionRepository: AiProviderConnectionRepository,
  ) {}

  async findGovernedConnection(where: { tenantId: string; service: string; slug: string }): Promise<AiProviderConnectionEntity | null> {
    return this.connectionRepository.findByTenantServiceSlug(where.service, where.slug, where.tenantId, this.databaseService.baseClient, {
      includeSuspended: true,
    });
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
  private delegate(model: 'aiProviderConnectionAction'): any {
    return (this.databaseService.baseClient as unknown as Record<string, unknown>)[model];
  }
}
