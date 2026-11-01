import { EffectiveSettingsModule, NoteParallelSuggestionServiceModule, PersonalizationContractsModule } from '@arcaai/applications';
import { Module } from '@nestjs/common';
import { SettingsActionConfirmationsController } from './settings-action-confirmations.controller';
import { SettingsCatalogController } from './settings-catalog.controller';
import { SettingsFeaturesController } from './settings-features.controller';
import { SettingsNoteParallelController } from './settings-note-parallel.controller';
import { SettingsRegistryWriteController } from './settings-registry-write.controller';
import { SettingsSummaryTriggerController } from './settings-summary-trigger.controller';

/**
 * Mounts `GET /admin/settings/catalog`. No service deps: the
 * catalog is served directly from the in-code `HOPE_SETTINGS_REGISTRY`; only
 * `ClsService` (globally registered) is used, to RBAC-filter global-only entries.
 *
 * MUST be imported before `GlobalSettingModule` in `app.module` so the static
 * `admin/settings/catalog` route registers ahead of `admin/settings/:id`.
 */
@Module({
  imports: [EffectiveSettingsModule, NoteParallelSuggestionServiceModule, PersonalizationContractsModule],
  // `SettingsRegistryWriteController` adds the static
  // `admin/settings/registry/:key` read/write lane. It rides the same
  // registered-before-GlobalSettingModule mechanism as the catalog routes.
  // `SettingsFeaturesController` adds the TASK-932 feature-availability plane
  // (`admin/settings/features/*`). Same registered-before-GlobalSettingModule
  // mechanism as the other two, so the static segment wins over `:id`.
  // `SettingsActionConfirmationsController` adds the TASK-1057 action-confirmation policy
  // (`admin/settings/action-confirmations*`), same mechanism.
  // `SettingsNoteParallelController` adds the TASK-1069 note-parallelism suggestion
  // (`admin/settings/note-plan/parallel/suggestion`), same mechanism.
  // `SettingsSummaryTriggerController` adds the TASK-1101 tenant-tier note-trigger route
  // (`admin/settings/summary-trigger`), same mechanism.
  controllers: [
    SettingsCatalogController,
    SettingsRegistryWriteController,
    SettingsFeaturesController,
    SettingsActionConfirmationsController,
    SettingsNoteParallelController,
    SettingsSummaryTriggerController,
  ],
})
export class SettingsCatalogModule {}
