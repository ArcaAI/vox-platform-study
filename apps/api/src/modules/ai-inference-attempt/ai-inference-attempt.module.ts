import { Module } from '@nestjs/common';
import { AiInferenceAttemptServiceModule } from '@arcaai/applications';

import { AiInferenceAttemptController } from './ai-inference-attempt.controller';

@Module({
  imports: [AiInferenceAttemptServiceModule],
  controllers: [AiInferenceAttemptController],
})
export class AiInferenceAttemptApiModule {}
