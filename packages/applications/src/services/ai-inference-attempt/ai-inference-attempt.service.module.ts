import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { AuditRetentionServiceModule } from '../audit-retention/audit-retention.service.module';
import { UsageLedgerServiceModule } from '../usageLedger/usage-ledger.service.module';
import { AiInferenceAttemptRetentionService } from './ai-inference-attempt-retention.service';
import { AiInferenceAttemptService } from './ai-inference-attempt.service';
import { IAiInferenceAttemptService } from './IAiInferenceAttemptService';

/** The attempt plane. Importing it also schedules the retention prune, once, through the audit setting. */
@Module({
  imports: [CoreDatabaseModule, AuditRetentionServiceModule, UsageLedgerServiceModule],
  providers: [AiInferenceAttemptRetentionService, { provide: IAiInferenceAttemptService, useClass: AiInferenceAttemptService }],
  exports: [IAiInferenceAttemptService],
})
export class AiInferenceAttemptServiceModule {}
