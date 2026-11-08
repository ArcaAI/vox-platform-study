import { Module } from '@nestjs/common';
import { CommonServiceModule } from '../baseServices/common.service.module';
import { ModelResidencyServiceModule } from '../model-residency/model-residency.service.module';
import { EffectiveSettingsModule } from '../settings-registry/effective-settings.module';
import { IVllmPlacementService } from './IVllmPlacementService';
import { VllmPlacementService } from './vllm-placement.service';

/**
 * TASK-1165 AC-3 — DI for console-driven vLLM placement:
 *  - `ModelResidencyServiceModule` — `VllmFleetReader` (pools, placement, heartbeats, DCGM), so a
 *    placement is capacity-checked exactly like a pool edit;
 *  - `EffectiveSettingsModule` — the `vllm.placement*` settings and the write lane;
 *  - `CommonServiceModule` — `SecretsService`, for the GitLab token (`VLLM_PLACEMENT_GITLAB_TOKEN`).
 */
@Module({
  imports: [CommonServiceModule, EffectiveSettingsModule, ModelResidencyServiceModule],
  providers: [{ provide: IVllmPlacementService, useClass: VllmPlacementService }],
  exports: [IVllmPlacementService],
})
export class VllmPlacementServiceModule {}
