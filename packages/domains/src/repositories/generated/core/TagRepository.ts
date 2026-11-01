import { Injectable } from '@nestjs/common';

import { Repository } from '../../../common';
import { TagEntityMapper } from '../../../mappers';
import { TagEntity } from '../../../entities';
import { Tag } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { ResourceStatusType } from '../../../enums';

/** The `Tag_tenantId_resource_key_unique` key: at most ONE tag per (tenant, resource, key). */
export interface TagResourceKey {
  tenantId: string;
  resourceTypeName: string;
  resourceId: string;
  tagKey: string;
}

/**
 * A Tag row as stored, INCLUDING `metaData` — which `TagEntity` does not carry (`BaseEntity` drops
 * it), and which the keyed reads below exist to return (the EMR-sync tag keeps `syncedAt`,
 * `externalRef` and the actor there).
 */
export interface TagRecord {
  id: string;
  tenantId: string;
  resourceTypeName: string | null;
  resourceId: string | null;
  tagKey: string | null;
  tagValue: string;
  metaData: Record<string, unknown> | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

function toRecord(model: Record<string, any>): TagRecord {
  return {
    id: model.id,
    tenantId: model.tenantId,
    resourceTypeName: model.resourceTypeName ?? null,
    resourceId: model.resourceId ?? null,
    tagKey: model.tagKey ?? null,
    tagValue: model.tagValue,
    metaData: model.metaData && typeof model.metaData === 'object' ? (model.metaData as Record<string, unknown>) : null,
    version: model.version ?? 1,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  };
}

@Injectable()
export class TagRepository extends Repository<TagEntity, Tag> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'tag', TagEntityMapper.getInstance(), undefined, ['tagKey', 'tagValue', 'description']);
  }

  /**
   * TASK-1103 (OD-5) — write the ONE tag of a (resource, key), creating it or replacing its value.
   *
   * The write is a single atomic `upsert` on the unique key, so two concurrent writers cannot
   * produce two rows. The pre-read (by the key alone, so a soft-deleted row is seen and RE-ENABLED)
   * exists only to tell the caller which sys-event to broadcast and what the previous value was.
   */
  async upsertByKey(
    key: TagResourceKey,
    values: { tagValue: string; metaData?: Record<string, unknown> | null; actorUserId?: string | null },
  ): Promise<{ tag: TagEntity; record: TagRecord; created: boolean; previous: TagRecord | null }> {
    const existing = await this.db.findFirst({ where: key });
    const previous = existing ? toRecord(existing) : null;
    const metaData = values.metaData ?? undefined;
    const model = await this.db.upsert({
      where: { Tag_tenantId_resource_key_unique: key },
      create: {
        ...key,
        tagValue: values.tagValue,
        ...(metaData !== undefined ? { metaData } : {}),
        ...(values.actorUserId ? { createdBy: values.actorUserId } : {}),
      },
      update: {
        tagValue: values.tagValue,
        ...(metaData !== undefined ? { metaData } : {}),
        resourceStatus: ResourceStatusType.ENABLED,
        version: { increment: 1 },
        ...(values.actorUserId ? { updatedBy: values.actorUserId } : {}),
      },
    });
    return { tag: (this as any)._mapper.toDomainEntity(model), record: toRecord(model), created: !existing, previous };
  }

  /** TASK-1103 — every ENABLED tag of a set of resources (optionally under a key prefix), in ONE read. */
  async findByResourceIds(params: {
    tenantId: string;
    resourceTypeName: string;
    resourceIds: string[];
    tagKeyPrefix?: string;
  }): Promise<TagRecord[]> {
    const { tenantId, resourceTypeName, resourceIds, tagKeyPrefix } = params;
    if (resourceIds.length === 0) return [];
    const models = await this.db.findMany({
      where: {
        tenantId,
        resourceTypeName,
        resourceId: { in: resourceIds },
        ...(tagKeyPrefix ? { tagKey: { startsWith: tagKeyPrefix } } : {}),
        resourceStatus: ResourceStatusType.ENABLED,
      },
    });
    return models.map((model: Tag) => toRecord(model as unknown as Record<string, any>));
  }
}
