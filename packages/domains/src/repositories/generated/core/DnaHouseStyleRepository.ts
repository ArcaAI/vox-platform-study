import { Injectable } from '@nestjs/common';
import { DataNotFoundException } from '@arcaai/exceptions';

import { Repository } from '../../../common';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';
import { DnaHouseStyleEntity } from '../../../entities';
import { PipelinePolicyScope, ResourceStatusType } from '../../../enums';
import { DnaHouseStyleEntityMapper } from '../../../mappers';
import { DnaHouseStyle } from '../../../models';

/**
 * `DnaHouseStyle` (TASK-1102) — a department- or tenant-owned style profile. Ordinary
 * tenant-scoped, soft-deletable model. Ciphertext columns are decrypted by the application layer.
 */
@Injectable()
export class DnaHouseStyleRepository extends Repository<DnaHouseStyleEntity, DnaHouseStyle> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'dnaHouseStyle', DnaHouseStyleEntityMapper.getInstance());
  }

  /** The ACTIVE live profile of one owner (`departmentId` null for the TENANT owner), or `null`. */
  async findActive(tenantId: string, scope: PipelinePolicyScope, departmentId: string | null): Promise<DnaHouseStyleEntity | null> {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- DbFilters would need the Prisma-generated model type here.
      const result = await this.findFirst({ filters: { tenantId, scope, departmentId, isActive: true, resourceStatus: ResourceStatusType.ENABLED } as any });
      return result ?? null;
    } catch (err) {
      if (err instanceof DataNotFoundException) return null;
      throw err;
    }
  }

  /** Every live profile a tenant holds, active or not (the admin list). */
  async findAllForTenant(tenantId: string): Promise<DnaHouseStyleEntity[]> {
    return this.findAll({
      filters: { tenantId, resourceStatus: ResourceStatusType.ENABLED },
      sort: [{ scope: 'asc' }, { departmentId: 'asc' }, { createdAt: 'desc' }],
    });
  }
}
