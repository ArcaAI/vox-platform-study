import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { DocumentTemplateServiceModule } from '../../document-template/document-template.service.module';
import { WorkflowAssignmentServiceModule } from '../../workflow-assignment/workflow-assignment.service.module';
import { ExpectedNoteTemplateService } from './expected-note-template.service';

/**
 * TASK-1092 lane DT — `ExpectedNoteTemplateService`: the Document template a consultation's note must
 * follow (department + visit type). Reads `WorkflowDefinition` through `CoreDatabaseModule`, the
 * assignment cascade through `WorkflowAssignmentServiceModule` (a leaf) and the template through
 * `DocumentTemplateServiceModule`. Imported by the note composer and the harness callback; the
 * summary save and the feedback correction read it lazily through `ModuleRef` (strict: false), so
 * their modules take no import on it.
 */
@Module({
  imports: [CoreDatabaseModule, WorkflowAssignmentServiceModule, DocumentTemplateServiceModule],
  providers: [ExpectedNoteTemplateService],
  exports: [ExpectedNoteTemplateService],
})
export class ExpectedNoteTemplateModule {}
