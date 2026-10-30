import { DocumentTemplateAssignmentEntity } from '@arcaai/domains';
import type { ResolvedConsultationTemplate } from '../personalization/contracts';
import { DocumentTemplateAssignmentResolutionResponse, DocumentTemplateAssignmentResponse } from './dto';

export class DocumentTemplateAssignmentDtoMapper {
  static toResponse(entity: DocumentTemplateAssignmentEntity): DocumentTemplateAssignmentResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      scope: entity.scope,
      scopeId: entity.scopeId ?? null,
      departmentId: entity.departmentId ?? null,
      visitTypeKey: entity.visitTypeKey ?? '',
      documentTemplateSlug: entity.documentTemplateSlug,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
      version: entity.version,
    };
  }

  static toResolution(resolved: ResolvedConsultationTemplate): DocumentTemplateAssignmentResolutionResponse {
    return {
      slug: resolved.slug,
      name: resolved.name ?? null,
      templateId: resolved.templateId,
      versionNumber: resolved.versionNumber,
      resolvedFrom: resolved.resolvedFrom,
      resolvedVia: resolved.resolvedVia,
      matchedVisitTypeKey: resolved.matchedVisitTypeKey,
      matchedDepartmentId: resolved.matchedDepartmentId ?? null,
      visitTypeKey: resolved.visitTypeKey,
      enforced: resolved.enforced,
    };
  }
}
