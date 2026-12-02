import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';

// `_version` is owned by the database; the only legitimate writer is `Repository.updateWithVersion`
// (the If-Match PATCH). Strip it from every write path, as every OCC-written mapper does.
const FIELDS_NOT_WRITABLE: string[] = ['version'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class InferenceEngineEntityMapper extends BaseMapper<Entities.InferenceEngineEntity, Models.InferenceEngine> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.InferenceEngineEntity): Models.InferenceEngine {
    const result = AutoClassMapper(entity, Models.InferenceEngine, InferenceEngineEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.InferenceEngineEntity): Partial<Models.InferenceEngine> {
    const result = AutoEntityChangeMapper(entity, Models.InferenceEngine, InferenceEngineEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.InferenceEngine): Entities.InferenceEngineEntity {
    return AutoClassMapper(dataModel, Entities.InferenceEngineEntity, InferenceEngineEntityMapperHandlers.$toDomain);
  }
}

export const InferenceEngineEntityMapperHandlers = createMapperHandlers<Entities.InferenceEngineEntity, Models.InferenceEngine>({
  $toPersistence: {},
  $toDomain: {},
});
