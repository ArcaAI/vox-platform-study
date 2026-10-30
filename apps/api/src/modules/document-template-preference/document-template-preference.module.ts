import { Module } from '@nestjs/common';
import { DocumentTemplateOverrideServiceModule } from '@arcaai/applications';
import { MyTenantDocumentTemplatesController } from '../document-template/document-template.controller';
import { DocumentTemplatePreferenceController } from './document-template-preference.controller';

/**
 * TASK-1102 (L-AUTHZ) — the clinician's own template bindings and the tenant picker list.
 *
 * Importing `DocumentTemplateOverrideServiceModule` (a `@Global()` module) here also makes
 * `IDocumentTemplateOverrideService` available to `ConsultationController` for the sticky choice
 * and the three consultation personalization reads.
 */
@Module({
  imports: [DocumentTemplateOverrideServiceModule],
  controllers: [DocumentTemplatePreferenceController, MyTenantDocumentTemplatesController],
})
export class DocumentTemplatePreferenceModule {}
