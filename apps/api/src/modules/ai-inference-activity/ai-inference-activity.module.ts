import { Module } from '@nestjs/common';
import { AiInferenceAttemptServiceModule } from '@arcaai/applications';

import { InferenceActivityController, InferenceRequestController } from './ai-inference-activity.controller';

/** TASK-1166: `admin/inference-requests` and `admin/inference-activity/*`, read over the attempt plane. */
@Module({
  imports: [AiInferenceAttemptServiceModule],
  controllers: [InferenceRequestController, InferenceActivityController],
})
export class AiInferenceActivityApiModule {}
