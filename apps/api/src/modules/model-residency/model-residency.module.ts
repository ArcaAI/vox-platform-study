import { ModelResidencyServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { ModelResidencyController } from './model-residency.controller';
import { ModelResidencyHistoryController } from './model-residency-history.controller';
import { VllmResidencyController } from './vllm-residency.controller';

/** TASK-1005 — `/admin/model-residency/*`, the platform-admin surface of the ModelResidencyController (+ TASK-1164 `vllm/*`). */
@Module({
  imports: [ModelResidencyServiceModule],
  controllers: [ModelResidencyController, ModelResidencyHistoryController, VllmResidencyController],
})
export class ModelResidencyModule {}
