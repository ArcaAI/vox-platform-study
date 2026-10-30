import { Global, Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices';
import { ConfigResolverModule } from '../config-resolver/config-resolver.module';
import { ExpectedNoteTemplateModule } from '../consultation/note-composition/expected-note-template.module';
import {
  DocumentTemplateAssignmentSelfService,
  IDocumentTemplateAssignmentSelfService,
} from '../document-template-assignment/document-template-assignment-self.service';
import { DocumentTemplateOverrideService } from './document-template-override.service';
import { IDocumentTemplateOverrideService } from './IDocumentTemplateOverrideService';

/**
 * TASK-1102 (L-AUTHZ) — the sticky template choice, the consultation personalization reads, and
 * the clinician's own template bindings.
 *
 * `@Global()` (the `DocumentTemplateResolutionModule` precedent) so `ConsultationController`
 * injects `IDocumentTemplateOverrideService` without `ConsultationModule` re-importing this one.
 *
 * The three stage-C resolver tokens (`IEffectiveDepartmentService`,
 * `IDocumentTemplateResolutionService`, `IWritingStyleResolutionService`) are injected
 * `@Optional()` and provided by their owning lanes' modules; until those are composed in, the
 * routes that need them answer 503.
 */
@Global()
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, ConfigResolverModule, ExpectedNoteTemplateModule],
  providers: [
    DocumentTemplateOverrideService,
    { provide: IDocumentTemplateOverrideService, useExisting: DocumentTemplateOverrideService },
    DocumentTemplateAssignmentSelfService,
    { provide: IDocumentTemplateAssignmentSelfService, useExisting: DocumentTemplateAssignmentSelfService },
  ],
  exports: [IDocumentTemplateOverrideService, IDocumentTemplateAssignmentSelfService],
})
export class DocumentTemplateOverrideServiceModule {}
