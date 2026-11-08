import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices/common.service.module';
import { NotificationServiceModule } from '../../notification/notification.service.module';
import { AiEndpointGovernanceNotifier } from '../../notification/producers/ai-endpoint-governance.notifier';
import { AiProviderConnectionGovernanceService } from './ai-provider-connection-governance.service';
import { AiProviderConnectionGovernanceReads } from './governance.reads';
import { IAiProviderConnectionGovernanceService } from './IAiProviderConnectionGovernanceService';

/**
 * TASK-1166 (D-2) — platform control of tenant endpoints.
 *
 * `NotificationServiceModule` supplies `INotificationInboxService` for the notifier. The notifier is
 * not an `@OnEvent` listener, so providing it here (the only module that does) cannot double it.
 * `AiProviderConnectionServiceModule` imports this module once W1 wires `assertGovernanceReason` /
 * `recordGovernedChange` / `assertTenantMayEnable` / `governanceFor` into the connection service.
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, NotificationServiceModule],
  providers: [
    AiProviderConnectionGovernanceReads,
    AiEndpointGovernanceNotifier,
    AiProviderConnectionGovernanceService,
    { provide: IAiProviderConnectionGovernanceService, useExisting: AiProviderConnectionGovernanceService },
  ],
  exports: [IAiProviderConnectionGovernanceService, AiProviderConnectionGovernanceService],
})
export class AiProviderConnectionGovernanceServiceModule {}
