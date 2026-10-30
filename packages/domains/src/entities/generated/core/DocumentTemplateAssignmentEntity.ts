/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity } from '../../../common';
import * as Enums from '../../../enums';

/**
 * TASK-1102 (OD-4 a, OD-6) — WHICH document template a scope prefers, optionally per visit type.
 * `(scope, scopeId)` reuses `PipelinePolicyScope`; `departmentId` is meaningful on DOCTOR rows only
 * (null = the doctor's general row); `visitTypeKey` '' = any visit type. See
 * packages/database/src/prisma/db_main/document-template-assignment.prisma.
 */
export interface IDocumentTemplateAssignmentEntity extends IBaseTenantEntity {
  scope: Enums.PipelinePolicyScope;
  scopeId?: string | null;
  departmentId?: string | null;
  /** '' = any visit type; otherwise 'new-visit' | 'revisit'. */
  visitTypeKey: string;
  /** LINEAGE key of the preferred template (validated servable at write time by the service). */
  documentTemplateSlug: string;
}

export class DocumentTemplateAssignmentEntity extends BaseTenantEntity {
  private _scope: IDocumentTemplateAssignmentEntity['scope'];
  private _scopeId?: IDocumentTemplateAssignmentEntity['scopeId'];
  private _departmentId?: IDocumentTemplateAssignmentEntity['departmentId'];
  private _visitTypeKey: IDocumentTemplateAssignmentEntity['visitTypeKey'];
  private _documentTemplateSlug: IDocumentTemplateAssignmentEntity['documentTemplateSlug'];

  constructor(init: IDocumentTemplateAssignmentEntity) {
    super(init);
    this._scope = init.scope;
    this._scopeId = init.scopeId;
    this._departmentId = init.departmentId;
    this._visitTypeKey = init.visitTypeKey ?? '';
    this._documentTemplateSlug = init.documentTemplateSlug;
  }

  get scope(): IDocumentTemplateAssignmentEntity['scope'] {
    return this._scope;
  }

  set scope(value: IDocumentTemplateAssignmentEntity['scope']) {
    this.setProperty('scope', value);
  }

  get scopeId(): IDocumentTemplateAssignmentEntity['scopeId'] {
    return this._scopeId;
  }

  set scopeId(value: IDocumentTemplateAssignmentEntity['scopeId']) {
    this.setProperty('scopeId', value);
  }

  get departmentId(): IDocumentTemplateAssignmentEntity['departmentId'] {
    return this._departmentId;
  }

  set departmentId(value: IDocumentTemplateAssignmentEntity['departmentId']) {
    this.setProperty('departmentId', value);
  }

  get visitTypeKey(): IDocumentTemplateAssignmentEntity['visitTypeKey'] {
    return this._visitTypeKey;
  }

  set visitTypeKey(value: IDocumentTemplateAssignmentEntity['visitTypeKey']) {
    this.setProperty('visitTypeKey', value);
  }

  get documentTemplateSlug(): IDocumentTemplateAssignmentEntity['documentTemplateSlug'] {
    return this._documentTemplateSlug;
  }

  set documentTemplateSlug(value: IDocumentTemplateAssignmentEntity['documentTemplateSlug']) {
    this.setProperty('documentTemplateSlug', value);
  }

  /**
   * Structural invariants only — that the slug names a servable template of this tenant is a
   * cross-aggregate rule and lives in the application service (rule 03).
   */
  public override validate(): void {
    super.validate();
    if (!this._documentTemplateSlug || this._documentTemplateSlug.trim().length === 0) {
      throw new BusinessException('DocumentTemplateAssignment documentTemplateSlug is required.');
    }
    if (this._scope === Enums.PipelinePolicyScope.TENANT) {
      if (this._scopeId) throw new BusinessException('A TENANT-scope DocumentTemplateAssignment must not carry a scopeId.');
    } else if (!this._scopeId) {
      throw new BusinessException(`A ${this._scope}-scope DocumentTemplateAssignment requires a scopeId.`);
    }
    if (this._departmentId && this._scope !== Enums.PipelinePolicyScope.DOCTOR) {
      throw new BusinessException('departmentId is only valid on a DOCTOR-scope DocumentTemplateAssignment.');
    }
  }
}
