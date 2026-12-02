import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { CoreDatabaseModule, JobQueue } from '@arcaai/domains';
import { EntitlementsServiceModule } from '../entitlements/entitlements.service.module';
import { UsageLedgerServiceModule } from '../usageLedger';
import { KnowledgeDocumentService } from './knowledge-document.service';
import { KnowledgeIngestClient } from './knowledge-ingest.client';
import { KnowledgeVectorCleanupClient } from './knowledge-vector-cleanup.client';
import { IngestKnowledgeDocumentProcessor } from './ingest-knowledge-document.processor';
import { IKnowledgeDocumentService } from './IKnowledgeDocumentService';
import { TenantLockModule } from '../tenant-checkpoint/lock/tenant-lock.module';
import { queueRegistration } from '../baseServices/redis/connection/bullmq-prefix';

/**
 * KnowledgeServiceModule — institutional RAG.
 *
 * Wires the institutional-knowledge CRUD/approval/governance service, the
 * harness ingest + vector-cleanup HTTP clients, and the BullMQ ingestion
 * worker. The IngestKnowledgeDocument queue is registered here; the harness
 * base-URL + service-token config is read via ConfigModule + the @Global
 * SecretsModule (same convention as HarnessGatewayService). CoreDatabaseModule
 * provides the tenant-scoped KnowledgeDocument/KnowledgeChunk repositories.
 * UsageLedgerServiceModule supplies IUsageLedgerService for the `embed`
 * usage-ledger emission in IngestKnowledgeDocumentProcessor (injected
 * @Optional so unit fixtures can still construct it without one), and
 * EntitlementsServiceModule the TASK-890 `monthlyEmbeddingTokens` check that
 * gates the same call.
 *
 * `IKnowledgeDocumentService` is provided via `useExisting` (not `useClass`)
 * so the admin controller (apps/api) resolves the SAME instance the BullMQ
 * processor's sibling providers share, mirroring
 * `ConsultationContextSchemaServiceModule`.
 */
@Module({
  imports: [
    TenantLockModule,
    ConfigModule,
    HttpModule,
    CoreDatabaseModule,
    UsageLedgerServiceModule,
    EntitlementsServiceModule,
    BullModule.registerQueue(queueRegistration(JobQueue.IngestKnowledgeDocument)),
  ],
  providers: [
    KnowledgeDocumentService,
    { provide: IKnowledgeDocumentService, useExisting: KnowledgeDocumentService },
    KnowledgeIngestClient,
    KnowledgeVectorCleanupClient,
    IngestKnowledgeDocumentProcessor,
  ],
  exports: [KnowledgeDocumentService, IKnowledgeDocumentService],
})
export class KnowledgeServiceModule {}
