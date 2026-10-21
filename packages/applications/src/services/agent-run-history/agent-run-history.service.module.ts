import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../baseServices';
import { AgentRunHistoryService } from './agent-run-history.service';

/**
 * TASK-1086 — the per-agent run history (`GET admin/agents/:slug/runs[/:runId]`).
 *
 * - CommonServiceModule → config + globals (event emitter, CLS).
 * - CoreDatabaseModule → `WorkflowRunRepository` (the ledger), `AgentRepository` (lineage
 *   ownership), and the user / profile / API key / service account repositories (caller names).
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule],
  providers: [AgentRunHistoryService],
  exports: [AgentRunHistoryService],
})
export class AgentRunHistoryServiceModule {}
