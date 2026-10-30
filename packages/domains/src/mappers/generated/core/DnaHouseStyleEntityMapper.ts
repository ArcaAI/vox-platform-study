import { AutoClassMapper, AutoEntityChangeMapper, BaseMapper, createMapperHandlers } from '../../../common';
import * as Entities from '../../../entities';
import * as Models from '../../../models';

// `_version` is owned by the database and the only legitimate writer is
// `Repository.updateWithVersion`. Strip it from every write path here so the
// auto-mappers cannot leak it into a Prisma update. This model IS OCC-written
// (versioned admin PATCH routes, rule 05), so the guard is required.
const FIELDS_NOT_WRITABLE: string[] = ['version'];

function stripNonWritableFields<T extends object>(model: T, fields: string[]): T {
  for (const field of fields) {
    delete (model as Record<string, unknown>)[field];
  }
  return model;
}

export class DnaHouseStyleEntityMapper extends BaseMapper<Entities.DnaHouseStyleEntity, Models.DnaHouseStyle> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.DnaHouseStyleEntity): Models.DnaHouseStyle {
    const result = AutoClassMapper(entity, Models.DnaHouseStyle, DnaHouseStyleEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.DnaHouseStyleEntity): Partial<Models.DnaHouseStyle> {
    const result = AutoEntityChangeMapper(entity, Models.DnaHouseStyle, DnaHouseStyleEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.DnaHouseStyle): Entities.DnaHouseStyleEntity {
    return AutoClassMapper(dataModel, Entities.DnaHouseStyleEntity, DnaHouseStyleEntityMapperHandlers.$toDomain);
  }
}

export const DnaHouseStyleEntityMapperHandlers = createMapperHandlers<Entities.DnaHouseStyleEntity, Models.DnaHouseStyle>({
  $toPersistence: {
    // Return the raw ciphertext Buffer directly so the generic auto-mapper does not destructure the typed array.
    encryptedStyleText: (entity) => entity.encryptedStyleText ?? null,
    encryptedRedactionRules: (entity) => entity.encryptedRedactionRules ?? null,
  },
  $toDomain: {
    encryptedStyleText: (model) => model.encryptedStyleText ?? null,
    encryptedRedactionRules: (model) => model.encryptedRedactionRules ?? null,
  },
});
