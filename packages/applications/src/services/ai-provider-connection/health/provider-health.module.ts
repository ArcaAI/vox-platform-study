import { Module, forwardRef } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices/common.service.module';
import { RedisCacheModule } from '../../baseServices/redis';
import { AiProviderConnectionServiceModule } from '../ai-provider-connection.service.module';
import { ProviderHealthScheduler } from './provider-health.scheduler';
import { ProviderHealthService } from './provider-health.service';
import { InferenceEngineHealthRecorder } from '../../inference-engine/inference-engine-health.recorder';

/**
 * TASK-1166 AC-D7 — the scheduled provider health probe, in a module of its own.
 *
 * Deliberately NOT part of `AiProviderConnectionServiceModule`: that module is imported by about twenty
 * others, some in worker apps that also load `ScheduleModule.forRoot()`, and a provider there would start
 * one sweep per process. Import THIS module only where the job should run (the API). The Redis lock inside
 * `ProviderHealthService` then keeps replicas to one sweep at a time.
 *
 * - CommonServiceModule              → `IAppSettingsService` (the `inference.health.*` keys)
 * - CoreDatabaseModule               → the unscoped client and `AiProviderConnectionRepository`
 * - AiProviderConnectionServiceModule → `ProviderConnectionProbe`
 * - RedisCacheModule                 → the sweep lock
 * `forwardRef` on the connection module: the `ai-provider-connection` barrel re-exports this file and several modules import that barrel,
 * so the import graph has a cycle and a bare reference is `undefined` at decoration time in some load orders.
 * Relies on the app-level `ScheduleModule.forRoot()` (`SchedulerRegistry`) and `EventEmitterModule.forRoot()`.
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, forwardRef(() => AiProviderConnectionServiceModule), RedisCacheModule.register()],
  // TASK-1188 P2-OD-3 — `InferenceEngineHealthRecorder` writes engine status from this sweep; it needs only
  // `InferenceEngineRepository` (CoreDatabaseModule) and the global EventEmitter2.
  providers: [ProviderHealthService, ProviderHealthScheduler, InferenceEngineHealthRecorder],
  exports: [ProviderHealthService],
})
export class ProviderHealthServiceModule {}
