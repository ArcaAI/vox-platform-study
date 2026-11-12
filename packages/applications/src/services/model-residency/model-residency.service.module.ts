import { CoreDatabaseModule } from '@arcaai/domains';
import { Module } from '@nestjs/common';
import { AgentServiceModule } from '../agent/agent.service.module';
import { AiProviderConnectionServiceModule } from '../ai-provider-connection';
import { InferenceReadinessServiceModule } from '../ai-readiness/inference-readiness.service.module';
import { AiRoutingPolicyServiceModule } from '../ai-routing-policy/ai-routing-policy.service.module';
import { AuditLogServiceModule } from '../auditLog/auditLog.service.module';
import { CommonServiceModule } from '../baseServices/common.service.module';
import { PlatformMetricsServiceModule } from '../platform-metrics/platform-metrics.service.module';
import { EffectiveSettingsModule } from '../settings-registry/effective-settings.module';
import { ImplicitLivePathReader } from './implicit-live-path';
import { IModelResidencyHistoryService } from './IModelResidencyHistoryService';
import { IModelResidencyService } from './IModelResidencyService';
import { ModelResidencyHistoryService } from './model-residency-history.service';
import { ModelResidencyService } from './model-residency.service';
import { ModelUsageIndexReader } from './model-usage-index';
import { ResidencyAgentClient } from './residency-agent.client';
import { ResidencyLoadSpecBuilder } from './residency-load-spec.builder';
import { IVllmPoolsService } from './IVllmPoolsService';
import { IVllmResidencyService } from './IVllmResidencyService';
import { VllmFleetReader } from './vllm-fleet.reader';
import { VllmPoolsService } from './vllm-pools.service';
import { IVllmAutoscaleService } from './autoscale/IVllmAutoscaleService';
import { VllmAutoscaleService } from './autoscale/vllm-autoscale.service';
import { VllmResidencyService } from './vllm-residency.service';
import { IModelResidencyCapacityService, ModelResidencyCapacityService } from './capacity';
import { IModelResidencyServicesOverviewService, ModelResidencyServicesOverviewService } from './services-overview';

/**
 * TASK-1005 — DI for the model-residency controller.
 *
 * Imports, each for exactly one fact (TASK-1055: LM Studio is commanded
 * through its residency agent — `ResidencyAgentClient` — so the REST engine
 * adapter's module is no longer imported here):
 *  - `PlatformMetricsServiceModule` — `IPrometheusQueryService` (DCGM per-device
 *    memory, the per-model request series).
 *  - `EffectiveSettingsModule` — the `residency.*` SYSTEM knobs.
 *  - `AgentServiceModule` — `AgentResolverService`, the row → `ResolvedAgentModel`
 *    half of the stt / tts `load_spec` projections (TASK-1055 wave 3: an stt load is
 *    the model-only spec, never an agent's `ResolvedAsrSpec`).
 *  - `AuditLogServiceModule` — `AuditLogEncryptionService`, to read the residency history (TASK-1084) back out of the audit log.
 *  - `CoreDatabaseModule` — `ModelResidencyPolicyRepository`, the catalogue,
 *    the agent/assignment reads of the implicit live path, and the agent /
 *    fallback / routing-policy / tenant reads of the usage index (§13).
 *
 * TASK-1164 — `IVllmResidencyService`: declarative vllm residency, written through the settings
 * write lane (`EffectiveSettingsModule`) and read back from Redis heartbeats (`CommonServiceModule`).
 *
 * TASK-1165 — `VllmFleetReader` (settings + heartbeats + DCGM through `PlatformMetricsServiceModule`),
 * shared by the residency view, `IVllmPoolsService` (structured pool routes, reservation save checks —
 * consumed by `AiModelServiceModule`) and the placement service (`VllmPlacementServiceModule`).
 */
@Module({
  imports: [
    CommonServiceModule,
    CoreDatabaseModule,
    PlatformMetricsServiceModule,
    EffectiveSettingsModule,
    AgentServiceModule,
    AuditLogServiceModule,
    InferenceReadinessServiceModule,
    AiProviderConnectionServiceModule,
    AiRoutingPolicyServiceModule,
  ],
  providers: [
    ResidencyAgentClient,
    ImplicitLivePathReader,
    ModelUsageIndexReader,
    ResidencyLoadSpecBuilder,
    { provide: IModelResidencyService, useClass: ModelResidencyService },
    { provide: IModelResidencyHistoryService, useClass: ModelResidencyHistoryService },
    VllmFleetReader,
    { provide: IVllmResidencyService, useClass: VllmResidencyService },
    { provide: IVllmPoolsService, useClass: VllmPoolsService },
    { provide: IVllmAutoscaleService, useClass: VllmAutoscaleService },
    { provide: IModelResidencyCapacityService, useClass: ModelResidencyCapacityService },
    { provide: IModelResidencyServicesOverviewService, useClass: ModelResidencyServicesOverviewService },
  ],
  exports: [
    IModelResidencyService,
    IModelResidencyHistoryService,
    IVllmResidencyService,
    IVllmPoolsService,
    IVllmAutoscaleService,
    IModelResidencyCapacityService,
    IModelResidencyServicesOverviewService,
    VllmFleetReader,
  ],
})
export class ModelResidencyServiceModule {}
