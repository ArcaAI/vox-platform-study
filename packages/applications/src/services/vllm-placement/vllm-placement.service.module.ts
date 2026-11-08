import { Module } from '@nestjs/common';
import { AiProviderConnectionServiceModule } from '../ai-provider-connection/ai-provider-connection.service.module';
import { ModelResidencyServiceModule } from '../model-residency/model-residency.service.module';
import { EffectiveSettingsModule } from '../settings-registry/effective-settings.module';
import { IVllmPlacementService } from './IVllmPlacementService';
import { VllmPlacementService } from './vllm-placement.service';

/**
 * TASK-1165 AC-3 — DI for console-driven vLLM placement:
 *  - `ModelResidencyServiceModule` — `VllmFleetReader` (pools, placement, heartbeats, DCGM), so a
 *    placement is capacity-checked exactly like a pool edit;
 *  - `EffectiveSettingsModule` — the `vllm.placement*` settings and the write lane;
 *  - `AiProviderConnectionServiceModule` — the SYSTEM `deployment:gitlab` connection: the GitLab
 *    token and the repo coordinates a platform admin sets from the console (TASK-1165 lane T).
 */
@Module({
  imports: [AiProviderConnectionServiceModule, EffectiveSettingsModule, ModelResidencyServiceModule],
  providers: [{ provide: IVllmPlacementService, useClass: VllmPlacementService }],
  exports: [IVllmPlacementService],
})
export class VllmPlacementServiceModule {}
