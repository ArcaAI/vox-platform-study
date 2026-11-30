import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CoreDatabaseModule } from '@arcaai/domains';
import { HarnessInternalService } from './harness-internal.service';
import { NoteCitationPolicyModule } from '../note-composition/note-citation-policy.module';
import { FactLedgerPolicyModule } from '../fact-ledger/fact-ledger-policy.module';
import { HarnessAssuranceServiceModule } from './harness-assurance.service.module';
import { HarnessProgressServiceModule } from './harness-progress.service.module';
import { HarnessAuditServiceModule } from '../../harness-audit';
import { PromptResolutionServiceModule } from '../prompt/prompt-resolution.service.module';
import { PromptAssemblyService } from '../prompt/prompt-assembly.service';
import { ConsultationJobServiceModule } from '../jobs/consultation-job.service.module';
import { ConfigResolverModule } from '../../config-resolver';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { RedisCacheModule } from '../../baseServices/redis';
import { HarnessPolicyServiceModule } from '../../harness-policy/harness-policy.service.module';
import { UsageLedgerServiceModule } from '../../usageLedger';
import { NotificationServiceModule } from '../../notification';
import { GateEditMiningServiceModule } from '../../gate-edit-mining/gate-edit-mining.service.module';
import { AiProviderConnectionServiceModule } from '../../ai-provider-connection/ai-provider-connection.service.module';
import { AiRoutingPolicyServiceModule } from '../../ai-routing-policy/ai-routing-policy.service.module';
import { VisitTypeServiceModule } from '../visit-type/visit-type.service.module';
import { TenantLockModule } from '../../tenant-checkpoint/lock/tenant-lock.module';
import { ConsultationLifecycleGateModule } from '../lifecycle/lifecycle.module';
import { NoteCompositionServiceModule } from '../note-composition/note-composition.service.module';
import { ConsultationWorkflowDispatchServiceModule } from '../workflow-dispatch/consultation-workflow-dispatch.service.module';
import { EncounterRefinalizeService } from '../workflow-dispatch/encounter-refinalize.service';
import { HarnessGatewayServiceModule } from './harness-gateway.service.module';
import { SummaryTriggerModule } from '../summary-trigger/summary-trigger.module';

/**
 * HarnessInternalService DI module. Wires the
 * inbound gate-adapter service to the existing prompt-assembly chain, WORM audit
 * trail, and the consultation job service (for SSE draft progress).
 */
@Module({
  imports: [
    // TASK-1101 — manual-mode re-finalise / release, and the expired-handoff settle.
    SummaryTriggerModule,
    // Composes the note plan (inputs + budget) the harness executes. Re-exports
    // ExpectedNoteTemplateModule (TASK-1092 lane DT): persistDraft stores the note in its template.
    NoteCompositionServiceModule,
    // TASK-1183 — persistDraft stores the note without inline citations when the policy is off.
    NoteCitationPolicyModule,
    // TASK-1183 OD-8 — the recorded-facts block follows the fact-ledger policy.
    FactLedgerPolicyModule,
    // The processing axis (summarizing / awaiting review) and the content lock.
    ConsultationLifecycleGateModule,
    TenantLockModule,
    VisitTypeServiceModule,
    CoreDatabaseModule,
    // `EncounterRefinalizeService` (provided below): the governed lane supersedes the governing run
    // through the dispatcher; the default lane starts `harness-doc` through the gateway. No cycle:
    // neither module imports this one (both are already reached through ConsultationJobServiceModule).
    ConsultationWorkflowDispatchServiceModule,
    HarnessGatewayServiceModule,
    // ConfigService for the providers below that still read bootstrap env. The warm-start
    // switch is NOT one of them any more: `HarnessPolicy.warmStartEnabled` (via
    // HarnessPolicyServiceModule below) is its only source since TASK-882.
    ConfigModule,
    PromptResolutionServiceModule,
    HarnessAuditServiceModule,
    ConsultationJobServiceModule,
    // Supplies HarnessAssuranceService so
    // finalizeAssurance can publish the terminal `assurance_complete` SSE event.
    HarnessAssuranceServiceModule,
    // Supplies ConfigResolver so assemble can thread the
    // doctor's preferred prompt id (Tier-0) through the async/harness path.
    ConfigResolverModule,
    // TASK-1020 — supplies the @Optional EffectiveSettingsService the same-day prequel reads the
    // tenant's day zone (`consultation.appointmentDay.timeZone`) from. No cycle: the module imports
    // only CommonService, GlobalSetting and CoreDatabase.
    EffectiveSettingsModule,
    // Supplies IRedisCacheService so the WORM/draft callbacks
    // dedup on the harness Idempotency-Key (best-effort; @Optional in the service).
    RedisCacheModule.register(),
    // Supplies HarnessPolicyService so the effective
    // `warmStartEnabled` (not the process-wide env var) governs prior-draft
    // injection, per tenant and without a redeploy.
    HarnessPolicyServiceModule,
    // Supplies the @Optional IUsageLedgerService the constructor injects but
    // NEVER calls (double-bill guard; see the
    // service's constructor doc comment).
    UsageLedgerServiceModule,
    // supplies the @Optional INotificationService the TIMED_OUT
    // path uses for the clinician notification (best-effort).
    NotificationServiceModule,
    // (finishing) — supplies `IGateEditExemplarRetriever` for the
    // `PromptAssemblyService` provided below; `@Optional()` there, so absent ⇒ this path
    // silently produced a zero-shot prompt.
    //
    // This is the one that mattered most. The admin console's ONLY "Generate" mutation is
    // `useGenerateSummaryAsync` -> `POST :id/summary/async`, and that route resolves the
    // note-generation seam to the HARNESS generator (`consultation.controller.ts` — the legacy
    // branch now throws 503), which comes back through `HarnessInternalService.assemble`. So the
    // product's primary generation path was one of the two that could not see an exemplar.
    GateEditMiningServiceModule,
    // lane B — supplies `IProviderConnectionService` for
    // `resolveProviderCredential`, the harness worker's ONLY route to a BYO
    // credential. `@Optional()` in the service, so an unwired plane degrades to
    // the fail-closed `unavailable` outcome rather than a DI error; wiring it
    // here is what makes the tenant → SYSTEM cascade actually reachable from a
    // Temporal activity.
    AiProviderConnectionServiceModule,
    // Supplies `IAiRoutingPolicyService` for `resolveTaskModel` — the worker's route to the
    // SYSTEM routing election a fixed-task activity (the doc workflow's NER) runs on.
    AiRoutingPolicyServiceModule,
    // Supplies HarnessProgressService so `persistDraft` can push the terminal
    // harness-progress event on the interpreter's jobId-less finalize (the `notifyProgress`
    // branch is addressed by a ConsultationJob id the interpreter never has).
    HarnessProgressServiceModule,
  ],
  // EncounterRefinalizeService re-finalises the note after every later stop; it lives here
  // because it composes the note plan through HarnessInternalService.
  providers: [HarnessInternalService, PromptAssemblyService, EncounterRefinalizeService],
  exports: [HarnessInternalService, EncounterRefinalizeService],
})
export class HarnessInternalServiceModule {}
