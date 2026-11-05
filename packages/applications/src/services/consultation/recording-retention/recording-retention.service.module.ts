import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import { TranscriptRecordServiceModule } from '../transcript-record/transcript-record.service.module';
import { RecordingRetentionService } from './recording-retention.service';

/** TASK-1153 — the daily sweep, with a local `TenantSettingsService` for its per-tenant window. */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, TranscriptRecordServiceModule],
  providers: [TenantSettingsService, RecordingRetentionService],
  exports: [RecordingRetentionService],
})
export class RecordingRetentionServiceModule {}
