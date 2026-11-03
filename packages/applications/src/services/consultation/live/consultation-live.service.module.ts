import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { ConsultationLifecycleGateModule } from '../lifecycle/lifecycle.module';
import { ConsultationLiveAccessModule } from './consultation-live-access.module';
import { ConsultationLiveService } from './consultation-live.service';

@Module({
  imports: [CoreDatabaseModule, EffectiveSettingsModule, ConsultationLifecycleGateModule, ConsultationLiveAccessModule],
  providers: [ConsultationLiveService],
  exports: [ConsultationLiveService, ConsultationLiveAccessModule],
})
export class ConsultationLiveServiceModule {}
