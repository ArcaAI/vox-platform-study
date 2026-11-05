import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { TranscriptRecordServiceModule } from '../transcript-record/transcript-record.service.module';
import { RecordingBackfillService } from './recording-backfill.service';

/** TASK-1152 — imported by the one-off `recording-backfill.main.ts` only, never by the gateway. */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, EffectiveSettingsModule, TranscriptRecordServiceModule],
  providers: [RecordingBackfillService],
  exports: [RecordingBackfillService],
})
export class RecordingBackfillServiceModule {}
