import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { RedisCacheModule } from '../../baseServices/redis';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { RedisSubscriberService } from '../../stt/realtime/redisSubscriber.service';
import { ConsultationHistoryServiceModule } from '../history/consultation-history.service.module';
import { ConsultationLifecycleGateModule } from '../lifecycle/lifecycle.module';
import { ConsultationLiveAccessModule } from './consultation-live-access.module';
import { ConsultationLiveTranscriptService } from './consultation-live-transcript.service';
import { ConsultationLiveService } from './consultation-live.service';

@Module({
  imports: [
    CoreDatabaseModule,
    EffectiveSettingsModule,
    ConsultationLifecycleGateModule,
    ConsultationLiveAccessModule,
    ConsultationHistoryServiceModule,
    RedisCacheModule.register(),
  ],
  providers: [ConsultationLiveService, ConsultationLiveTranscriptService, RedisSubscriberService],
  exports: [ConsultationLiveService, ConsultationLiveTranscriptService, ConsultationLiveAccessModule],
})
export class ConsultationLiveServiceModule {}
