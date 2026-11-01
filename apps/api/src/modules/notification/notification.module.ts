import { NotificationServiceModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { NotificationController } from './notification.controller';
import { NotificationInboxController } from './notification-inbox.controller';

/** Mounts the `/admin/notifications*` surface and the clinician inbox at `/notifications*` (TASK-1104). */
@Module({
  imports: [NotificationServiceModule],
  controllers: [NotificationController, NotificationInboxController],
})
export class NotificationModule {}
