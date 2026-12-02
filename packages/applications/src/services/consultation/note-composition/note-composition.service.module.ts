import { Module } from '@nestjs/common';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '@nestjs/config';
import { CoreDatabaseModule, JobQueue } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { RedisCacheModule } from '../../baseServices/redis';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { DocumentTemplateServiceModule } from '../../document-template/document-template.service.module';
import { HarnessPolicyServiceModule } from '../../harness-policy/harness-policy.service.module';
import { NoteInputComposerService } from './note-input-composer.service';
import { ExpectedNoteTemplateModule } from './expected-note-template.module';
import { NoteTokenCounterToken, TextTokenCountClient } from './text-token-count.client';
import { GovernedPromptServiceModule } from '../../governed-prompt/governed-prompt.service.module';
import { ContextMedicalJudgeServiceModule } from '../../guardrail-context-judge/context-medical-judge.service.module';
import { FactLedgerQueue } from '../fact-ledger/fact-ledger.processor';
import { FactLedgerJobProbeToken } from '../fact-ledger/fact-ledger-job-probe';
import { FactLedgerPolicyModule } from '../fact-ledger/fact-ledger-policy.module';
import { queueRegistration } from '../../baseServices/redis/connection/bullmq-prefix';

/**
 * The note input composer and its token counter. The composer reads the record model through
 * `CoreDatabaseModule`, its budget settings through `EffectiveSettingsModule`, the template headings
 * through `DocumentTemplateServiceModule`, the warm-start policy through `HarnessPolicyServiceModule`,
 * and caches plans in Redis. It reads the fact-ledger queue (never writes it) to know whether a
 * ledger it waits for is still being built (TASK-1079 r10 #7).
 */
@Module({
  imports: [
    CommonServiceModule,
    CoreDatabaseModule,
    ConfigModule,
    HttpModule,
    EffectiveSettingsModule,
    DocumentTemplateServiceModule,
    HarnessPolicyServiceModule,
    RedisCacheModule.register(),
    // TASK-1047 FC-3/FC-4 — the governed-prompt registry (a leaf module: no cycle).
    GovernedPromptServiceModule,
    // TASK-1059 C-0 — the runtime context medical judge (a leaf module: no cycle).
    ContextMedicalJudgeServiceModule,
    BullModule.registerQueue(queueRegistration(JobQueue.ExtractFactLedger)),
    // TASK-1092 lane DT — the consultation's own Document template for a plan that names none.
    ExpectedNoteTemplateModule,
    // TASK-1177 — ledger off ⇒ no wait; a note that does not fit builds its ledgers on demand.
    FactLedgerPolicyModule,
  ],
  providers: [
    NoteInputComposerService,
    TextTokenCountClient,
    { provide: NoteTokenCounterToken, useExisting: TextTokenCountClient },
    // A factory, so the processor's class is only read at bootstrap (never at this module's load).
    {
      provide: FactLedgerJobProbeToken,
      useFactory: (queue: Queue) => new FactLedgerQueue(queue),
      inject: [getQueueToken(JobQueue.ExtractFactLedger)],
    },
  ],
  exports: [NoteInputComposerService, NoteTokenCounterToken, ExpectedNoteTemplateModule],
})
export class NoteCompositionServiceModule {}
