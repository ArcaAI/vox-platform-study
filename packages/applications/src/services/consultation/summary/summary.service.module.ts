import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HttpModule } from '@nestjs/axios';
import { SummaryService } from './summary.service';
import { ISummaryService } from './ISummaryService';
import { CoreDatabaseModule } from '@arcaai/domains';
import { CommonServiceModule } from '../../baseServices';
import { PromptResolutionServiceModule } from '../prompt/prompt-resolution.service.module';
import { PromptAssemblyService } from '../prompt/prompt-assembly.service';
import { HarnessAuditServiceModule } from '../../harness-audit';
import { HarnessGatewayServiceModule } from '../harness/harness-gateway.service.module';
import { HarnessPolicyServiceModule } from '../../harness-policy/harness-policy.service.module';
import { EntitlementsServiceModule } from '../../entitlements/entitlements.service.module';
import { AgentTrajectoryServiceModule } from '../../agent-trajectory/agent-trajectory.service.module';
import { AiRoutingPolicyServiceModule } from '../../ai-routing-policy/ai-routing-policy.service.module';
import { EncounterKeyFindingsModule } from '../key-findings/encounter-key-findings.module';
import { UsageLedgerServiceModule } from '../../usageLedger/usage-ledger.service.module';
import { BillingServiceModule } from '../../billing/billing.service.module';
import { NoteGenerationServiceModule } from '../note-generation/note-generation.service.module';
import { PhiRedactionServiceModule } from '../../phi-redaction/phi-redaction.service.module';
import { GateEditMiningServiceModule } from '../../gate-edit-mining/gate-edit-mining.service.module';
import { TextRequestServiceModule } from '../../text-request/text-request.service.module';
import { DocumentTemplateServiceModule } from '../../document-template/document-template.service.module';
import { VisitTypeServiceModule } from '../visit-type/visit-type.service.module';
import { WorkflowExposureServiceModule } from '../../workflow-exposure/workflow-exposure.service.module';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { ConsultationLifecycleGateModule } from '../lifecycle/lifecycle.module';
import { AiActivityRunServiceModule } from '../../ai-activity-run/ai-activity-run.service.module';

@Module({
  // HarnessAuditServiceModule supplies the WORM audit trail
  // used by approveSummary's attestation gate (ATTEST event on signing).
  // HarnessGatewayServiceModule (Lane G) supplies the outbound sign-off signal.
  // HarnessPolicyServiceModule supplies the TEXT-selection resolver.
  // EntitlementsServiceModule supplies the monthlySummaries meter.
  // AiRoutingPolicyServiceModule supplies the nlp.ner routing election the NER injection resolves
  // for extractEntities.
  // UsageLedgerServiceModule supplies IUsageLedgerService: WS-D uses it so a
  // generated summary's token consumption is recorded in the same
  // transaction as its SummaryMeta, and WS-E uses it for the ner.extract
  // usage row extractEntities emits.
  imports: [
    // The content lock on note edits; text run records.
    ConsultationLifecycleGateModule,
    AiActivityRunServiceModule,
    VisitTypeServiceModule,
    CommonServiceModule,
    CoreDatabaseModule,
    ConfigModule,
    HttpModule,
    PromptResolutionServiceModule,
    HarnessAuditServiceModule,
    HarnessGatewayServiceModule,
    HarnessPolicyServiceModule,
    // the shared TEXT credential/profile enrichment. TEXT holds no
    // endpoint or credential of its own; without a `provider_overrides` entry it
    // fails closed with 503 PROVIDER_CREDENTIALS_MISSING.
    TextRequestServiceModule,
    EntitlementsServiceModule,
    // Resolves the @Optional IAgentTrajectoryService emitter
    // dep so a summary generation records its LLM_CALL trajectory step.
    AgentTrajectoryServiceModule,
    AiRoutingPolicyServiceModule,
    // TASK-1074 — the per-encounter Key Findings `getLatestSummary` serves (resolved lazily via ModuleRef).
    EncounterKeyFindingsModule,
    UsageLedgerServiceModule,
    // BillingServiceModule supplies IBillingService for the optional
    // spend-limit precheck on LLM generation (402).
    BillingServiceModule,
    // seam — logging-only for generatePreSummary.
    NoteGenerationServiceModule,
    // hop 1 — supplies `IPhiRedactor` for `extractEntities`, which
    // pseudonymizes before posting to the NLP service. SummaryService injects
    // it WITHOUT `@Optional()`, so this import is load-bearing: dropping it
    // fails module initialization loudly rather than silently leaking raw PHI
    // (the failure mode deletion of `ner.processor.ts` re-opened).
    PhiRedactionServiceModule,
    // +W2 — BOTH halves of the gate-edit learning loop.
    // WRITE: supplies `IGateEditMiningQueue` so `approveSummary` can hand the
    // clinician's sign-off to the miner. READ: supplies
    // `IGateEditExemplarRetriever`, which the `PromptAssemblyService` provided
    // BELOW injects with `@Optional()` — without this import that resolves to
    // `undefined` and few-shot silently degrades to zero-shot.
    GateEditMiningServiceModule,
    // carry-over A — supplies `IDocumentTemplateService`, which
    // `SummaryService` injects with `@Optional()` to key the edit-capture
    // `fieldChanges` map on the tenant's PINNED document shape. Without this
    // import the token resolves to `undefined` and every edit/sign delta
    // silently degrades to the whole-document fallback.
    DocumentTemplateServiceModule,
    // TASK-972 Lane 3 (TASK-933 H3-6) — supplies `IWorkflowExposureService`, through which the
    // sign-off releases the review gate of the run GOVERNING the consultation. Without this
    // import the `@Optional()` injection is undefined and a Substrate-B consultation's sign-off
    // reaches nothing at all, which is the defect. No cycle: nothing under
    // `WorkflowExposureServiceModule` imports this module — its only importer anywhere is
    // `live-pre-summary.module.ts`.
    WorkflowExposureServiceModule,
    // TASK-1001 (owner decision 2026-09-23) — supplies `EffectiveSettingsService`, through which
    // `SummaryService` resolves `consultation.summary.outputLanguage`, the platform-default
    // language a note is WRITTEN in. Without this import the `@Optional()` injection is undefined
    // and a platform admin's write would be dead on the pre-summary and final-summary paths (they
    // would still write English — the code default — but could never be told otherwise). No cycle:
    // `EffectiveSettingsModule` imports only `CommonServiceModule`, `GlobalSettingServiceModule`
    // and `CoreDatabaseModule`, and `live-pre-summary.module.ts` already imports both side by side.
    EffectiveSettingsModule,
  ],
  providers: [
    PromptAssemblyService,
    SummaryService,
    {
      provide: ISummaryService,
      // useExisting, not useClass — useClass would construct a second
      // SummaryService instance instead of aliasing the one above. Its
      // fields (textServiceUrl/nlpServiceUrl) are readonly config resolved
      // once in the constructor, not mutable state, so the duplicate was
      // harmless, but aliasing is free.
      useExisting: SummaryService,
    },
  ],
  exports: [ISummaryService, SummaryService],
})
export class SummaryServiceModule {}
