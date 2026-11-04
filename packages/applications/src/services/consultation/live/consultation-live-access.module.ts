import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { ConsultationLiveAccessService } from './consultation-live-access.service';

/** The gate alone, for the stream-ticket mint, which must not pull in the consultation lifecycle graph. */
@Module({
  imports: [CoreDatabaseModule],
  providers: [ConsultationLiveAccessService],
  exports: [ConsultationLiveAccessService],
})
export class ConsultationLiveAccessModule {}
