import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices';
import { NotificationServiceModule } from '../notification/notification.service.module';
import { IPlatformAlertService } from './IPlatformAlertService';
import { PlatformAlertService } from './platform-alert.service';

/** TASK-1188 G1 — Alertmanager deliveries → the platform-admin inbox (writes through `INotificationInboxService`). */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, NotificationServiceModule],
  providers: [{ provide: IPlatformAlertService, useClass: PlatformAlertService }],
  exports: [IPlatformAlertService],
})
export class PlatformAlertServiceModule {}
