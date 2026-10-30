import { Injectable } from '@nestjs/common';
import { DataNotFoundException } from '@arcaai/exceptions';

import { Repository } from '../../../common';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { DocumentTemplateAssignmentEntity } from '../../../entities';
import { PipelinePolicyScope, ResourceStatusType } from '../../../enums';
import { DocumentTemplateAssignmentEntityMapper } from '../../../mappers';
import { DocumentTemplateAssignment } from '../../../models';

/**
 * `DocumentTemplateAssignment` (TASK-1102) — which document template a scope prefers, per visit
 * type. Ordinary tenant-scoped, soft-deletable model (in `TENANT_SCOPED_MODELS`).
 */
@Injectable()
export class DocumentTemplateAssignmentRepository extends Repository<DocumentTemplateAssignmentEntity, DocumentTemplateAssignment> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'documentTemplateAssignment', DocumentTemplateAssignmentEntityMapper.getInstance());
  }

  /**
   * The ONE live row at a full uniqueness key
   * `(tenantId, scope, scopeId, departmentId, visitTypeKey)`, or `null`. Nulls are matched as
   * nulls (the partial unique index COALESCEs them to '' so a null key is one slot).
   */
  async findLiveForKey(
    tenantId: string,
    scope: PipelinePolicyScope,
    scopeId: string | null,
    departmentId: string | null,
    visitTypeKey: string,
  ): Promise<DocumentTemplateAssignmentEntity | null> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- DbFilters would need the Prisma-generated model type here.
      const result = await this.findFirst({
        filters: { tenantId, scope, scopeId, departmentId, visitTypeKey, resourceStatus: ResourceStatusType.ENABLED } as any,
      });
      return result ?? null;
    } catch (err) {
      if (err instanceof DataNotFoundException) return null;
      throw err;
    }
  }

  /**
   * Every live row the resolver may need for one consultation, in ONE query: the DOCTOR rows for
   * `doctorId` (general and per-department — the resolver picks), the DEPARTMENT rows for
   * `departmentId`, and the TENANT rows. A null id drops its branch.
   */
  async findCandidates(tenantId: string, ids: { doctorId: string | null; departmentId: string | null }): Promise<DocumentTemplateAssignmentEntity[]> {
    const or: Record<string, unknown>[] = [];
    if (ids.doctorId) or.push({ scope: PipelinePolicyScope.DOCTOR, scopeId: ids.doctorId });
    if (ids.departmentId) or.push({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: ids.departmentId });
    or.push({ scope: PipelinePolicyScope.TENANT });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw delegate shape isn't exposed through DomainModel typings.
    const rows: DocumentTemplateAssignment[] | null = await (this.db as any).findMany({
      where: { tenantId, resourceStatus: ResourceStatusType.ENABLED, OR: or },
    });
    const mapper = DocumentTemplateAssignmentEntityMapper.getInstance();
    return (rows ?? []).filter((row) => row.tenantId === tenantId).map((row) => mapper.toDomainEntity(row));
  }

  /** Every live assignment a tenant holds (the admin list). */
  async findAllForTenant(tenantId: string): Promise<DocumentTemplateAssignmentEntity[]> {
    return this.findAll({
      filters: { tenantId, resourceStatus: ResourceStatusType.ENABLED },
      sort: [{ scope: 'asc' }, { scopeId: 'asc' }, { departmentId: 'asc' }, { visitTypeKey: 'asc' }],
    });
  }
}
