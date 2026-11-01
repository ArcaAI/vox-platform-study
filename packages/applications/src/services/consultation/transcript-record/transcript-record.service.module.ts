import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from './ITranscriptRecordService';
import { TranscriptRecordService } from './transcript-record.service';
import { SummaryTriggerModule } from '../summary-trigger/summary-trigger.module';

@Module({
  // TASK-1101 — a pending manual-mode stop completes to IDLE + TRANSCRIPT_READY.
  imports: [CommonServiceModule, CoreDatabaseModule, SummaryTriggerModule],
  providers: [
    TranscriptRecordService,
    // Both handles alias the one instance: consumers inject the symbol token, the abstract
    // class stays usable as a type-safe token too.
    { provide: ITranscriptRecordServiceToken, useExisting: TranscriptRecordService },
    { provide: ITranscriptRecordService, useExisting: TranscriptRecordService },
  ],
  exports: [ITranscriptRecordServiceToken, ITranscriptRecordService, TranscriptRecordService],
})
export class TranscriptRecordServiceModule {}
