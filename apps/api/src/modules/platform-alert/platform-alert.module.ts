import { Module } from '@nestjs/common';
import { PlatformAlertServiceModule, TenantLockModule } from '@arcaai/applications';
import { AlertmanagerWebhookTokenGuard } from './alertmanager-webhook-token.guard';
import { PlatformAlertInternalController } from './platform-alert-internal.controller';

/** TASK-1188 G1 — `POST /internal/alerts/alertmanager` (Alertmanager → platform-admin inbox). */
@Module({
  // TenantLockModule: `InternalTenantLockGuard` on the controller (TASK-1043).
  imports: [PlatformAlertServiceModule, TenantLockModule],
  controllers: [PlatformAlertInternalController],
  providers: [AlertmanagerWebhookTokenGuard],
})
export class PlatformAlertModule {}
