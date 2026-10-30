import { WorkflowAssignmentEntity } from '@arcaai/domains';
import { WorkflowAssignmentResponse } from './dto';

export class WorkflowAssignmentDtoMapper {
  static toResponse(entity: WorkflowAssignmentEntity): WorkflowAssignmentResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      scope: entity.scope,
      scopeId: entity.scopeId ?? null,
      paletteKey: entity.paletteKey,
      workflowDefinitionSlug: entity.workflowDefinitionSlug,
      selectorTags: entity.selectorKey ? entity.selectorKey.split(',') : [],
      // A row persisted before TASK-1102 is a default (backfill); `!== false` reads it that way.
      isDefault: entity.isDefault !== false,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
      version: entity.version,
    };
  }
}
