import { ModelResidencyServiceModule, VllmPlacementServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { ModelResidencyController } from './model-residency.controller';
import { ModelResidencyHistoryController } from './model-residency-history.controller';
import { ModelResidencyOverviewController } from './model-residency-overview.controller';
import { VllmResidencyController } from './vllm-residency.controller';

/** TASK-1005 — `/admin/model-residency/*`, the platform-admin surface of the ModelResidencyController (+ TASK-1164 `vllm/*`, TASK-1165 `vllm/pools`, `vllm/placement`). */
@Module({
  imports: [ModelResidencyServiceModule, VllmPlacementServiceModule],
  controllers: [ModelResidencyController, ModelResidencyHistoryController, ModelResidencyOverviewController, VllmResidencyController],
})
export class ModelResidencyModule {}
