import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { ExpectedNoteTemplateModule } from '../note-composition/expected-note-template.module';
import { NoteAgentOpinionModule } from '../note-composition/note-agent-opinion.module';
import { FactLedgerPolicyService } from './fact-ledger-policy';

/**
 * TASK-1177 — the fact-ledger policy (governing workflow → tenant → SYSTEM → on). A leaf shared by
 * the producer (`FactLedgerServiceModule`) and the note composer (`NoteCompositionServiceModule`).
 */
@Module({
  imports: [CoreDatabaseModule, EffectiveSettingsModule, ExpectedNoteTemplateModule, NoteAgentOpinionModule],
  providers: [FactLedgerPolicyService],
  exports: [FactLedgerPolicyService],
})
export class FactLedgerPolicyModule {}
