import { Global, Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { IDocumentTemplateResolutionService } from '../../personalization/contracts';
import { DocumentTemplateServiceModule } from '../document-template.service.module';
import { DocumentTemplateResolutionService } from './document-template-resolution.service';

/**
 * TASK-1102 (L-RES) — provides `IDocumentTemplateResolutionService`.
 *
 * `@Global()` (the `DnaWritingStyleServiceModule` precedent) so the four consumers — the live lane,
 * `ExpectedNoteTemplateService`, edit-capture and the TASK-1102 read routes — inject the token
 * without each of their modules re-importing this one. Every consumer injects it `@Optional()`:
 * a composition without it keeps the pre-TASK-1102 resolution exactly.
 */
@Global()
@Module({
  imports: [CoreDatabaseModule, DocumentTemplateServiceModule],
  providers: [DocumentTemplateResolutionService, { provide: IDocumentTemplateResolutionService, useExisting: DocumentTemplateResolutionService }],
  exports: [IDocumentTemplateResolutionService, DocumentTemplateResolutionService],
})
export class DocumentTemplateResolutionModule {}
