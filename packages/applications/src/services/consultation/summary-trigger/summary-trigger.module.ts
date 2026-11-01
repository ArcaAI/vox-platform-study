import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices/common.service.module';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { ISummaryTriggerService } from './summary-trigger';
import { SummaryTriggerService } from './summary-trigger.service';

/**
 * TASK-1101 — the summary-trigger resolver and release store. Depends on nothing consultation-specific
 * (departments, the registry cascade, Redis), so every consultation module imports it without a cycle.
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, EffectiveSettingsModule],
  providers: [SummaryTriggerService, { provide: ISummaryTriggerService, useExisting: SummaryTriggerService }],
  exports: [ISummaryTriggerService, SummaryTriggerService],
})
export class SummaryTriggerModule {}
