import { Module } from '@nestjs/common';
import { DocumentTemplateServiceModule, TemplateUsageServiceModule } from '@arcaai/applications';
import { DocumentTemplateAdminController, MyTenantDocumentTemplateController } from './document-template.controller';

@Module({
  imports: [DocumentTemplateServiceModule, TemplateUsageServiceModule],
  controllers: [DocumentTemplateAdminController, MyTenantDocumentTemplateController],
})
export class DocumentTemplateModule {}
