import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';

// `TenantAiOptOut` (TASK-1166) carries the standard resource-status columns; only the
// DB-owned `version` is stripped from every write.
const FIELDS_NOT_WRITABLE: string[] = ['version'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class TenantAiOptOutEntityMapper extends BaseMapper<Entities.TenantAiOptOutEntity, Models.TenantAiOptOut> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.TenantAiOptOutEntity): Models.TenantAiOptOut {
    const result = AutoClassMapper(entity, Models.TenantAiOptOut, TenantAiOptOutEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.TenantAiOptOutEntity): Partial<Models.TenantAiOptOut> {
    const result = AutoEntityChangeMapper(entity, Models.TenantAiOptOut, TenantAiOptOutEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.TenantAiOptOut): Entities.TenantAiOptOutEntity {
    return AutoClassMapper(dataModel, Entities.TenantAiOptOutEntity, TenantAiOptOutEntityMapperHandlers.$toDomain);
  }
}

export const TenantAiOptOutEntityMapperHandlers = createMapperHandlers<Entities.TenantAiOptOutEntity, Models.TenantAiOptOut>({
  $toPersistence: {},
  $toDomain: {},
});
