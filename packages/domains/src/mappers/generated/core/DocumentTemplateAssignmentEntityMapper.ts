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

export class DocumentTemplateAssignmentEntityMapper extends BaseMapper<Entities.DocumentTemplateAssignmentEntity, Models.DocumentTemplateAssignment> {
  constructor() {
    super();
  }

  public toPersistence(entity: Entities.DocumentTemplateAssignmentEntity): Models.DocumentTemplateAssignment {
    const result = AutoClassMapper(entity, Models.DocumentTemplateAssignment, DocumentTemplateAssignmentEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toPersistenceChanges(entity: Entities.DocumentTemplateAssignmentEntity): Partial<Models.DocumentTemplateAssignment> {
    const result = AutoEntityChangeMapper(entity, Models.DocumentTemplateAssignment, DocumentTemplateAssignmentEntityMapperHandlers.$toPersistence);
    return stripNonWritableFields(result, FIELDS_NOT_WRITABLE);
  }

  public toDomainEntity(dataModel: Models.DocumentTemplateAssignment): Entities.DocumentTemplateAssignmentEntity {
    return AutoClassMapper(dataModel, Entities.DocumentTemplateAssignmentEntity, DocumentTemplateAssignmentEntityMapperHandlers.$toDomain);
  }
}

export const DocumentTemplateAssignmentEntityMapperHandlers = createMapperHandlers<Entities.DocumentTemplateAssignmentEntity, Models.DocumentTemplateAssignment>({
  $toPersistence: {},
  $toDomain: {},
});
