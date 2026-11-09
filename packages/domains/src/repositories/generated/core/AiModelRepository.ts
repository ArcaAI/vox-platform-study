import { Injectable } from '@nestjs/common';
import { Prisma } from '@arcaai/database';

import { Repository } from '../../../common';
import { AiModelEntityMapper } from '../../../mappers';
import { AiModelEntity } from '../../../entities';
import { AiModel } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { ResourceStatusType, ModelTaskType, AiModelSource, AiModelFormat, AiTaskKind } from '../../../enums';

/**
 * TASK-1166 OD-7 / OD-16 — the `AiRoutingPolicy` task key a platform-default election writes, per
 * task kind. The SYSTEM default row for that key IS the platform default; a kind absent here has no
 * platform-default election. Shared by the registry write (`AiModelService.setPlatformDefaultFor`),
 * the derived `isPlatformDefaultFor` response field and {@link AiModelRepository.findPlatformDefaultsFor}.
 */
export const PLATFORM_DEFAULT_TASK_KEY_BY_KIND: Readonly<Partial<Record<AiTaskKind, string>>> = Object.freeze({
  [AiTaskKind.TEXT_GENERATION]: 'text.generation',
  [AiTaskKind.SPEECH_TO_TEXT]: 'stt.transcribe',
  [AiTaskKind.TEXT_TO_SPEECH]: 'tts.synthesize',
});

/**
 * TASK-1166 OD-16 — every routing task key → its task kind, the READ side of `isPlatformDefaultFor`:
 * a model is the platform default for kind K when it holds a live SYSTEM default row for ANY key
 * mapping to K. Declared once in `@arcaai/database` (the seed needs it too, and cannot import this
 * package); re-exported here beside the WRITE-side map above.
 */
export { AI_TASK_KIND_BY_ROUTING_TASK_KEY } from '@arcaai/database';

