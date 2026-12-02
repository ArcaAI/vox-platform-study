import { CoreDatabaseModule, TranscriptionJobRepository } from '@arcaai/domains';
import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ClsModule, ClsService } from 'nestjs-cls';
import { IAppSettingsService } from '../../../baseServices/_meta/appSettings/IAppSettingsService';
import { CommonServiceModule } from '../../../baseServices/common.service.module';
import { RedisCacheModule } from '../../../baseServices/redis/redis-cache.module';
import { IRedisCacheService } from '../../../baseServices/redis/redis-cache.service';
import { EffectiveSettingsModule } from '../../../settings-registry/effective-settings.module';
import { TenantSettingsService } from '../../../settings-registry/tenant-settings.service';
import {
  STT_BATCH_ADMISSION_STORE,
  STT_BATCH_ENGINE_CONFIG,
  STT_BATCH_JOB_STATUS_READER,
  STT_BATCH_WORKFLOW_STARTER,
  SttBatchAdmissionService,
} from './stt-batch-admission.service';
import { RedisBatchAdmissionStore } from './stt-batch-admission.store';
import { buildSttBatchEngineConfig, RepositoryBatchJobStatusReader } from './stt-batch-engine.config';
import { SttBatchTemporalClient } from './stt-batch-temporal.client';

/**
 * TASK-1184 W5 — batch transcription on Temporal, behind `stt.batch.engine`.
 *
 * Provides the admission service (hold, fair release, cancel) and the Temporal client. Imported
 * by `TranscriptionRealtimeServiceModule`, whose dispatch is the one place the engine is chosen.
 * With the flag at `dramatiq` (the default) this module opens no Temporal connection: the client
 * connects lazily, on the first start.
 */
@Module({
  imports: [CommonServiceModule, EffectiveSettingsModule, CoreDatabaseModule, EventEmitterModule, ClsModule, RedisCacheModule.register()],
  providers: [
    SttBatchTemporalClient,
    { provide: STT_BATCH_WORKFLOW_STARTER, useExisting: SttBatchTemporalClient },
    { provide: STT_BATCH_ADMISSION_STORE, useFactory: (redis: IRedisCacheService) => new RedisBatchAdmissionStore(redis), inject: [IRedisCacheService] },
    {
      provide: STT_BATCH_JOB_STATUS_READER,
      useFactory: (jobs: TranscriptionJobRepository, cls: ClsService) => new RepositoryBatchJobStatusReader(jobs, cls),
      inject: [TranscriptionJobRepository, ClsService],
    },
    {
      provide: STT_BATCH_ENGINE_CONFIG,
      useFactory: (app: IAppSettingsService, tenant: TenantSettingsService) => buildSttBatchEngineConfig(app, tenant),
      inject: [IAppSettingsService, TenantSettingsService],
    },
    SttBatchAdmissionService,
  ],
  exports: [SttBatchAdmissionService, SttBatchTemporalClient],
})
export class SttBatchEngineModule {}
