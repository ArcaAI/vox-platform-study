import { Module } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ClsModule } from 'nestjs-cls';
import { CoreDatabaseModule } from '@arcaai/domains';
import { RedisCacheModule } from '../../baseServices/redis/redis-cache.module';
import { SttBatchEngineModule } from '../job/batch-engine/stt-batch-engine.module';
import { TranscriptionJobServiceModule } from '../job/transcriptionJob.service.module';
import { VoiceProfileServiceModule } from '../../user/voiceProfile/voiceProfile.service.module';
import { RedisSubscriberService } from './redisSubscriber.service';
import { TranscriptionRealtimeService } from './transcriptionRealtime.service';

/**
 * Transcription Realtime Service Module
 *
 * Provides real-time transcription streaming via Redis Pub/Sub + SSE.
 *
 * Imports:
 * - CoreDatabaseModule: Database access for job creation
 * - EventEmitterModule: Domain event emission
 * - ClsModule: Request context (tenantId, userId)
 * - RedisCacheModule: Redis publish + Dramatiq dispatch
 * - TranscriptionJobServiceModule: Job CRUD operations
 * - SttBatchEngineModule: TASK-1184 — `stt.batch.engine`, Temporal start + per-tenant fair release
 *
 * Providers:
 * - RedisSubscriberService: Dedicated ioredis subscriber connection
 * - TranscriptionRealtimeService: Orchestrates job creation, dispatch, SSE
 */
@Module({
  imports: [
    CoreDatabaseModule,
    EventEmitterModule,
    ClsModule,
    RedisCacheModule.register(),
    TranscriptionJobServiceModule,
    VoiceProfileServiceModule,
    SttBatchEngineModule,
  ],
  providers: [RedisSubscriberService, TranscriptionRealtimeService],
  exports: [TranscriptionRealtimeService, RedisSubscriberService],
})
export class TranscriptionRealtimeServiceModule {}
