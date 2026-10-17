import { Module } from '@nestjs/common';
import { EffectiveConfigServiceModule } from '../effective-config/effective-config.service.module';
import { EffectiveSettingsModule } from '../settings-registry/effective-settings.module';
import { NoteParallelSuggestionService } from './note-parallel-suggestion.service';

/** TASK-1069 P-11 — the note-parallelism suggestion read (`GET admin/settings/note-plan/parallel/suggestion`). */
@Module({
  imports: [EffectiveConfigServiceModule, EffectiveSettingsModule],
  providers: [NoteParallelSuggestionService],
  exports: [NoteParallelSuggestionService],
})
export class NoteParallelSuggestionServiceModule {}
