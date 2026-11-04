import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';

// `AiInferenceAttempt` keeps `_metadata` / `_version` / audit columns but has NO
// `resourceStatus*` columns (append-only, MODELS_WITHOUT_SOFT_DELETE).
// `resourceStatus*` and the DB-owned `version` are stripped from every write.
const FIELDS_NOT_WRITABLE: string[] = ['version', 'resourceStatus', 'resourceStatusUpdatedAt', 'resourceStatusUpdatedBy'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class AiInferenceAttemptEntityMapper extends BaseMapper<Entities.AiInferenceAttemptEntity, Models.AiInferenceAttempt> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.AiInferenceAttemptEntity): Models.AiInferenceAttempt {
    const result = AutoClassMapper(entity, Models.AiInferenceAttempt, AiInferenceAttemptEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.AiInferenceAttemptEntity): Partial<Models.AiInferenceAttempt> {
    const result = AutoEntityChangeMapper(entity, Models.AiInferenceAttempt, AiInferenceAttemptEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.AiInferenceAttempt): Entities.AiInferenceAttemptEntity {
    return AutoClassMapper(dataModel, Entities.AiInferenceAttemptEntity, AiInferenceAttemptEntityMapperHandlers.$toDomain);
  }
}

export const AiInferenceAttemptEntityMapperHandlers = createMapperHandlers<Entities.AiInferenceAttemptEntity, Models.AiInferenceAttempt>({
  $toPersistence: {},
  $toDomain: {},
});
