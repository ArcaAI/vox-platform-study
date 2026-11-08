import { AiProviderConnectionGovernanceServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { ProviderGovernanceController } from './ai-provider-governance.controller';

/**
 * TASK-1166 (D-2) — mounts `ProviderGovernanceController` (suspend / restore / actions on
 * `admin/providers/:service/:slug`). Registered in `AppModule` by the orchestrator after W1 merges.
 */
@Module({
  imports: [AiProviderConnectionGovernanceServiceModule],
  controllers: [ProviderGovernanceController],
})
export class AiProviderGovernanceModule {}
