import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { ExpectedNoteTemplateModule } from './expected-note-template.module';
import { NoteAgentOpinionModule } from './note-agent-opinion.module';
import { NoteCitationPolicyService } from './note-citation-policy.service';

/**
 * TASK-1183 — the note-citation policy (governing workflow → note agent → tenant → SYSTEM → on).
 * Imported by the harness callback module, whose `persistDraft` strips the stored note when off.
 */
@Module({
  imports: [CoreDatabaseModule, EffectiveSettingsModule, ExpectedNoteTemplateModule, NoteAgentOpinionModule],
  providers: [NoteCitationPolicyService],
  exports: [NoteCitationPolicyService],
})
export class NoteCitationPolicyModule {}
