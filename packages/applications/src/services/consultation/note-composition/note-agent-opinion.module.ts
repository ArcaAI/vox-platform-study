import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { NoteAgentOpinionService } from './note-agent-opinion.service';

/** TASK-1183 — the note-writing agent's `parameters.note` switches. A leaf shared by the ledger and citation policies. */
@Module({
  imports: [CoreDatabaseModule],
  providers: [NoteAgentOpinionService],
  exports: [NoteAgentOpinionService],
})
export class NoteAgentOpinionModule {}
