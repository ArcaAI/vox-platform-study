import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices';
import { DocumentTemplateServiceModule } from '../document-template/document-template.service.module';
import { PersonalizationContractsModule } from '../personalization/contracts';
import { IDocumentTemplateAssignmentService } from './IDocumentTemplateAssignmentService';
import { DocumentTemplateAssignmentService } from './document-template-assignment.service';

/**
 * TASK-1102 — the admin document-template-assignment service.
 *
 * - `DocumentTemplateServiceModule` -> `IDocumentTemplateService` (the servable check).
 * - `PersonalizationContractsModule` -> `IDepartmentAdminGuard` (stub until L-ROLE swaps it).
 * - The template RESOLVER (`IDocumentTemplateResolutionService`) is deliberately NOT imported: the
 *   dry run looks it up from the container at call time, so no module edge is added here.
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, DocumentTemplateServiceModule, PersonalizationContractsModule],
  providers: [
    DocumentTemplateAssignmentService,
    // useExisting, not useClass — alias the instance above rather than constructing a second one.
    { provide: IDocumentTemplateAssignmentService, useExisting: DocumentTemplateAssignmentService },
  ],
  exports: [IDocumentTemplateAssignmentService, DocumentTemplateAssignmentService],
})
export class DocumentTemplateAssignmentServiceModule {}
