import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices';
import { TemplateUsageService } from './template-usage.service';

/** TASK-1081 — read-only "where is this template used" (prompt + document templates). */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule],
  providers: [TemplateUsageService],
  exports: [TemplateUsageService],
})
export class TemplateUsageServiceModule {}
