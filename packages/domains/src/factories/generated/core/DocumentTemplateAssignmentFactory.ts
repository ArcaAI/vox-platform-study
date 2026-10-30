/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BaseEntityFactoryCreateProps } from '../../../common';
import { DocumentTemplateAssignmentEntity, IDocumentTemplateAssignmentEntity } from '../../../entities';
import { generateId } from '../../../utils';

export interface CreateDocumentTemplateAssignmentProps extends BaseEntityFactoryCreateProps {
  tenantId: IDocumentTemplateAssignmentEntity['tenantId'];
  scope: IDocumentTemplateAssignmentEntity['scope'];
  scopeId?: IDocumentTemplateAssignmentEntity['scopeId'];
  /** DOCTOR rows only; omitted/null = the doctor's general row. */
  departmentId?: IDocumentTemplateAssignmentEntity['departmentId'];
  /** Omitted / '' = any visit type. */
  visitTypeKey?: IDocumentTemplateAssignmentEntity['visitTypeKey'];
  documentTemplateSlug: IDocumentTemplateAssignmentEntity['documentTemplateSlug'];

  createdAt?: IDocumentTemplateAssignmentEntity['createdAt'];
  updatedAt?: IDocumentTemplateAssignmentEntity['updatedAt'];
  createdBy?: IDocumentTemplateAssignmentEntity['createdBy'];
  updatedBy?: IDocumentTemplateAssignmentEntity['updatedBy'];
}

export class DocumentTemplateAssignmentFactory {
  static CreateDocumentTemplateAssignment(props: CreateDocumentTemplateAssignmentProps): DocumentTemplateAssignmentEntity {
    const id = generateId();
    const now = new Date();

    return new DocumentTemplateAssignmentEntity({
      id,

      createdAt: props.createdAt || now,
      updatedAt: props.updatedAt || now,
      createdBy: props.createdBy ?? null,
      updatedBy: props.updatedBy || null,

      tenantId: props.tenantId,
      scope: props.scope,
      scopeId: props.scopeId ?? null,
      departmentId: props.departmentId ?? null,
      visitTypeKey: props.visitTypeKey ?? '',
      documentTemplateSlug: props.documentTemplateSlug,
    });
  }
}
