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

/** Prisma's unique-constraint violation — on Tag, only `Tag_tenantId_resource_key_unique` can raise it. */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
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
   * The `upsert` is NOT atomic here: the tenant-scope extension merges `tenantId` into its `where`,
   * which stops Prisma from issuing a native `INSERT … ON CONFLICT`, so it runs read-then-insert.
   * Two concurrent FIRST writers can therefore both miss the row; the unique key
   * `Tag_tenantId_resource_key_unique` still guarantees ONE row, and the loser's `P2002` is caught
   * and retried as an UPDATE of the row the winner created (`created: false`, `previous` = the
   * winner). The Tag table has no other unique key a P2002 could come from (`id` is a generated
   * uuid). Any other failure is rethrown.
   *
   * The pre-read (by the key alone, so a soft-deleted row is seen and RE-ENABLED) exists only to
   * tell the caller which sys-event to broadcast and what the previous value was.
   */
  async upsertByKey(
    key: TagResourceKey,
    values: { tagValue: string; metaData?: Record<string, unknown> | null; actorUserId?: string | null },
  ): Promise<{ tag: TagEntity; record: TagRecord; created: boolean; previous: TagRecord | null }> {
    const existing = await this.db.findFirst({ where: key });
    let previous = existing ? toRecord(existing) : null;
    const metaData = values.metaData ?? undefined;
    const where = { Tag_tenantId_resource_key_unique: key };
    const update = {
      tagValue: values.tagValue,
      ...(metaData !== undefined ? { metaData } : {}),
      resourceStatus: ResourceStatusType.ENABLED,
      version: { increment: 1 },
      ...(values.actorUserId ? { updatedBy: values.actorUserId } : {}),
    };
    let created: boolean;
    let model: Record<string, any>;
    try {
      model = await this.db.upsert({
        where,
        create: {
          ...key,
          tagValue: values.tagValue,
          ...(metaData !== undefined ? { metaData } : {}),
          ...(values.actorUserId ? { createdBy: values.actorUserId } : {}),
        },
        update,
      });
      // A create leaves `version` at its default 1; an update increments it. With no pre-read row,
      // a version > 1 means another writer inserted between our pre-read and Prisma's own read.
      created = !existing && (model.version ?? 1) === 1;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Lost the insert race: the row exists now. Read the winner (for `previous`), then update it.
      const winner = await this.db.findFirst({ where: key });
      previous = winner ? toRecord(winner) : previous;
      created = false;
      model = await this.db.update({ where, data: update });
    }
    return { tag: (this as any)._mapper.toDomainEntity(model), record: toRecord(model), created, previous };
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
