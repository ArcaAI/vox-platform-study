import { Injectable } from '@nestjs/common';

import { Repository } from '../../../common';
import { AiInferenceAttemptEntityMapper } from '../../../mappers';
import { AiInferenceAttemptEntity } from '../../../entities';
import { AiInferenceAttempt } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';

/** Outcome of {@link AiInferenceAttemptRepository.appendMany}. */
export interface AppendInferenceAttemptsResult {
  inserted: number;
  /** Rows whose `idempotencyKey` was already recorded: a re-delivery, not an error. */
  duplicates: number;
}

/**
 * The append-only per-attempt inference record (TASK-1150 C-6). No soft delete,
 * no sys-events and no update surface: appending is the only mutation, and rows
 * leave only through the retention prune.
 */
@Injectable()
export class AiInferenceAttemptRepository extends Repository<AiInferenceAttemptEntity, AiInferenceAttempt> {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {
    super(unitOfWorkService, 'aiInferenceAttempt', AiInferenceAttemptEntityMapper.getInstance());
  }

  /** Append a batch; a key already on file is skipped, so re-delivery converges on the same rows. */
  async appendMany(entities: AiInferenceAttemptEntity[]): Promise<AppendInferenceAttemptsResult> {
    const { count } = await this.createMany(entities, true);
    return { inserted: count, duplicates: entities.length - count };
  }
}
