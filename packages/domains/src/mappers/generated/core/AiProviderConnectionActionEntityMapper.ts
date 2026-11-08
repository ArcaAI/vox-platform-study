import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';

// `AiProviderConnectionAction` (TASK-1166, D-2) keeps `_metadata` / `_version` / audit
// columns but has NO `resourceStatus*` columns (append-only, MODELS_WITHOUT_SOFT_DELETE).
// `resourceStatus*` and the DB-owned `version` are stripped from every write.
const FIELDS_NOT_WRITABLE: string[] = ['version', 'resourceStatus', 'resourceStatusUpdatedAt', 'resourceStatusUpdatedBy'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class AiProviderConnectionActionEntityMapper extends BaseMapper<Entities.AiProviderConnectionActionEntity, Models.AiProviderConnectionAction> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.AiProviderConnectionActionEntity): Models.AiProviderConnectionAction {
    const result = AutoClassMapper(entity, Models.AiProviderConnectionAction, AiProviderConnectionActionEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.AiProviderConnectionActionEntity): Partial<Models.AiProviderConnectionAction> {
    const result = AutoEntityChangeMapper(entity, Models.AiProviderConnectionAction, AiProviderConnectionActionEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.AiProviderConnectionAction): Entities.AiProviderConnectionActionEntity {
    return AutoClassMapper(dataModel, Entities.AiProviderConnectionActionEntity, AiProviderConnectionActionEntityMapperHandlers.$toDomain);
  }
}

export const AiProviderConnectionActionEntityMapperHandlers = createMapperHandlers<
  Entities.AiProviderConnectionActionEntity,
  Models.AiProviderConnectionAction
>({
  $toPersistence: {},
  $toDomain: {},
});
