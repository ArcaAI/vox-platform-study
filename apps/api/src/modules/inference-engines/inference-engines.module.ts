import { InferenceEngineServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { InferenceEngineRegistryController } from './inference-engine-registry.controller';
import { InferenceEnginesController } from './inference-engines.controller';

/**
 * TASK-996 Phase 3 — `/admin/inference-engines/lm-studio/*`.
 * TASK-1188 C-1 — `/admin/inference-engines` (the SYSTEM engine registry), from the same service module.
 */
@Module({
  imports: [InferenceEngineServiceModule],
  controllers: [InferenceEnginesController, InferenceEngineRegistryController],
})
export class InferenceEnginesModule {}
