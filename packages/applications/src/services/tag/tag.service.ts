import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ResourceType, SysEventType, EntityId, TagEntity, TagFactory, TagRepository, type TagRecord, type TagResourceKey } from '@arcaai/domains';
import { InternalServerErrorException, ArgumentInvalidException } from '@arcaai/exceptions';
import { ITagService } from './ITagService';
import { CreateTagRequest, UpdateTagRequest } from './dto';
import { BaseService, FetchResponse, PaginatedQuery, withFormattedCountProps, withFormattedPaginatedProps } from '../../common';
import { IActiveUserContext } from '../../interfaces';

/**
 * Model-aware filter coercion:
 * `version` → number, `createdAt` → Date, `resourceStatus` → member-validated
 * enum, `metaData` → JSON-path support; String columns (tagValue, …) are
 * never mangled.
 */
const TAG_FILTER_MODEL = 'Tag';

@Injectable()
export class TagService extends BaseService implements ITagService {
  constructor(
    private readonly tagRepository: TagRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.Tag);
  }

  async create(request: CreateTagRequest): Promise<TagEntity> {
    const newTag = TagFactory.CreateTag({
      ...request,
      tenantId: request.tenantId,
      createdBy: this.requestUser?.id,
    });

    const tag = await this.tagRepository.create(newTag);

    if (!tag) {
      throw new InternalServerErrorException(`Failed to create TagEntity: ${request}`);
    }

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: tag.id,
      createdAt: tag.createdAt,
      data: tag.toObject() as object,
    });
    return tag;
  }

  /**
   * TASK-1103 (OD-5) — write the ONE tag of a (resource, key): created the first time, its value
   * replaced after (re-enabled if it had been soft-deleted). The key is server-built by the caller,
   * never taken from a request body. Broadcasts `ResourceCreated` or `ResourceUpdated`.
   */
  async upsertByKey(
    key: TagResourceKey,
    values: { tagValue: string; metaData?: Record<string, unknown> | null },
  ): Promise<{ tag: TagEntity; record: TagRecord; created: boolean }> {
    const { tag, record, created, previous } = await this.tagRepository.upsertByKey(key, { ...values, actorUserId: this.requestUser?.id ?? null });
    const data = { resourceTypeName: key.resourceTypeName, resourceId: key.resourceId, tagKey: key.tagKey, tagValue: record.tagValue };

    if (created) {
      this.broadcastSysEvent(SysEventType.ResourceCreated, { resourceId: tag.id, createdAt: record.createdAt, data });
    } else {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: tag.id,
        data,
        previousData: previous ? { tagKey: previous.tagKey, tagValue: previous.tagValue } : undefined,
      });
    }
    return { tag, record, created };
  }

  /**
   * Fetch all (non-deleted) tags attached to a specific resource
   * (e.g. resourceTypeName='ContextItem', resourceId=<summary context item id>),
   * scoped to the caller's tenant.
   */
  async fetchByResource(resourceTypeName: string, resourceId: string): Promise<TagEntity[]> {
    const tags = await this.tagRepository.findAll({
      where: {
        resourceTypeName,
        resourceId,
        ...(this.tenantId ? { tenantId: this.tenantId } : {}),
      },
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        resourceTypeName,
        resourceId,
        items: tags.map((tag: TagEntity) => tag.id),
      },
    });

    return tags;
  }

  async fetchAll(props: PaginatedQuery): Promise<FetchResponse<TagEntity>> {
    const { limit, page } = props;
    const tags = await this.tagRepository.findAll(withFormattedPaginatedProps(props, TAG_FILTER_MODEL));

    const count = await this.tagRepository.count(withFormattedCountProps(props, TAG_FILTER_MODEL));

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        items: tags.map((tag: TagEntity) => tag.id),
      },
    });
    return new FetchResponse<TagEntity>({
      data: tags,
      count,
      limit,
      page,
    });
  }

  async fetchAllByTenantId(props: PaginatedQuery & { tenantId: string }): Promise<FetchResponse<TagEntity>> {
    const { tenantId, limit, page } = props;
    const tags = await this.tagRepository.findAll({
      ...withFormattedPaginatedProps(props, TAG_FILTER_MODEL),
      where: {
        tenantId,
      },
    });
    const count = await this.tagRepository.count({
      ...withFormattedCountProps(props, TAG_FILTER_MODEL),
      where: {
        tenantId,
      },
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        tenantId,
        items: tags.map((tag: TagEntity) => tag.id),
      },
    });
    return new FetchResponse<TagEntity>({
      data: tags,
      count,
      limit,
      page,
    });
  }

  async fetchAllCreatedByUser(props: PaginatedQuery & { userId: string }): Promise<FetchResponse<TagEntity>> {
    const { userId, limit, page } = props;
    const tags = await this.tagRepository.findAll({
      ...withFormattedPaginatedProps(props, TAG_FILTER_MODEL),
      where: {
        createdBy: userId,
      },
    });
    const count = await this.tagRepository.count({
      ...withFormattedCountProps(props, TAG_FILTER_MODEL),
      where: {
        createdBy: userId,
      },
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        createdBy: userId,
        items: tags.map((tag: TagEntity) => tag.id),
      },
    });
    return new FetchResponse<TagEntity>({
      data: tags,
      count,
      limit,
      page,
    });
  }

  async fetchById(id: EntityId): Promise<TagEntity> {
    const tag = await this.tagRepository.findById(id);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: tag.id,
      data: tag.toObject() as object,
    });
    return tag;
  }

  async update(id: EntityId, request: UpdateTagRequest): Promise<TagEntity> {
    const tag = await this.tagRepository.findById(id);

    const previousData = tag.toObject();
    this.updateEntity(tag, request);

    if (!tag.hasChanges) {
      throw new ArgumentInvalidException(`No changes to write to.`);
    }
    const updatedTag = await this.tagRepository.update(id, tag);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updatedTag.id,
      data: tag.changes,
      previousData,
    });
    return updatedTag;
  }

  async deleteById(id: EntityId): Promise<TagEntity> {
    const tag = await this.tagRepository.softDelete(id);

    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: tag.id,
      data: tag.toObject() as object,
    });
    return tag;
  }
}