@Injectable()
export class AiModelRepository extends Repository<AiModelEntity, AiModel> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'aiModel', AiModelEntityMapper.getInstance());
  }

  // ============================================
  // Custom Query Methods
  // ============================================

  /**
   * Find model by slug within a tenant.
   *
   * r2605 Finding A — when a transaction/base client is supplied the read is
   * routed through it (the cross-tenant base-client lane in
   * `AiTaskDefaultService`), so the tenant-scope extension never rewrites the
   * explicit tenant filter. Without `tx` behaviour is unchanged.
   */
  async findBySlug(tenantId: string, slug: string, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity | null> {
    const where = {
      tenantId,
      slug,
      resourceStatus: ResourceStatusType.ENABLED,
    };

    if (tx) {
      const model = await (tx as Record<string, any>).aiModel.findFirst({ where });
      return model ? AiModelEntityMapper.getInstance().toDomainEntity(model) : null;
    }

    try {
      return await this.findFirst({ filters: where });
    } catch {
      return null;
    }
  }

  /**
   * Every model DECLARED on one provider connection (TASK-890 §3.7a).
   *
   * `sourceConnectionId` is the PROVENANCE of a tenant-materialised BYO row:
   * set only by `AiProviderConnectionService.declareModels`, never by an admin
   * edit, and NULL on every SYSTEM row. The `tenantId` filter is explicit
   * rather than left to the scope extension because the caller may be a super
   * admin acting on another tenant through the base-client lane, where the
   * extension does not run — the same `tx` routing rule as `findBySlug`.
   */
  /**
   * A tenant's row under this slug, WHATEVER its `resourceStatus` — including a soft-deleted one.
   *
   * TASK-890 — `declareModels` withdraws a model by SOFT-DELETING it, and `(tenantId, slug)` is
   * unique across every status, so a tenant that removed a model and then declared it again hit a
   * raw `P2002` from the create path. The withdrawal is meant to be reversible: this is the read
   * that lets the declaration REVIVE the original row instead of racing its own tombstone.
   *
   * Deliberately unfiltered on `resourceStatus`, which is exactly why it takes the base/tx client
   * lane like `findBySlug` — the soft-delete extension would filter out the only row it is for.
   */
  async findBySlugIncludingDeleted(tenantId: string, slug: string, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity | null> {
    const delegate = tx ? (tx as Record<string, any>).aiModel : this.db;
    const model = await delegate.findFirst({ where: { tenantId, slug } });
    return model ? AiModelEntityMapper.getInstance().toDomainEntity(model) : null;
  }

  async findBySourceConnection(sourceConnectionId: string, tenantId: string, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity[]> {
    const where = {
      tenantId,
      sourceConnectionId,
      resourceStatus: ResourceStatusType.ENABLED,
    };

    if (tx) {
      const models = await (tx as Record<string, any>).aiModel.findMany({ where, orderBy: { createdAt: 'asc' } });
      return models.map((model: any) => AiModelEntityMapper.getInstance().toDomainEntity(model));
    }

    return this.findAll({ filters: where, sort: [{ createdAt: 'asc' }] } as any);
  }

  /** N-8: the enabled catalogue rows a built-in engine serves by provider name, tied to no connection. */
  async findEngineServed(provider: string, tenantId: string, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity[]> {
    const where = {
      tenantId,
      provider,
      sourceConnectionId: null,
      resourceStatus: ResourceStatusType.ENABLED,
    };

    if (tx) {
      const models = await (tx as Record<string, any>).aiModel.findMany({ where, orderBy: { createdAt: 'asc' } });
      return models.map((model: any) => AiModelEntityMapper.getInstance().toDomainEntity(model));
    }

    return this.findAll({ filters: where, sort: [{ createdAt: 'asc' }] } as any);
  }

  /**
   * Find a catalogue row by id, returning `null` rather than throwing.
   *
   * Same `tx` routing rule as `findBySlug`: with an explicit transaction / base
   * client the read bypasses the tenant-scope extension, so a super-admin lane
   * acting on a tenant other than its own working tenant still sees that
   * tenant's own rows. WITHOUT `tx` the extension resolves `tenantId IN
   * [caller, SYSTEM]`, which is the visibility a tenant-scoped caller should
   * have — so a foreign id is simply absent rather than forbidden.
   *
   * `null` instead of `DataNotFoundException` because the callers here decide
   * what an unresolvable id means: `AiRoutingPolicyService` turns it into a 404
   * (404-over-403), `resolveRefs` into "unresolved".
   */
  async findByIdOrNull(id: string, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity | null> {
    if (tx) {
      const model = await (tx as Record<string, any>).aiModel.findUnique({ where: { id } });
      return model ? AiModelEntityMapper.getInstance().toDomainEntity(model) : null;
    }
    try {
      return await this.findById(id);
    } catch {
      return null;
    }
  }

  /**
   * Find the catalog row a provider-native model id belongs to.
   *
   * Every TEXT caller resolves a request's `model` to `AiModel.sourceUri` — the id
   * the engine itself answers to — while `AiRuntimeProfile.modelSlug` is keyed by
   * the catalog `slug`. This is the translation between the two. Same routing
   * rule as `findBySlug`: an explicit `tx` bypasses the tenant-scope extension.
   */
  async findByProviderAndSourceUri(
    tenantId: string,
    provider: string,
    sourceUri: string,
    tx?: Prisma.TransactionClient | any,
  ): Promise<AiModelEntity | null> {
    const where = {
      tenantId,
      provider,
      sourceUri,
      resourceStatus: ResourceStatusType.ENABLED,
    };

    if (tx) {
      const model = await (tx as Record<string, any>).aiModel.findFirst({ where });
      return model ? AiModelEntityMapper.getInstance().toDomainEntity(model) : null;
    }

    try {
      return await this.findFirst({ filters: where });
    } catch {
      return null;
    }
  }

  /**
   * Find multiple models by slugs
   */
  async findBySlugs(tenantId: string, slugs: string[]): Promise<AiModelEntity[]> {
    const models = await (this as any).db.findMany({
      where: {
        tenantId,
        slug: { in: slugs },
        resourceStatus: ResourceStatusType.ENABLED,
      },
    });

    return models.map((model: AiModel) => (this as any)._mapper.toDomainEntity(model));
  }

  /**
   * Find models by task type
   */
  async findByTaskType(tenantId: string, taskType: ModelTaskType): Promise<AiModelEntity[]> {
    return this.findAll({
      filters: {
        tenantId,
        taskType,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      sort: [{ name: 'asc' }],
    });
  }

  /**
   * Find ENABLED models by task type WITHOUT pinning a tenant (r2605 Finding E).
   *
   * `AiModel` is a SYSTEM-shared read model: when NO `tenantId` filter is
   * supplied, the tenant-scope extension widens the read to
   * `tenantId IN [caller, SYSTEM]` (`mergeSharedReadTenantIntoWhere`), so a
   * tenant without cloned rows still sees the SYSTEM catalog. Do NOT pass an
   * explicit `{ in: [...] }` here — the extension's strict-equality guard
   * throws on non-string `tenantId` values. The legacy `findByTaskType`
   * (exact-tenant pin) stays untouched for its existing callers.
   */
  async findByTaskTypeSharedRead(taskType: ModelTaskType, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity[]> {
    const args = {
      where: {
        taskType,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      orderBy: { name: 'asc' as const },
    };
    const delegate = tx ? (tx as Record<string, any>).aiModel : (this as any).db;
    const models = await delegate.findMany(args);
    return models.map((model: AiModel) => AiModelEntityMapper.getInstance().toDomainEntity(model));
  }

  /**
   * Registry rows elected as the platform default for `kind` (TASK-1166 OD-16).
   *
   * The election is the `tenantId` tier's `AiRoutingPolicy` default row (OD-7) for the kind's
   * election key ({@link PLATFORM_DEFAULT_TASK_KEY_BY_KIND}); the `AiModel.isPlatformDefaultFor`
   * column it used to read is gone. A kind with no election key has no platform default: `[]`.
   * Only ENABLED models qualify; the partial unique index keeps it to at most one row. Routed
   * through `tx` when the caller is on the cross-tenant base-client lane.
   */
  async findPlatformDefaultsFor(tenantId: string, kind: AiTaskKind, tx?: Prisma.TransactionClient | any): Promise<AiModelEntity[]> {
    const taskKey = PLATFORM_DEFAULT_TASK_KEY_BY_KIND[kind];
    if (!taskKey) return [];
    const args = {
      where: {
        tenantId,
        resourceStatus: ResourceStatusType.ENABLED,
        routingPolicies: {
          some: { tenantId, taskKey, isDefault: true, resourceStatus: { not: ResourceStatusType.DELETED } },
        },
      },
      orderBy: { name: 'asc' as const },
    };
    const delegate = tx ? (tx as Record<string, any>).aiModel : (this as any).db;
    const models = await delegate.findMany(args);
    return models.map((model: AiModel) => AiModelEntityMapper.getInstance().toDomainEntity(model));
  }

  /**
   * Find all ASR models
   */
  async findAsrModels(tenantId: string): Promise<AiModelEntity[]> {
    return this.findByTaskType(tenantId, ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION);
  }

  /**
   * Find all VAD models
   */
  async findVadModels(tenantId: string): Promise<AiModelEntity[]> {
    return this.findByTaskType(tenantId, ModelTaskType.VOICE_ACTIVITY_DETECTION);
  }

  /**
   * Find models by source
   */
  async findBySource(tenantId: string, source: AiModelSource): Promise<AiModelEntity[]> {
    return this.findAll({
      filters: {
        tenantId,
        source,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      sort: [{ name: 'asc' }],
    });
  }

  /**
   * Find models by format
   */
  async findByFormat(tenantId: string, format: AiModelFormat): Promise<AiModelEntity[]> {
    return this.findAll({
      filters: {
        tenantId,
        format,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      sort: [{ name: 'asc' }],
    });
  }

  /**
   * Check if slug is unique within tenant
   */
  async isSlugUnique(tenantId: string, slug: string, excludeId?: string): Promise<boolean> {
    const existing = await this.findBySlug(tenantId, slug);
    if (!existing) return true;
    if (excludeId && existing.id === excludeId) return true;
    return false;
  }

  /**
   * Find all enabled models for a tenant
   */
  async findEnabledModels(tenantId: string): Promise<AiModelEntity[]> {
    return this.findAll({
      filters: {
        tenantId,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      sort: [{ name: 'asc' }],
    });
  }

  /**
   * Find models by tags
   */
  async findByTags(tenantId: string, tags: string[]): Promise<AiModelEntity[]> {
    const models = await (this as any).db.findMany({
      where: {
        tenantId,
        resourceStatus: ResourceStatusType.ENABLED,
        tags: {
          hasSome: tags,
        },
      },
      orderBy: { name: 'asc' },
    });

    return models.map((model: AiModel) => (this as any)._mapper.toDomainEntity(model));
  }
}
