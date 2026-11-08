import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { AuditRetentionServiceModule } from '../audit-retention/audit-retention.service.module';
import { UsageLedgerServiceModule } from '../usageLedger/usage-ledger.service.module';
import { AiInferenceActivityService } from './ai-inference-activity.service';
import { AiInferenceAttemptRetentionService } from './ai-inference-attempt-retention.service';
import { AiInferenceAttemptService } from './ai-inference-attempt.service';
import { IAiInferenceActivityService } from './IAiInferenceActivityService';
import { IAiInferenceAttemptService } from './IAiInferenceAttemptService';

/**
 * The attempt plane: the write path, the per-attempt list, and the TASK-1166 activity reads (requests
 * grouped from attempts, summary, per-connection aggregate). Importing it also schedules the retention
 * prune, once, through the audit setting.
 */
@Module({
  imports: [CoreDatabaseModule, AuditRetentionServiceModule, UsageLedgerServiceModule],
  providers: [
    AiInferenceAttemptRetentionService,
    { provide: IAiInferenceAttemptService, useClass: AiInferenceAttemptService },
    { provide: IAiInferenceActivityService, useClass: AiInferenceActivityService },
  ],
  exports: [IAiInferenceAttemptService, IAiInferenceActivityService],
})
export class AiInferenceAttemptServiceModule {}
