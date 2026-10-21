import { Module } from '@nestjs/common';
import { PromptManagementServiceModule, TemplateUsageServiceModule } from '@arcaai/applications';
import { PromptManagementController } from './prompt-management.controller';
// End-user (clinician) prompt-template plane, mounted
// alongside the admin controller in the same module (shared service).
import { PromptTemplateController } from './prompt-template.controller';

@Module({
  imports: [PromptManagementServiceModule, TemplateUsageServiceModule],
  controllers: [PromptManagementController, PromptTemplateController],
})
export class PromptManagementModule {}
