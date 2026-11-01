import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { TagServiceModule } from '../../tag/tag.service.module';
import { ExternalSyncService } from './external-sync.service';
import { IExternalSyncService } from './IExternalSyncService';

/** TASK-1103 — one-way: imports the tag plane, imports nothing of the consultation plane. */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, TagServiceModule],
  providers: [{ provide: IExternalSyncService, useClass: ExternalSyncService }],
  exports: [IExternalSyncService],
})
export class ExternalSyncServiceModule {}
