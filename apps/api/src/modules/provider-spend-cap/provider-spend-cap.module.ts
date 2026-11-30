import { Module } from '@nestjs/common';
import { ProviderSpendCapServiceModule } from '@arcaai/applications';
import { MySpendCapsController } from './my-spend-caps.controller';
import { ProviderSpendCapAdminController } from './provider-spend-cap-admin.controller';

/**
 * TASK-1188 C-4 — `admin/tenants/:tenantId/spend-caps` (platform-governed CRUD) and
 * `tenants/me/spend-caps` (the tenant's own read). Importing the service module also registers the
 * 80 % / 100 % notice listener on the usage drain.
 */
@Module({
  imports: [ProviderSpendCapServiceModule],
  controllers: [ProviderSpendCapAdminController, MySpendCapsController],
})
export class ProviderSpendCapApiModule {}
