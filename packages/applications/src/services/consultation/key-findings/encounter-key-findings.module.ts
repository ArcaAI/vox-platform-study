import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { AiRoutingPolicyServiceModule } from '../../ai-routing-policy/ai-routing-policy.service.module';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { EncounterKeyFindingsService } from './encounter-key-findings.service';

/** TASK-1074 — the per-encounter Key Findings served with a note (`summary/latest`, history NOTE items). */
@Module({
  // `EffectiveSettingsModule` — the note's output language for the findings' script rule (TASK-1079 r15).
  imports: [CommonServiceModule, CoreDatabaseModule, AiRoutingPolicyServiceModule, EffectiveSettingsModule],
  providers: [EncounterKeyFindingsService],
  exports: [EncounterKeyFindingsService],
})
export class EncounterKeyFindingsModule {}
