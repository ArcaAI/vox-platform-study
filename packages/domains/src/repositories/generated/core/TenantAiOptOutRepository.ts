import { Injectable } from '@nestjs/common';

import { Repository } from '../../../common';
import { TenantAiOptOutEntityMapper } from '../../../mappers';
import { TenantAiOptOutEntity } from '../../../entities';
import { TenantAiOptOut } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';

/**
 * A tenant's switch-off of a built-in model or provider (TASK-1166, D-3 / OD-11).
 * Tenant-scoped through the extended client; never widened to SYSTEM.
 */
@Injectable()
export class TenantAiOptOutRepository extends Repository<TenantAiOptOutEntity, TenantAiOptOut> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'tenantAiOptOut', TenantAiOptOutEntityMapper.getInstance());
  }
}
