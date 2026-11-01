import { Module } from '@nestjs/common';
import { NotificationService } from './notification.service';
import { INotificationService } from './INotificationService';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices';
import { RedisCacheModule } from '../baseServices/redis';
import { EffectiveSettingsModule } from '../settings-registry/effective-settings.module';
import { RedisSubscriberService } from '../stt/realtime/redisSubscriber.service';
import { INotificationInboxService } from './INotificationInboxService';
import { NotificationFanoutPublisher } from './notification-fanout';
import { NotificationInboxService } from './notification-inbox.service';
import { ConsultationNoteNotifier } from './producers/consultation-note.notifier';
import { NotificationRetentionService } from './retention/notification-retention.service';

/**
 * Notifications: the admin CRUD service, and (TASK-1104) the clinician inbox, its live fan-out, the
 * NOTE_READY / NOTE_FAILED producer and the retention sweep.
 *
 * ONE module on purpose. `ConsultationNoteNotifier` is an `@OnEvent` listener and
 * `NotificationRetentionService` a `@Cron`; Nest instantiates a static module once however many
 * modules import it (the API's `NotificationModule` and `HarnessInternalServiceModule` both do), so the
 * listener fires once per lifecycle event and the sweep is scheduled once per process. Providing either
 * from a second module would double them.
 *
 * - RedisCacheModule       → PUBLISH the inbox frames, the retention lock
 * - RedisSubscriberService → the dedicated subscriber connection behind the two SSE streams
 * - EffectiveSettingsModule → `TenantSettingsService` (the producer switch, the retention window)
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, RedisCacheModule.register(), EffectiveSettingsModule],
  providers: [
    {
      provide: INotificationService,
      useClass: NotificationService,
    },
    NotificationInboxService,
    { provide: INotificationInboxService, useExisting: NotificationInboxService },
    NotificationFanoutPublisher,
    RedisSubscriberService,
    ConsultationNoteNotifier,
    NotificationRetentionService,
  ],
  exports: [INotificationService, INotificationInboxService, NotificationFanoutPublisher],
})
export class NotificationServiceModule {}
