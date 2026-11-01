import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';
import * as Mappers from '../../../mappers';

// `_version` is owned by the database and the only legitimate writer is `Repository.updateWithVersion`;
// without this strip the auto-mappers leak `version` into a Prisma write. Mirrors `AgentAssignmentEntityMapper`.
const FIELDS_NOT_WRITABLE: string[] = ['version'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class NotificationEntityMapper extends BaseMapper<Entities.NotificationEntity, Models.Notification> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.NotificationEntity): Models.Notification {
    const result = AutoClassMapper(entity, Models.Notification, NotificationEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.NotificationEntity): Partial<Models.Notification> {
    const result = AutoEntityChangeMapper(entity, Models.Notification, NotificationEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.Notification): Entities.NotificationEntity {
    return AutoClassMapper(dataModel, Entities.NotificationEntity, NotificationEntityMapperHandlers.$toDomain);
  }
}

export const NotificationEntityMapperHandlers = createMapperHandlers<Entities.NotificationEntity, Models.Notification>({
  $toPersistence: {
    resourceSubscriptionId: (obj: Entities.NotificationEntity) => obj.ResourceSubscription?.id || null,
    targetUserId: (obj: Entities.NotificationEntity) => obj.TargetUser?.id || null,
    // Return the raw ciphertext Buffer directly so the
    // generic auto-mapper does not destructure the typed array.
    encryptedMessageText: (entity) => entity.encryptedMessageText ?? null,
    encryptedMessageRichText: (entity) => entity.encryptedMessageRichText ?? null,
    encryptedMessageContent: (entity) => entity.encryptedMessageContent ?? null,
  },
  $toDomain: {
    ResourceSubscription: (obj: Models.Notification) =>
      obj.ResourceSubscription ? Mappers.ResourceSubscriptionEntityMapper.getInstance().toDomainEntity(obj.ResourceSubscription) : null,
    TargetUser: (obj: Models.Notification) => (obj.TargetUser ? Mappers.UserEntityMapper.getInstance().toDomainEntity(obj.TargetUser) : null),
    encryptedMessageText: (model) => model.encryptedMessageText ?? null,
    encryptedMessageRichText: (model) => model.encryptedMessageRichText ?? null,
    encryptedMessageContent: (model) => model.encryptedMessageContent ?? null,
  },
});
