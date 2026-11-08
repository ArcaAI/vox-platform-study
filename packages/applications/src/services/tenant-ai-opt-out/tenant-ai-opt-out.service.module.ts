import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices/common.service.module';
import { ITenantAiOptOutService } from './ITenantAiOptOutService';
import { TenantAiOptOutService } from './tenant-ai-opt-out.service';

@Module({
  imports: [CommonServiceModule, CoreDatabaseModule],
  providers: [TenantAiOptOutService, { provide: ITenantAiOptOutService, useExisting: TenantAiOptOutService }],
  exports: [ITenantAiOptOutService, TenantAiOptOutService],
})
export class TenantAiOptOutServiceModule {}
