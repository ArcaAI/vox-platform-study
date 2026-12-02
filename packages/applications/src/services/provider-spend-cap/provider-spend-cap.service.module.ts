import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices/common.service.module';
import { IProviderSpendCapService } from './IProviderSpendCapService';
import { ProviderSpendCapNotifier } from './provider-spend-cap.notifier';
import { ProviderSpendCapService } from './provider-spend-cap.service';
import { ProviderSpendMeterModule } from './provider-spend-meter.module';

/**
 * TASK-1188 C-4 / H2 — provider spend caps: the CRUD service (admin + tenant planes) and the 80 % /
 * 100 % notice listener (`USAGE_LEDGER_APPENDED_EVENT`). The inbox is resolved lazily by the notifier
 * (`ModuleRef`, strict: false), so this module does not import the notification module.
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, ProviderSpendMeterModule],
  providers: [{ provide: IProviderSpendCapService, useClass: ProviderSpendCapService }, ProviderSpendCapNotifier],
  exports: [IProviderSpendCapService, ProviderSpendMeterModule],
})
export class ProviderSpendCapServiceModule {}
