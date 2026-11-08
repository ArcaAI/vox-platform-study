import { Injectable } from '@nestjs/common';

import { Repository } from '../../../common';
import { AiProviderConnectionActionEntityMapper } from '../../../mappers';
import { AiProviderConnectionActionEntity } from '../../../entities';
import { AiProviderConnectionAction } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';

/**
 * The append-only record of platform actions on a tenant endpoint (TASK-1166, D-2).
 * No soft delete and no update surface: appending is the only mutation.
 */
@Injectable()
export class AiProviderConnectionActionRepository extends Repository<AiProviderConnectionActionEntity, AiProviderConnectionAction> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'aiProviderConnectionAction', AiProviderConnectionActionEntityMapper.getInstance());
  }
}
