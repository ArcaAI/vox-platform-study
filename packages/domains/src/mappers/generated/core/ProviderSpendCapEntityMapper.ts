import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';

// TASK-1188 C-4 — `ProviderSpendCap` is OCC-written (PATCH with If-Match), so the DB-owned `version`
// is stripped from every write path.
const FIELDS_NOT_WRITABLE: string[] = ['version'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class ProviderSpendCapEntityMapper extends BaseMapper<Entities.ProviderSpendCapEntity, Models.ProviderSpendCap> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.ProviderSpendCapEntity): Models.ProviderSpendCap {
    const result = AutoClassMapper(entity, Models.ProviderSpendCap, ProviderSpendCapEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.ProviderSpendCapEntity): Partial<Models.ProviderSpendCap> {
    const result = AutoEntityChangeMapper(entity, Models.ProviderSpendCap, ProviderSpendCapEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.ProviderSpendCap): Entities.ProviderSpendCapEntity {
    return AutoClassMapper(dataModel, Entities.ProviderSpendCapEntity, ProviderSpendCapEntityMapperHandlers.$toDomain);
  }
}

export const ProviderSpendCapEntityMapperHandlers = createMapperHandlers<Entities.ProviderSpendCapEntity, Models.ProviderSpendCap>({
  $toPersistence: {},
  $toDomain: {},
});
