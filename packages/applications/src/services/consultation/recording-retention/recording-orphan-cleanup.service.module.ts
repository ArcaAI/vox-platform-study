import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { RecordingOrphanCleanupService } from './recording-orphan-cleanup.service';

/** TASK-1153 — imported by the one-off `recording-cleanup.main.ts` only, never by the gateway. */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule],
  providers: [RecordingOrphanCleanupService],
  exports: [RecordingOrphanCleanupService],
})
export class RecordingOrphanCleanupServiceModule {}
