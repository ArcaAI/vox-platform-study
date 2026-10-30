import { Module } from '@nestjs/common';
import { DocumentTemplateAssignmentServiceModule } from '@arcaai/applications';
import { AdminDocumentTemplateAssignmentController } from './admin-document-template-assignment.controller';

/**
 * TASK-1102 — hosts the ADMIN assignment controller only. The caller's own bindings
 * (`users/me/document-template-assignments`) are L-AUTHZ's controller, registered by L-AUTHZ.
 */
@Module({
  imports: [DocumentTemplateAssignmentServiceModule],
  controllers: [AdminDocumentTemplateAssignmentController],
})
export class DocumentTemplateAssignmentModule {}
